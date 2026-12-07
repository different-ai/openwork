import type { WorkspaceSessionGroup } from "@/app/types";
import { workbenchSessionKey } from "../chat/workbench-store";
import { buildSessionTree } from "./session-tree";
import { isActiveWorkSessionStatus, isNeedsAttentionSessionStatus, isSessionArchived, type SessionListItem } from "./utils";

export type PromotedSideChats = Readonly<Record<string, readonly string[]>>;

export type SideChatExclusions = {
  promoted?: PromotedSideChats;
  pinned?: readonly string[];
  groups?: Readonly<Record<string, { assignments: Readonly<Record<string, string>> }>>;
};

export function sideChatExclusionsFor(workspaceId: string, exclusions: SideChatExclusions) {
  return {
    promoted: exclusions.promoted?.[workspaceId], pinned: exclusions.pinned,
    assignments: exclusions.groups?.[workspaceId]?.assignments,
  };
}

export function buildParentSideChats(sessions: readonly SessionListItem[], exclusions: {
  promoted?: readonly string[];
  pinned?: readonly string[];
  assignments?: Readonly<Record<string, string>>;
} = {}) {
  const standaloneIds = new Set([...(exclusions.promoted ?? []), ...(exclusions.pinned ?? []),
    ...Object.entries(exclusions.assignments ?? {}).filter(([, group]) => Boolean(group)).map(([id]) => id)]);
  const tree = buildSessionTree(sessions, { standaloneIds });
  const byParent = new Map<string, SessionListItem[]>();
  const parentById = new Map<string, string>();
  for (const session of sessions) {
    if (isSessionArchived(session) || session.parentID?.trim()) continue;
    const parent = tree.parentOf(session.id);
    if (parent?.kind !== "side" || session.openworkSessionLink?.owned !== true || parentById.has(session.id)) continue;
    parentById.set(session.id, parent.sessionId);
    const children = byParent.get(parent.sessionId) ?? [];
    children.push(session);
    byParent.set(parent.sessionId, children);
  }
  return {
    parentById,
    childrenOf: (id: string): readonly SessionListItem[] => byParent.get(id) ?? [],
    archiveOrder(id: string): string[] {
      const result: string[] = [];
      const visit = (parent: string) => {
        for (const child of byParent.get(parent) ?? []) {
          visit(child.id);
          result.push(child.id);
        }
      };
      visit(id);
      return result;
    },
  };
}

export function parentSideChatKeys(groups: readonly WorkspaceSessionGroup[], exclusions: SideChatExclusions) {
  const keys = new Set<string>();
  for (const { workspace, sessions } of groups) {
    for (const sessionId of buildParentSideChats(sessions, sideChatExclusionsFor(workspace.id, exclusions)).parentById.keys()) {
      keys.add(workbenchSessionKey({ workspaceId: workspace.id, sessionId }));
    }
  }
  return keys;
}

export function hideParentSideChat(keys: ReadonlySet<string>, workspaceId: string, sessionId: string, selected: { workspaceId: string; sessionId: string | null }) {
  return !(workspaceId === selected.workspaceId && sessionId === selected.sessionId)
    && keys.has(workbenchSessionKey({ workspaceId, sessionId }));
}

export function sideChatStatus(status?: string): "waiting" | "working" | "error" | "idle" {
  return isNeedsAttentionSessionStatus(status) ? "waiting" : isActiveWorkSessionStatus(status) ? "working" : status === "error" ? "error" : "idle";
}

const priority = (status?: string) => ({ waiting: 3, working: 2, error: 1, idle: 0 })[sideChatStatus(status)];

export function rollUpParentSideChatAttention(
  groups: readonly WorkspaceSessionGroup[], exclusions: SideChatExclusions, statusById: Readonly<Record<string, string>>,
) {
  const rolledUp = { ...statusById };
  const sourceByParent = new Map<string, SessionListItem>();
  for (const { workspace, sessions } of groups) {
    const owned = buildParentSideChats(sessions, sideChatExclusionsFor(workspace.id, exclusions));
    const best = new Map<string, SessionListItem | undefined>();
    const sourceFor = (session: SessionListItem): SessionListItem | undefined => {
      if (best.has(session.id)) return best.get(session.id);
      const own = priority(statusById[session.id]);
      let source = own ? session : undefined;
      if (own < 3) {
        for (const child of owned.childrenOf(session.id)) {
          const candidate = sourceFor(child);
          if (candidate && priority(statusById[candidate.id]) > priority(source && statusById[source.id])) source = candidate;
        }
      }
      best.set(session.id, source);
      return source;
    };
    for (const session of sessions) {
      const source = sourceFor(session);
      if (!source || source.id === session.id) continue;
      const status = statusById[source.id];
      rolledUp[session.id] = sideChatStatus(status) === "working" ? "thinking" : status;
      sourceByParent.set(session.id, source);
    }
  }
  return { statusById: rolledUp, sourceByParent };
}
