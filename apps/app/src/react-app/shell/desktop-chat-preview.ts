import { z } from "zod";
import type { SidebarSessionItem } from "@/app/types";
import { sessionActivityAt } from "@/react-app/domains/session/sidebar/session-activity";
import { isStandingChatSessionId } from "@/react-app/domains/agents/agent-chat-mode";
import type { RouteWorkspace } from "./route-workspaces";

const STORAGE_KEY = "openwork.react.recentChats.v1";
const MAX_ROWS = 16;
const MAX_TITLE = 160;
const preview = z.object({
  workspaceId: z.string().min(1),
  path: z.string().min(1),
  id: z.string().min(1),
  title: z.string().max(MAX_TITLE),
  activity: z.number().finite(),
  savedAt: z.number().positive(),
});
const snapshot = z.object({ scope: z.string(), rows: z.array(preview).max(MAX_ROWS) });
export type ChatHistoryPreview = z.infer<typeof preview>;

function read(scope: string): ChatHistoryPreview[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw || raw.length > 128_000) return [];
    const result = snapshot.safeParse(JSON.parse(raw));
    return result.success && result.data.scope === scope ? result.data.rows : [];
  } catch {
    return [];
  }
}

function matches(row: ChatHistoryPreview, workspace: RouteWorkspace) {
  return workspace.workspaceType === "local" && workspace.id === row.workspaceId && workspace.path === row.path;
}

const newestFirst = (a: ChatHistoryPreview, b: ChatHistoryPreview) => b.activity - a.activity;

function recentTitles(workspace: RouteWorkspace, sessions: readonly SidebarSessionItem[]) {
  const result: ChatHistoryPreview[] = [];
  const savedAt = Date.now();
  for (const session of sessions) {
    if (!session.id || !session.title?.trim() || session.parentID || session.time?.archived
      || session.openworkSessionLink?.kind === "side" || isStandingChatSessionId(session.id)) continue;
    const activity = sessionActivityAt(session);
    if (result.length === MAX_ROWS && activity <= result[MAX_ROWS - 1].activity) continue;
    result.push({ workspaceId: workspace.id, path: workspace.path, id: session.id,
      title: session.title.slice(0, MAX_TITLE), activity, savedAt });
    result.sort(newestFirst);
    if (result.length > MAX_ROWS) result.pop();
  }
  return result;
}

export function createDesktopChatPreview(scope: string) {
  let rows = read(scope);
  const recent = new WeakMap<readonly SidebarSessionItem[], ChatHistoryPreview[]>();
  const forWorkspace = (workspace: RouteWorkspace) => rows.filter(row => matches(row, workspace));
  function save(next: ChatHistoryPreview[]) {
    if (rows.length === next.length && rows.every((row, i) => row === next[i])) return;
    rows = next;
    try {
      if (rows.length) window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ scope, rows }));
      else window.localStorage.removeItem(STORAGE_KEY);
    } catch {}
  }
  return {
    forWorkspace,
    forget(workspace: RouteWorkspace) {
      save(rows.filter(row => !matches(row, workspace)));
    },
    clear() {
      save([]);
    },
    update(workspaces: readonly RouteWorkspace[], inventory: Record<string, readonly SidebarSessionItem[]>,
      current: (id: string) => boolean) {
      const next = workspaces.flatMap(workspace => {
        if (workspace.workspaceType !== "local" || !workspace.path) return [];
        const sessions = inventory[workspace.id];
        if (!sessions || !current(workspace.id)) return forWorkspace(workspace);
        const cached = recent.get(sessions);
        if (cached && (!cached.length || matches(cached[0], workspace))) return cached;
        const titles = recentTitles(workspace, sessions);
        recent.set(sessions, titles);
        return titles;
      });
      save(next.sort(newestFirst).slice(0, MAX_ROWS));
    },
  };
}
