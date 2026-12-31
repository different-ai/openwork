import type { WorkspaceSessionGroup } from "../../../../app/types";
import { getDisplaySessionTitle } from "@/app/lib/session-title";
import type { FeedFolder, FeedGroupBy, FeedPlacement, FeedSortBy, WorkspaceGroupState } from "./session-management-store";
import { sessionCreatedAt, sessionLastActivityAt } from "./session-activity";
import { workbenchSessionKey } from "../chat/workbench-store";
import { shouldHideAttachedSideChat } from "./side-chat-status";
import { hideParentSideChat } from "./parent-side-chats";
import { sessionSelectionKey } from "./session-selection-store";
import {
  getRootSessions,
  isActiveWorkSessionStatus,
  isNeedsAttentionSessionStatus,
  partitionArchivedSessions,
  type SessionListItem,
} from "./utils";

export type FeedEntry = {
  group: WorkspaceSessionGroup;
  session: SessionListItem;
  rowTitle?: string;
};
export type VisibleFeedRow =
  | { key: string; kind: "session"; entry: FeedEntry }
  | { key: string; kind: "side-chat"; parent: FeedEntry; session: SessionListItem };

export function flattenVisibleFeedRows(
  entries: readonly FeedEntry[],
  childrenOf?: (workspaceId: string, parentId: string) => readonly SessionListItem[],
): VisibleFeedRow[] {
  return entries.flatMap((entry): VisibleFeedRow[] => {
    const workspaceId = entry.group.workspace.id;
    const parentId = entry.session.id;
    const children = childrenOf?.(workspaceId, parentId) ?? [];
    return [
      { key: workbenchSessionKey({ workspaceId, sessionId: parentId }), kind: "session", entry },
      ...children.map((session): VisibleFeedRow => ({
        key: JSON.stringify([workspaceId, parentId, session.id]), kind: "side-chat", parent: entry, session,
      })),
    ];
  });
}

export type FeedSection = "today" | "yesterday" | "earlier" | "active" | "inactive" | "all" | "scheduled";
const SECTION_ORDER: Record<FeedGroupBy, FeedSection[]> = {
  day: ["today", "yesterday", "earlier"],
  activity: ["active", "inactive"],
  none: ["all"],
};

export type FeedFolderShelf = FeedFolder & {
  label: string;
  entries: FeedEntry[];
  attention: "needs-you" | "unread" | null;
};

export type SessionFeed = {
  folders: FeedFolderShelf[];
  filed: FeedEntry[];
  sections: { section: FeedSection; entries: FeedEntry[] }[];
  sortKeyById: ReadonlyMap<string, number>;
  reorderable: boolean;
};

export type ChatHistoryStatus = "loading" | "failed" | "ready";

export function chatHistoryStatus(
  groups: readonly WorkspaceSessionGroup[],
  context: { selectedWorkspaceId: string; workspacesLoading: boolean; workspacesFailed?: boolean },
): ChatHistoryStatus {
  if (groups.length === 0) return context.workspacesLoading ? "loading" : context.workspacesFailed ? "failed" : "ready";
  const expected = groups.filter(({ workspace }) =>
    workspace.workspaceType === "local" || workspace.id === context.selectedWorkspaceId);
  if (expected.some((group) => group.status === "loading")) return "loading";
  return groups.some((group) => group.status === "error") ? "failed" : "ready";
}

export type SessionFeedContext = {
  pinnedIds: ReadonlySet<string>;
  filedKeys?: ReadonlySet<string>;
  attachedSideChatKeys: ReadonlySet<string>;
  parentSideChatKeys?: ReadonlySet<string>;
  activityChildren?: (workspaceId: string, parentId: string) => readonly SessionListItem[];
  sideChatErrorParentIds?: ReadonlySet<string>;
  selectedSessionId: string | null;
  unreadIds: ReadonlySet<string>;
  workedAtById: Readonly<Record<string, number>>;
  placementById: Readonly<Record<string, FeedPlacement>>;
  statusById: Record<string, string> | undefined;
  now: number;
  feedFolders: readonly FeedFolder[];
  groupsByWorkspace: Readonly<Record<string, WorkspaceGroupState>>;
  groupBy: FeedGroupBy;
  sortBy: FeedSortBy | "name";
  groupedRuns?: ReadonlyMap<string, ReadonlySet<string>>;
  hiddenRuns?: ReadonlyMap<string, ReadonlySet<string>>;
};

export function feedActivityKey(
  session: SessionListItem,
  workedAt: number | undefined,
  placement: FeedPlacement | undefined,
): number {
  const activityAt = sessionLastActivityAt(session, workedAt);
  return placement && placement.at >= activityAt ? placement.key : activityAt;
}

export function feedKeyBetween(above: number | undefined, below: number | undefined): number {
  if (above !== undefined && below !== undefined) return (above + below) / 2;
  if (above !== undefined) return above - 1;
  if (below !== undefined) return below + 1;
  return Date.now();
}

export function buildSessionFeed(groups: readonly WorkspaceSessionGroup[], context: SessionFeedContext): SessionFeed {
  const listed: FeedEntry[] = [];
  const filed: FeedEntry[] = [];
  const folders = context.feedFolders.flatMap((folder): FeedFolderShelf[] => {
    const label = context.groupsByWorkspace[folder.workspaceId]?.groups.find((group) => group.id === folder.groupId)?.label;
    return label === undefined ? [] : [{ ...folder, label, entries: [], attention: null }];
  });
  const folderFor = (workspaceId: string, sessionId: string) => {
    const groupId = context.groupsByWorkspace[workspaceId]?.assignments[sessionId];
    return groupId ? folders.find((folder) => folder.workspaceId === workspaceId && folder.groupId === groupId) : undefined;
  };
  for (const group of groups) {
    const hidden = context.hiddenRuns?.get(group.workspace.id);
    const scheduled = context.groupedRuns?.get(group.workspace.id);
    const roots = getRootSessions(partitionArchivedSessions(group.sessions).active)
      .filter((session) => !(context.parentSideChatKeys
        ? hideParentSideChat(context.parentSideChatKeys, group.workspace.id, session.id)
        : shouldHideAttachedSideChat(
          context.attachedSideChatKeys.has(workbenchSessionKey({ workspaceId: group.workspace.id, sessionId: session.id })),
          context.selectedSessionId === session.id,
          context.statusById?.[session.id],
        )));
    for (const session of roots) {
      const inSection = context.filedKeys?.has(sessionSelectionKey({ workspaceId: group.workspace.id, sessionId: session.id }));
      if (!inSection && (hidden?.has(session.id) || context.pinnedIds.has(session.id))) continue;
      const folder = folderFor(group.workspace.id, session.id);
      const rowTitle = scheduled?.has(session.id) && session.title?.startsWith("Automation: ")
        ? session.title.slice("Automation: ".length).trim() || undefined : undefined;
      (inSection ? filed : folder ? folder.entries : listed).push({ group, session, rowTitle });
    }
  }
  const reorderable = context.sortBy === "activity";
  const sortKeyById = new Map<string, number>();
  const timeOf = ({ group, session }: FeedEntry) => {
    const saved = sortKeyById.get(session.id);
    if (saved !== undefined) return saved;
    let key = sessionCreatedAt(session);
    if (reorderable) {
      let workedAt = context.workedAtById[session.id] ?? 0;
      for (const child of context.activityChildren?.(group.workspace.id, session.id) ?? []) {
        workedAt = Math.max(workedAt, sessionLastActivityAt(child, context.workedAtById[child.id]));
      }
      key = feedActivityKey(session, workedAt, context.placementById[session.id]);
    }
    sortKeyById.set(session.id, key);
    return key;
  };
  const newestFirst = (a: FeedEntry, b: FeedEntry) => timeOf(b) - timeOf(a);
  if (context.sortBy === "name") {
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    const title = (entry: FeedEntry) => entry.rowTitle ?? getDisplaySessionTitle(entry.session.title);
    const byName = (a: FeedEntry, b: FeedEntry) => collator.compare(title(a), title(b)) || newestFirst(a, b);
    listed.sort(byName);
    filed.sort(byName);
  } else {
    listed.sort(newestFirst);
    filed.sort(newestFirst);
  }
  for (const folder of folders) {
    folder.entries.sort(newestFirst);
    const ids = folder.entries.map((entry) => entry.session.id);
    folder.attention = ids.some((id) => isNeedsAttentionSessionStatus(context.statusById?.[id])) ? "needs-you"
      : ids.some((id) => context.unreadIds.has(id)) ? "unread"
      : null;
  }

  const midnight = new Date(context.now);
  midnight.setHours(0, 0, 0, 0);
  const today = midnight.getTime();
  const yesterday = new Date(midnight);
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(0, 0, 0, 0);
  const yesterdayStart = yesterday.getTime();
  const isActive = (sessionId: string) => {
    const status = context.statusById?.[sessionId];
    return isActiveWorkSessionStatus(status) || isNeedsAttentionSessionStatus(status) || context.unreadIds.has(sessionId)
      || (status === "error" && context.sideChatErrorParentIds?.has(sessionId));
  };
  const sectionOf = ({ group, session }: FeedEntry): FeedSection => {
    if (context.groupedRuns?.get(group.workspace.id)?.has(session.id)) return "scheduled";
    if (context.groupBy === "none") return "all";
    if (context.groupBy === "activity") {
      return isActive(session.id) ? "active" : "inactive";
    }
    const at = timeOf({ group, session });
    return at >= today ? "today" : at >= yesterdayStart ? "yesterday" : "earlier";
  };
  const bySection = new Map(SECTION_ORDER[context.groupBy].map((section): [FeedSection, FeedEntry[]] => [section, []]));
  if (context.groupedRuns?.size) bySection.set("scheduled", []);
  for (const entry of listed) bySection.get(sectionOf(entry))?.push(entry);
  const sections = [...bySection]
    .filter(([, entries]) => entries.length > 0)
    .map(([section, entries]) => ({ section, entries }));
  return { folders, filed, sections, sortKeyById, reorderable };
}
