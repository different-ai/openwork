import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { sessionManagementStorage } from "./session-management-storage";

export type SessionGroupDefinition = {
  id: string;
  label: string;
};

export type WorkspaceGroupState = {
  groups: SessionGroupDefinition[];
  assignments: Record<string, string>;
  collapsedGroupIds?: string[];
};

export type SessionGroupServerState = {
  groups: SessionGroupDefinition[];
  assignments: Record<string, string>;
};

type SessionGroupSyncHandler = {
  createGroup: (workspaceId: string, group: SessionGroupDefinition) => Promise<SessionGroupServerState | null>;
  assignGroup: (workspaceId: string, sessionId: string, groupId: string | null) => Promise<SessionGroupServerState | null>;
  reorderGroups: (workspaceId: string, groupIds: string[]) => Promise<SessionGroupServerState | null>;
  renameGroup: (workspaceId: string, groupId: string, label: string) => Promise<SessionGroupServerState | null>;
  removeGroup: (
    workspaceId: string,
    groupId: string,
    destinationGroupId: string | null,
  ) => Promise<SessionGroupServerState | null>;
};

type SessionGroupMutationSuccess = {
  version: number;
  state: SessionGroupServerState;
};

type SessionGroupDeferredServerSync = {
  version: number;
  state: SessionGroupServerState;
};

type SessionGroupSyncStatus = {
  nextMutationVersion: number;
  nextServerSyncVersion: number;
  pendingMutations: number;
  lastAppliedMutationVersion: number;
  latestMutationSuccess?: SessionGroupMutationSuccess;
  deferredServerSync?: SessionGroupDeferredServerSync;
};

export type FeedPlacement = { key: number; at: number };

export type SidebarView = "workspaces" | "feed";

export type FeedFolder = { workspaceId: string; groupId: string };

export const FEED_GROUP_BY_OPTIONS = ["day", "activity", "none"] as const;
export type FeedGroupBy = (typeof FEED_GROUP_BY_OPTIONS)[number];
export const DEFAULT_FEED_GROUP_BY: FeedGroupBy = "day";

export const FEED_SORT_BY_OPTIONS = ["activity", "created"] as const;
export type FeedSortBy = (typeof FEED_SORT_BY_OPTIONS)[number];
export const DEFAULT_FEED_SORT_BY: FeedSortBy = "activity";

type SessionManagementState = {
  pinnedIds: string[];
  promotedSideChatIdsByWorkspace: Record<string, string[]>;
  unreadIds: string[];
  workedAtById: Record<string, number>;
  feedPlacementById: Record<string, FeedPlacement>;
  sidebarView: SidebarView;
  feedFolders: FeedFolder[];
  feedGroupBy: FeedGroupBy;
  feedSortBy: FeedSortBy;
  orderByWorkspace: Record<string, string[]>;
  groupsByWorkspace: Record<string, WorkspaceGroupState>;
  collapsedSectionKeys: string[];
};

type SessionManagementActions = {
  setSectionCollapsed: (key: string, collapsed: boolean) => void;
  togglePin: (sessionId: string) => void;
  promoteSideChat: (workspaceId: string, sessionId: string) => void;
  unpromoteSideChat: (workspaceId: string, sessionId: string) => void;
  pruneSideChatPromotions: (workspaceId: string, ownedIds: ReadonlySet<string>) => void;
  reorderPins: (sessionIds: string[]) => void;
  markUnread: (sessionId: string) => void;
  clearUnread: (sessionId: string) => void;
  noteActivity: (sessionId: string) => void;
  placeInFeed: (sessionId: string, key: number) => void;
  setSidebarView: (view: SidebarView) => void;
  setFeedGroupBy: (groupBy: FeedGroupBy) => void;
  setFeedSortBy: (sortBy: FeedSortBy) => void;
  toggleFeedFolder: (workspaceId: string, groupId: string) => void;
  reorderSessions: (workspaceId: string, sessionIds: string[]) => void;
  assignGroup: (workspaceId: string, sessionId: string, groupId: string | null) => void;
  createGroup: (workspaceId: string, label: string) => void;
  renameGroup: (workspaceId: string, groupId: string, label: string) => void;
  reorderGroups: (workspaceId: string, groupIds: string[]) => void;
  toggleGroupExpanded: (workspaceId: string, groupId: string) => void;
  replaceWorkspaceGroups: (workspaceId: string, state: SessionGroupServerState) => void;
  removeGroup: (workspaceId: string, groupId: string, destinationGroupId?: string | null) => void;
  forgetWorkspace: (workspaceId: string) => void;
};

type SessionManagementStore = SessionManagementState & SessionManagementActions;

const EMPTY_GROUP_STATE: WorkspaceGroupState = { groups: [], assignments: {} };

function sameStrings(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameGroupDefinitions(left: SessionGroupDefinition[], right: SessionGroupDefinition[]): boolean {
  return left.length === right.length && left.every((group, index) => (
    group.id === right[index]?.id && group.label === right[index]?.label
  ));
}

function sameAssignments(left: Record<string, string>, right: Record<string, string>): boolean {
  const entries = Object.entries(left);
  return entries.length === Object.keys(right).length
    && entries.every(([sessionId, groupId]) => right[sessionId] === groupId);
}

let sessionGroupSyncHandler: SessionGroupSyncHandler | null = null;
const sessionGroupSyncStatusByWorkspace: Record<string, SessionGroupSyncStatus> = {};

export function setSessionGroupSyncHandler(handler: SessionGroupSyncHandler | null): void {
  sessionGroupSyncHandler = handler;
}

function syncStatus(workspaceId: string): SessionGroupSyncStatus {
  sessionGroupSyncStatusByWorkspace[workspaceId] ??= {
    nextMutationVersion: 0,
    nextServerSyncVersion: 0,
    pendingMutations: 0,
    lastAppliedMutationVersion: 0,
  };
  return sessionGroupSyncStatusByWorkspace[workspaceId];
}

function beginSessionGroupMutation(workspaceId: string): number {
  const status = syncStatus(workspaceId);
  status.nextMutationVersion += 1;
  status.pendingMutations += 1;
  return status.nextMutationVersion;
}

export function beginSessionGroupServerSync(workspaceId: string): number {
  const status = syncStatus(workspaceId);
  status.nextServerSyncVersion += 1;
  return status.nextServerSyncVersion;
}

export function applySessionGroupServerState(
  workspaceId: string,
  state: SessionGroupServerState | null,
  version: number,
): void {
  if (!state) return;
  const status = syncStatus(workspaceId);
  if (version !== status.nextServerSyncVersion) return;
  if (status.pendingMutations > 0) {
    status.deferredServerSync = { version, state };
    return;
  }
  useSessionManagementStore.getState().replaceWorkspaceGroups(workspaceId, state);
}

function completeSessionGroupMutation(
  workspaceId: string,
  version: number,
  state: SessionGroupServerState | null,
): void {
  const status = syncStatus(workspaceId);
  status.pendingMutations = Math.max(0, status.pendingMutations - 1);
  if (state && version > (status.latestMutationSuccess?.version ?? 0)) {
    status.latestMutationSuccess = { version, state };
  }
  if (status.pendingMutations > 0) return;

  const success = status.latestMutationSuccess;
  if (success && success.version > status.lastAppliedMutationVersion) {
    status.lastAppliedMutationVersion = success.version;
    status.deferredServerSync = undefined;
    useSessionManagementStore.getState().replaceWorkspaceGroups(workspaceId, success.state);
    return;
  }

  const deferred = status.deferredServerSync;
  if (!deferred) return;
  status.deferredServerSync = undefined;
  useSessionManagementStore.getState().replaceWorkspaceGroups(workspaceId, deferred.state);
}

function reportSyncError(error: unknown): void {
  console.warn("[session-groups] server sync failed", error);
}

export async function createChatProject(workspaceId: string, label: string): Promise<string> {
  const group = { id: `grp_${crypto.randomUUID()}`, label };
  const version = beginSessionGroupMutation(workspaceId);
  try {
    const state = await sessionGroupSyncHandler?.createGroup(workspaceId, group);
    if (!state?.groups.some((item) => item.id === group.id)) throw new Error("Project unavailable. Reconnect and try again.");
    completeSessionGroupMutation(workspaceId, version, state);
    return group.id;
  } catch (error) {
    completeSessionGroupMutation(workspaceId, version, null);
    throw error;
  }
}

export async function assignNewSessionGroup(workspaceId: string, sessionId: string, groupId: string | null): Promise<void> {
  if (groupId && !useSessionManagementStore.getState().groupsByWorkspace[workspaceId]?.groups.some((group) => group.id === groupId)) {
    throw new Error("Group is unavailable. Choose another destination.");
  }
  const version = beginSessionGroupMutation(workspaceId);
  try {
    const state = await sessionGroupSyncHandler?.assignGroup(workspaceId, sessionId, groupId);
    if (!state) throw new Error("Workspace is disconnected. Reconnect and try again.");
    if (groupId && state.assignments[sessionId] !== groupId) throw new Error("Group is unavailable. Choose another destination.");
    completeSessionGroupMutation(workspaceId, version, state);
  } catch (error) {
    completeSessionGroupMutation(workspaceId, version, null);
    throw error;
  }
}

function syncServerState(request: Promise<SessionGroupServerState | null> | undefined, workspaceId: string): void {
  const cloud = workspaceId.startsWith("cloud:");
  if (!request && !cloud) return;
  const version = beginSessionGroupMutation(workspaceId);
  void Promise.resolve(request)
    .then((state) => {
      if (cloud && !state) throw new Error("Cloud is disconnected.");
      completeSessionGroupMutation(workspaceId, version, state ?? null);
    })
    .catch((error) => {
      completeSessionGroupMutation(workspaceId, version, null);
      if (cloud) void import("@/components/ui/sonner").then(({ toast }) => toast.error("Couldn’t save the project change. Reconnect and try again."));
      reportSyncError(error);
    });
}

export function migrateSessionManagementState(persisted: unknown, version: number) {
  if (version >= 1 || typeof persisted !== "object" || persisted === null) return persisted;
  return { ...persisted, workedAtById: {} };
}

export const useSessionManagementStore = create<SessionManagementStore>()(
  persist(
    (set, get) => ({
      pinnedIds: [],
      promotedSideChatIdsByWorkspace: {},
      promoteSideChat: (workspaceId, sessionId) => set((state) => {
        const ids = state.promotedSideChatIdsByWorkspace[workspaceId] ?? [];
        if (ids.includes(sessionId)) return state;
        return { promotedSideChatIdsByWorkspace: { ...state.promotedSideChatIdsByWorkspace, [workspaceId]: [...ids, sessionId] } };
      }),
      unpromoteSideChat: (workspaceId, sessionId) => set((state) => {
        const ids = state.promotedSideChatIdsByWorkspace[workspaceId];
        if (!ids?.includes(sessionId)) return state;
        const promotedSideChatIdsByWorkspace = { ...state.promotedSideChatIdsByWorkspace };
        const remaining = ids.filter((id) => id !== sessionId);
        if (remaining.length) promotedSideChatIdsByWorkspace[workspaceId] = remaining;
        else delete promotedSideChatIdsByWorkspace[workspaceId];
        return { promotedSideChatIdsByWorkspace };
      }),
      pruneSideChatPromotions: (workspaceId, ownedIds) => set(state => {
        const ids = state.promotedSideChatIdsByWorkspace[workspaceId];
        if (!ids?.some(id => !ownedIds.has(id))) return state;
        const promotedSideChatIdsByWorkspace = { ...state.promotedSideChatIdsByWorkspace };
        const remaining = ids.filter(id => ownedIds.has(id));
        if (remaining.length) promotedSideChatIdsByWorkspace[workspaceId] = remaining;
        else delete promotedSideChatIdsByWorkspace[workspaceId];
        return { promotedSideChatIdsByWorkspace };
      }),
      unreadIds: [],
      workedAtById: {},
      feedPlacementById: {},
      sidebarView: "workspaces",
      feedFolders: [],
      feedGroupBy: DEFAULT_FEED_GROUP_BY,
      feedSortBy: DEFAULT_FEED_SORT_BY,
      orderByWorkspace: {},
      groupsByWorkspace: {},
      collapsedSectionKeys: [],

      setSectionCollapsed: (key, collapsed) =>
        set((state) => {
          if (state.collapsedSectionKeys.includes(key) === collapsed) return state;
          return { collapsedSectionKeys: collapsed ? [...state.collapsedSectionKeys, key] : state.collapsedSectionKeys.filter((item) => item !== key) };
        }),

      togglePin: (sessionId) =>
        set((state) => {
          const idx = state.pinnedIds.indexOf(sessionId);
          if (idx >= 0) return { pinnedIds: state.pinnedIds.filter((id) => id !== sessionId) };
          return { pinnedIds: [...state.pinnedIds, sessionId] };
        }),

      reorderPins: (sessionIds) =>
        set((state) => {
          const pinnedIds = [...new Set([...sessionIds.filter(id => state.pinnedIds.includes(id)), ...state.pinnedIds])];
          return sameStrings(state.pinnedIds, pinnedIds) ? state : { pinnedIds };
        }),

      markUnread: (sessionId) =>
        set((state) => (
          state.unreadIds.includes(sessionId)
            ? state
            : { unreadIds: [...state.unreadIds, sessionId] }
        )),

      clearUnread: (sessionId) =>
        set((state) => (
          state.unreadIds.includes(sessionId)
            ? { unreadIds: state.unreadIds.filter((id) => id !== sessionId) }
            : state
        )),

      noteActivity: (sessionId) => {
        try {
          set((state) => ({ workedAtById: { ...state.workedAtById, [sessionId]: Date.now() } }));
        } catch (error) {
          if (!(error instanceof DOMException && (error.name === "QuotaExceededError" || error.name === "SecurityError"))) throw error;
        }
      },

      placeInFeed: (sessionId, key) =>
        set((state) => (Number.isFinite(key)
          ? { feedPlacementById: { ...state.feedPlacementById, [sessionId]: { key, at: Date.now() } } }
          : state)),

      toggleFeedFolder: (workspaceId, groupId) =>
        set((state) => {
          const pinned = state.feedFolders.some((folder) => folder.workspaceId === workspaceId && folder.groupId === groupId);
          return {
            feedFolders: pinned
              ? state.feedFolders.filter((folder) => folder.workspaceId !== workspaceId || folder.groupId !== groupId)
              : [...state.feedFolders, { workspaceId, groupId }],
          };
        }),

      setSidebarView: (view) => set({ sidebarView: view === "feed" ? "feed" : "workspaces" }),

      setFeedGroupBy: (groupBy) =>
        set({ feedGroupBy: FEED_GROUP_BY_OPTIONS.includes(groupBy) ? groupBy : DEFAULT_FEED_GROUP_BY }),

      setFeedSortBy: (sortBy) =>
        set({ feedSortBy: FEED_SORT_BY_OPTIONS.includes(sortBy) ? sortBy : DEFAULT_FEED_SORT_BY }),

      reorderSessions: (workspaceId, sessionIds) =>
        set((state) => (
          sameStrings(state.orderByWorkspace[workspaceId] ?? [], sessionIds)
            ? state
            : { orderByWorkspace: { ...state.orderByWorkspace, [workspaceId]: sessionIds } }
        )),

      assignGroup: (workspaceId, sessionId, groupId) => {
        if (!workspaceId.startsWith("cloud:")) set((state) => {
          const ws = state.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
          const nextGroupId = groupId && ws.groups.some((group) => group.id === groupId) ? groupId : null;
          if ((ws.assignments[sessionId] ?? null) === nextGroupId) return state;
          const assignments = { ...ws.assignments };
          if (nextGroupId) {
            assignments[sessionId] = nextGroupId;
          } else {
            delete assignments[sessionId];
          }
          return {
            groupsByWorkspace: {
              ...state.groupsByWorkspace,
              [workspaceId]: { ...ws, assignments },
            },
          };
        });
        syncServerState(
          sessionGroupSyncHandler?.assignGroup(workspaceId, sessionId, groupId),
          workspaceId,
        );
      },

      createGroup: (workspaceId, label) => {
        const id = `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const group = { id, label };
        if (!workspaceId.startsWith("cloud:")) set((state) => {
          const ws = state.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
          return {
            groupsByWorkspace: {
              ...state.groupsByWorkspace,
              [workspaceId]: { ...ws, groups: [...ws.groups, group] },
            },
          };
        });
        syncServerState(sessionGroupSyncHandler?.createGroup(workspaceId, group), workspaceId);
      },

      renameGroup: (workspaceId, groupId, label) => {
        if (!workspaceId.startsWith("cloud:")) set((state) => {
          const ws = state.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
          const target = ws.groups.find((group) => group.id === groupId);
          if (!target || target.label === label) return state;
          return {
            groupsByWorkspace: {
              ...state.groupsByWorkspace,
              [workspaceId]: {
                ...ws,
                groups: ws.groups.map((group) => group.id === groupId ? { ...group, label } : group),
              },
            },
          };
        });
        syncServerState(sessionGroupSyncHandler?.renameGroup(workspaceId, groupId, label), workspaceId);
      },

      reorderGroups: (workspaceId, groupIds) => {
        if (!workspaceId.startsWith("cloud:")) set((state) => {
          const ws = state.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
          const byId = new Map(ws.groups.map((group) => [group.id, group]));
          const used = new Set<string>();
          const groups: SessionGroupDefinition[] = [];
          for (const id of groupIds) {
            const group = byId.get(id);
            if (!group || used.has(id)) continue;
            groups.push(group);
            used.add(id);
          }
          for (const group of ws.groups) {
            if (!used.has(group.id)) groups.push(group);
          }
          if (sameGroupDefinitions(ws.groups, groups)) return state;
          return {
            groupsByWorkspace: {
              ...state.groupsByWorkspace,
              [workspaceId]: { ...ws, groups },
            },
          };
        });
        syncServerState(sessionGroupSyncHandler?.reorderGroups(workspaceId, groupIds), workspaceId);
      },

      toggleGroupExpanded: (workspaceId, groupId) =>
        set((state) => {
          const ws = state.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
          const collapsed = new Set(ws.collapsedGroupIds ?? []);
          if (collapsed.has(groupId)) {
            collapsed.delete(groupId);
          } else {
            collapsed.add(groupId);
          }
          return {
            groupsByWorkspace: {
              ...state.groupsByWorkspace,
              [workspaceId]: { ...ws, collapsedGroupIds: [...collapsed] },
            },
          };
        }),

      replaceWorkspaceGroups: (workspaceId, serverState) =>
        set((state) => {
          const ws = state.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
          const knownGroupIds = new Set(serverState.groups.map((group) => group.id));
          const collapsedGroupIds = (ws.collapsedGroupIds ?? []).filter(
            (id) => id === "__openwork_ungrouped" || knownGroupIds.has(id),
          );
          if (
            sameGroupDefinitions(ws.groups, serverState.groups)
            && sameAssignments(ws.assignments, serverState.assignments)
            && sameStrings(ws.collapsedGroupIds ?? [], collapsedGroupIds)
          ) return state;
          return {
            groupsByWorkspace: {
              ...state.groupsByWorkspace,
              [workspaceId]: {
                groups: serverState.groups,
                assignments: serverState.assignments,
                collapsedGroupIds,
              },
            },
          };
        }),

      removeGroup: (workspaceId, groupId, destinationGroupId = null) => {
        const ws = useSessionManagementStore.getState().groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
        const validDestinationGroupId = destinationGroupId && ws.groups.some(
          (group) => group.id === destinationGroupId && group.id !== groupId,
        ) ? destinationGroupId : null;
        const sessionIds = Object.entries(ws.assignments)
          .filter(([, assignedGroupId]) => assignedGroupId === groupId)
          .map(([sessionId]) => sessionId);
        if (!workspaceId.startsWith("cloud:")) set((state) => {
          const ws = state.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
          const groups = ws.groups.filter((g) => g.id !== groupId);
          const assignments = { ...ws.assignments };
          for (const sessionId of sessionIds) {
            if (validDestinationGroupId) {
              assignments[sessionId] = validDestinationGroupId;
            } else {
              delete assignments[sessionId];
            }
          }
          const collapsedGroupIds = (ws.collapsedGroupIds ?? []).filter((id) => id !== groupId);
          return {
            groupsByWorkspace: {
              ...state.groupsByWorkspace,
              [workspaceId]: { groups, assignments, collapsedGroupIds },
            },
          };
        });
        syncServerState(
          sessionGroupSyncHandler?.removeGroup(
            workspaceId,
            groupId,
            validDestinationGroupId,
          ),
          workspaceId,
        );
      },

      forgetWorkspace: (workspaceId) =>
        set((state) => {
          if (!(workspaceId in state.orderByWorkspace) && !(workspaceId in state.groupsByWorkspace)
            && !(workspaceId in state.promotedSideChatIdsByWorkspace)) return state;
          const { [workspaceId]: _o, ...orderRest } = state.orderByWorkspace;
          const { [workspaceId]: _g, ...groupsRest } = state.groupsByWorkspace;
          const { [workspaceId]: _p, ...promotedRest } = state.promotedSideChatIdsByWorkspace;
          return { orderByWorkspace: orderRest, groupsByWorkspace: groupsRest, promotedSideChatIdsByWorkspace: promotedRest };
        }),
    }),
    {
      name: "openwork.react.sessionManagement",
      storage: createJSONStorage(sessionManagementStorage),
      partialize: state => ({
        ...state,
        groupsByWorkspace: Object.fromEntries(Object.entries(state.groupsByWorkspace).filter(([id]) => !id.startsWith("cloud:"))),
      }),
      version: 1,
      migrate: migrateSessionManagementState,
    },
  ),
);

const EMPTY_PINNED = new Set<string>();
const EMPTY_UNREAD = new Set<string>();
const EMPTY_ORDER: string[] = [];

export function usePinnedSessionIds(): Set<string> {
  const ids = useSessionManagementStore((s) => s.pinnedIds);
  return ids.length ? new Set(ids) : EMPTY_PINNED;
}

export function useUnreadSessionIds(): Set<string> {
  const ids = useSessionManagementStore((s) => s.unreadIds);
  return ids.length ? new Set(ids) : EMPTY_UNREAD;
}

export function useSessionOrder(workspaceId: string): string[] {
  return useSessionManagementStore((s) => s.orderByWorkspace[workspaceId] ?? EMPTY_ORDER);
}

export function useWorkspaceGroups(workspaceId: string): WorkspaceGroupState {
  return useSessionManagementStore((s) => s.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE);
}
