import type { WorkspaceSessionGroup } from "@/app/types";
import { getDisplaySessionTitle } from "@/app/lib/session-title";
import { t } from "@/i18n";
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
  const links = sessions.flatMap(session => {
    if (isSessionArchived(session) || session.parentID?.trim() || session.openworkSessionLink?.owned !== true) return [];
    const parent = tree.parentOf(session.id);
    return parent?.kind === "side" ? [{ session, parentId: parent.sessionId, depth: tree.depthOf(session.id) }] : [];
  });
  for (const { session, parentId } of links.sort((a, b) => a.depth - b.depth)) {
    if (parentById.has(parentId) || parentById.has(session.id)) continue;
    parentById.set(session.id, parentId);
    const children = byParent.get(parentId) ?? [];
    children.push(session);
    byParent.set(parentId, children);
  }
  for (const children of byParent.values()) {
    children.sort((a, b) => (a.time?.created ?? 0) - (b.time?.created ?? 0) || a.id.localeCompare(b.id));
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

export function buildParentSideChatIndex(groups: readonly WorkspaceSessionGroup[], exclusions: SideChatExclusions) {
  const keys = new Set<string>();
  const byWorkspace = new Map<string, ReturnType<typeof buildParentSideChats>>();
  for (const { workspace, sessions } of groups) {
    const owned = buildParentSideChats(sessions, sideChatExclusionsFor(workspace.id, exclusions));
    byWorkspace.set(workspace.id, owned);
    for (const sessionId of owned.parentById.keys()) {
      keys.add(workbenchSessionKey({ workspaceId: workspace.id, sessionId }));
    }
  }
  return { byWorkspace, keys };
}

export type ParentSideChatIndex = ReturnType<typeof buildParentSideChatIndex>;

export function parentSideChatKeys(groups: readonly WorkspaceSessionGroup[], exclusions: SideChatExclusions) {
  return buildParentSideChatIndex(groups, exclusions).keys;
}

export function hideParentSideChat(keys: ReadonlySet<string>, workspaceId: string, sessionId: string) {
  return keys.has(workbenchSessionKey({ workspaceId, sessionId }));
}

export type ReturnToParentEligibility =
  | { eligible: true; parentId: string; parentTitle: string }
  | { eligible: false; parentId: string; parentTitle: string; disabledReason: "parent_archived" | "has_side_chats" };

export function returnToParentEligibility(
  sessions: readonly SessionListItem[],
  sessionId: string,
  owned: Pick<ReturnType<typeof buildParentSideChats>, "parentById" | "childrenOf">,
): ReturnToParentEligibility | null {
  if (owned.parentById.has(sessionId)) return null;
  const session = sessions.find((item) => item.id === sessionId);
  if (!session || isSessionArchived(session) || session.parentID?.trim()) return null;
  const link = session.openworkSessionLink;
  if (link?.kind !== "side" || !link.parentID || link.parentID === sessionId) return null;
  const parent = sessions.find((item) => item.id === link.parentID);
  if (!parent || parent.parentID?.trim() || owned.parentById.has(parent.id)) return null;
  const parentTitle = getDisplaySessionTitle(parent.title);
  if (isSessionArchived(parent)) {
    return { eligible: false, parentId: parent.id, parentTitle, disabledReason: "parent_archived" };
  }
  if (owned.childrenOf(sessionId).length > 0) {
    return { eligible: false, parentId: parent.id, parentTitle, disabledReason: "has_side_chats" };
  }
  return { eligible: true, parentId: parent.id, parentTitle };
}

export function returnToParentMenuProps(
  eligibility: ReturnToParentEligibility | null,
  onReturn: (() => void) | undefined,
) {
  if (!eligibility || !onReturn) return {};
  return {
    onReturnToParent: onReturn,
    returnToParentLabel: t("session_management.return_to_parent", { parent: eligibility.parentTitle }),
    returnToParentDisabledReason: eligibility.eligible ? undefined
      : eligibility.disabledReason === "parent_archived"
        ? t("session_management.return_to_parent_archived")
        : t("session_management.return_to_parent_has_side_chats"),
  };
}

export function enqueueSideChatOwnershipWrite(queue: Map<string, Promise<void>>, key: string, write: () => Promise<void>) {
  const previous = queue.get(key) ?? Promise.resolve();
  const next = previous.then(write, write);
  queue.set(key, next);
  const clear = () => { if (queue.get(key) === next) queue.delete(key); };
  void next.then(clear, clear);
  return next;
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
