import type { WorkspaceWire } from "@openwork/types/workspace";
import type { WorkspaceSessionGroup } from "@/app/types";
import type { WorkspaceGroupState } from "./session-management-store";
import type { ChatGroupControls } from "./chat-groups";
import { sessionActivityAt } from "./session-activity";
import { getRootSessions, isSessionArchived, workspaceLabel, type SessionListItem } from "./utils";

export type LayoutChoice = "classic" | "projects" | null;
export type ProjectListChoice = { separate: boolean; foldersFirst: boolean };

export function projectListChoice(raw: string | null, layout: LayoutChoice): ProjectListChoice {
  const fallback = { separate: layout === "projects", foldersFirst: layout !== "projects" };
  if (raw) {
    try {
      const { separate, foldersFirst } = JSON.parse(raw);
      if (typeof separate === "boolean" && typeof foldersFirst === "boolean") return { separate, foldersFirst };
    } catch {
      return fallback;
    }
  }
  return fallback;
}

export const projectKey = (workspaceId: string, groupId?: string) => JSON.stringify([workspaceId, groupId ?? null]);

export function projectForChat(workspace: WorkspaceSessionGroup["workspace"], homeId: string | undefined, groupId?: string) {
  if (workspace.id === homeId) return groupId ? projectKey(workspace.id, groupId) : undefined;
  return workspace.chatHome ? undefined : projectKey(workspace.id);
}

export function projectList(
  inventory: readonly WorkspaceSessionGroup[],
  states: Readonly<Record<string, WorkspaceGroupState>>,
  homeId: string | undefined,
  choice: ProjectListChoice,
) {
  const home = inventory.find(({ workspace }) => workspace.id === homeId)?.workspace;
  const projects = home ? (states[home.id]?.groups ?? []).map(group => ({
    key: projectKey(home.id, group.id), workspace: home, group, label: group.label,
  })) : [];
  const folders = inventory.filter(({ workspace }) => !workspace.chatHome && workspace.id !== homeId)
    .map(({ workspace }) => ({ key: projectKey(workspace.id), workspace, group: undefined, label: workspaceLabel(workspace) }));
  const rows = choice.separate ? projects : choice.foldersFirst ? [...folders, ...projects] : [...projects, ...folders];
  return { home, folders, rows };
}

export type RecentChatOptions = {
  scheduled: "shown" | "grouped" | "hidden";
  sortBy: "name" | "created" | "activity";
};

export function recentChatOptions(raw: string | null, hideRuns: boolean): RecentChatOptions {
  let value: Partial<RecentChatOptions> | null;
  try { value = raw ? JSON.parse(raw) : null; } catch { value = null; }
  return {
    scheduled: value?.scheduled === "shown" || value?.scheduled === "grouped" || value?.scheduled === "hidden"
      ? value.scheduled : hideRuns ? "hidden" : "shown",
    sortBy: value?.sortBy === "name" || value?.sortBy === "created" ? value.sortBy : "activity",
  };
}

export type ChatProjects = {
  list: ProjectListChoice;
  setList: (choice: ProjectListChoice) => void;
  chatGroups?: ChatGroupControls;
  recent?: RecentChatOptions & { update: (patch: Partial<RecentChatOptions>) => void };
  active: boolean;
  available: boolean;
  homeId?: string;
  busy: boolean;
  offer: boolean;
  switchLayout: (enable: boolean) => Promise<void>;
};

export function projectLayout(available: boolean, choice: LayoutChoice, workspaces: readonly WorkspaceWire[]) {
  const homes = workspaces.filter((item) => item.chatHome === true && item.path?.trim() && item.workspaceType === "local");
  const home = homes.length === 1 ? homes[0] : undefined;
  const fresh = workspaces.length === 1 && home?.firstLaunchChatHome === true;
  const active = available && (choice === "projects" || (choice === null && fresh));
  return { active, fresh, homeId: home?.id, ambiguous: homes.length > 1 };
}

export function newChatWorkspace(layout: { active: boolean; homeId?: string }, classicId: string) {
  return layout.active ? layout.homeId : classicId;
}

export function projectGroup(state: WorkspaceGroupState | undefined, parents: ReadonlyMap<string, string> | undefined, sessionId: string) {
  return state?.assignments[parents?.get(sessionId) ?? sessionId];
}

export function projectHistory(
  sessions: SessionListItem[],
  parents: ReadonlyMap<string, string> | undefined,
  state?: WorkspaceGroupState,
  groupId?: string,
) {
  const chats = getRootSessions(sessions)
    .filter(chat => !isSessionArchived(chat) && (!groupId || projectGroup(state, parents, chat.id) === groupId))
    .sort((a, b) => sessionActivityAt(b) - sessionActivityAt(a));
  const visible = new Set(chats.map(chat => chat.id));
  const roots = [];
  const children = new Map<string, SessionListItem[]>();
  for (const chat of chats) {
    const parent = parents?.get(chat.id);
    if (!parent || !visible.has(parent)) {
      roots.push(chat);
      continue;
    }
    const siblings = children.get(parent) ?? [];
    siblings.push(chat);
    children.set(parent, siblings);
  }
  return roots.map(chat => ({ chat, children: children.get(chat.id) ?? [] }));
}

export function projectLabel(workspaceId: string, homeId: string | undefined, name: string, state?: WorkspaceGroupState, groupId?: string) {
  const group = groupId ? state?.groups.find((item) => item.id === groupId)?.label : undefined;
  if (workspaceId === homeId) return group ?? "";
  return group ? `${name} / ${group}` : name;
}
