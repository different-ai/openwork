import type { OpenworkSessionRef } from "@openwork/types/openwork-context";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { NewSessionDestination } from "./new-session-destination";

export type WorkbenchPane = "primary" | "secondary";
export type WorkbenchSessionTab = OpenworkSessionRef & {
  workspaceTitle?: string;
  draftDestination?: NewSessionDestination;
  pendingConversationId?: string;
};

type SessionKey = Pick<OpenworkSessionRef, "workspaceId" | "sessionId">;

export type WorkbenchSnapshot = {
  revision: number;
  primary: WorkbenchSessionTab | null;
  tabs: WorkbenchSessionTab[];
  secondary: WorkbenchSessionTab | null;
  focusedPane: WorkbenchPane;
  sideChats: Record<string, WorkbenchSessionTab[]>;
};

export type SyncWorkbenchInput = {
  workspaceId: string;
  workspaceTitle?: string;
  primarySessionId: string | null;
  sessions: OpenworkSessionRef[];
  sessionsKnown: boolean;
  archivedSessionIds?: string[];
};

const NO_SIDE_CHATS: readonly WorkbenchSessionTab[] = [];

const initialWorkbenchSnapshot: WorkbenchSnapshot = {
  revision: 0,
  sideChats: {},
  primary: null,
  tabs: [],
  secondary: null,
  focusedPane: "primary",
};

export function isSameWorkbenchSession(
  left: SessionKey | null | undefined,
  right: SessionKey | null | undefined,
) {
  return Boolean(left && right && left.workspaceId === right.workspaceId && left.sessionId === right.sessionId);
}

export function workbenchSessionKey(session: SessionKey) {
  return JSON.stringify([session.workspaceId, session.sessionId]);
}

export function workbenchSideChatsOf(
  snapshot: Pick<WorkbenchSnapshot, "sideChats">,
  owner: SessionKey | null | undefined,
): readonly WorkbenchSessionTab[] {
  return owner ? snapshot.sideChats[workbenchSessionKey(owner)] ?? NO_SIDE_CHATS : NO_SIDE_CHATS;
}

export function allWorkbenchSideChats(snapshot: Pick<WorkbenchSnapshot, "sideChats">): WorkbenchSessionTab[] {
  return Object.values(snapshot.sideChats).flat();
}

export function sideChatSystemContext(workspaceId: string, sessionId: string): string | undefined {
  const state = useWorkbenchStore.getState();
  const owner = Object.entries(state.sideChats).find(([, chats]) =>
    chats.some((chat) => isSameWorkbenchSession(chat, { workspaceId, sessionId })));
  const main = owner ? state.tabs.find((tab) => workbenchSessionKey(tab) === owner[0]) : null;
  if (!main) return undefined;
  return [
    "This is a side chat associated with a main conversation in OpenWork.",
    `Main conversation reference: ${JSON.stringify({ workspaceId: main.workspaceId, sessionId: main.sessionId })}.`,
    "When relevant, use the main conversation as background for this side chat. Retrieve it through available session tools before referring to details; do not assume you have read it. Follow the user's request here and keep replies in this side chat.",
  ].join("\n");
}

function sameTab(left: WorkbenchSessionTab | null, right: WorkbenchSessionTab | null) {
  if (!left || !right) return left === right;
  return isSameWorkbenchSession(left, right)
    && left.title === right.title
    && left.workspaceTitle === right.workspaceTitle;
}

function sameTabs(left: readonly WorkbenchSessionTab[], right: readonly WorkbenchSessionTab[]) {
  return left.length === right.length && left.every((tab, index) => sameTab(tab, right[index] ?? null));
}

function withRevision(current: WorkbenchSnapshot, next: Omit<WorkbenchSnapshot, "revision">): WorkbenchSnapshot {
  if (
    current.sideChats === next.sideChats
    && sameTab(current.primary, next.primary)
    && sameTab(current.secondary, next.secondary)
    && current.focusedPane === next.focusedPane
    && sameTabs(current.tabs, next.tabs)
  ) {
    return current;
  }
  return { ...next, revision: current.revision + 1 };
}

function findTab(tabs: readonly WorkbenchSessionTab[], session: SessionKey) {
  return tabs.find((tab) => isSameWorkbenchSession(tab, session));
}

function replaceOrAppendTab(tabs: WorkbenchSessionTab[], tab: WorkbenchSessionTab) {
  const index = tabs.findIndex((entry) => isSameWorkbenchSession(entry, tab));
  if (index === -1) return [...tabs, tab];
  return tabs.map((entry, entryIndex) => entryIndex === index ? { ...entry, ...tab } : entry);
}

function withoutSideChat(sideChats: Record<string, WorkbenchSessionTab[]>, session: SessionKey) {
  let changed = false;
  const next: Record<string, WorkbenchSessionTab[]> = {};
  for (const [owner, chats] of Object.entries(sideChats)) {
    const kept = chats.filter((chat) => !isSameWorkbenchSession(chat, session));
    if (kept.length !== chats.length) changed = true;
    if (kept.length > 0) next[owner] = kept;
  }
  return changed ? next : sideChats;
}

function focusedSideChat(
  sideChats: Record<string, WorkbenchSessionTab[]>,
  primary: WorkbenchSessionTab | null,
  preferred: SessionKey | null | undefined,
) {
  const chats = workbenchSideChatsOf({ sideChats }, primary);
  return (preferred ? findTab(chats, preferred) : undefined) ?? chats.at(-1) ?? null;
}

function withSideChats(
  current: WorkbenchSnapshot,
  sideChats: Record<string, WorkbenchSessionTab[]>,
  focus: { secondary?: SessionKey | null; pane?: WorkbenchPane } = {},
): WorkbenchSnapshot {
  const secondary = focusedSideChat(sideChats, current.primary, focus.secondary === undefined ? current.secondary : focus.secondary);
  const pane = focus.pane ?? current.focusedPane;
  return withRevision(current, {
    sideChats,
    primary: current.primary,
    tabs: current.tabs,
    secondary,
    focusedPane: secondary ? pane : "primary",
  });
}

export function syncWorkbenchSnapshot(
  current: WorkbenchSnapshot,
  input: SyncWorkbenchInput,
): WorkbenchSnapshot {
  const workspaceTitle = input.workspaceTitle?.trim() || input.workspaceId;
  const available = new Map<string, WorkbenchSessionTab>();
  for (const session of input.sessions) {
    const key = workbenchSessionKey(session);
    if (!available.has(key)) available.set(key, { ...session, workspaceTitle });
  }
  const archivedSessionIds = new Set(input.archivedSessionIds);
  let tabs = current.tabs
    .filter((tab) => (
      tab.workspaceId !== input.workspaceId
      || !archivedSessionIds.has(tab.sessionId)
      || tab.sessionId === input.primarySessionId
    ))
    .map((tab) => {
      const fresh = available.get(workbenchSessionKey(tab));
      return fresh ? { ...tab, ...fresh } : tab;
    });

  let primary: WorkbenchSessionTab | null = null;
  if (input.primarySessionId) {
    const ref = { workspaceId: input.workspaceId, sessionId: input.primarySessionId };
    primary = available.get(workbenchSessionKey(ref)) ?? findTab(tabs, ref) ?? { ...ref, workspaceTitle };
    tabs = replaceOrAppendTab(tabs, primary);
  }

  let changed = false;
  const retained: Record<string, WorkbenchSessionTab[]> = {};
  for (const [owner, chats] of Object.entries(current.sideChats)) {
    if (!tabs.some((tab) => workbenchSessionKey(tab) === owner)) {
      changed = true;
      continue;
    }
    const kept = chats.flatMap((chat) => {
      const tab = findTab(tabs, chat);
      return tab ? [tab] : [];
    });
    if (kept.length !== chats.length || kept.some((chat, index) => chat !== chats[index])) changed = true;
    if (kept.length > 0) retained[owner] = kept;
  }
  const sideChats = changed ? retained : current.sideChats;
  const secondary = focusedSideChat(sideChats, primary, current.secondary);

  return withRevision(current, {
    sideChats,
    primary,
    tabs,
    secondary,
    focusedPane: secondary && isSameWorkbenchSession(primary, current.primary) ? current.focusedPane : "primary",
  });
}

export function useRouteWorkbench(input: SyncWorkbenchInput): WorkbenchSnapshot {
  const current = useWorkbenchStore();
  const snapshot = useMemo(() => syncWorkbenchSnapshot(current, input), [current, input]);
  const sync = current.sync;
  useEffect(() => {
    sync(input);
  }, [sync, input]);
  return snapshot;
}

export function openWorkbenchTab(
  current: WorkbenchSnapshot,
  tab: WorkbenchSessionTab,
): WorkbenchSnapshot {
  return withRevision(current, {
    sideChats: current.sideChats,
    primary: current.primary,
    tabs: replaceOrAppendTab(current.tabs, tab),
    secondary: current.secondary,
    focusedPane: current.focusedPane,
  });
}

export function closeWorkbenchTab(
  current: WorkbenchSnapshot,
  tab: SessionKey,
  promoteSecondary = true,
): WorkbenchSnapshot {
  const tabs = current.tabs.filter((entry) => !isSameWorkbenchSession(entry, tab));
  const closesPrimary = isSameWorkbenchSession(current.primary, tab);
  const promoted = closesPrimary && promoteSecondary ? current.secondary : null;
  const primary = closesPrimary ? promoted : current.primary;
  const owned = { ...current.sideChats };
  delete owned[workbenchSessionKey(tab)];
  let sideChats = withoutSideChat(owned, tab);
  if (promoted) sideChats = withoutSideChat(sideChats, promoted);
  const secondary = focusedSideChat(sideChats, primary, closesPrimary ? null : current.secondary);
  return withRevision(current, {
    sideChats,
    primary,
    tabs,
    secondary,
    focusedPane: secondary && !closesPrimary && current.focusedPane === "secondary" && !isSameWorkbenchSession(current.secondary, tab)
      ? "secondary" : "primary",
  });
}

export function setWorkbenchSideChat(
  current: WorkbenchSnapshot,
  owner: SessionKey,
  session: SessionKey,
): WorkbenchSnapshot {
  if (!findTab(current.tabs, owner) || isSameWorkbenchSession(session, owner)) return current;
  const chat = findTab(current.tabs, session);
  if (!chat) return current;
  const ownerKey = workbenchSessionKey(owner);
  const listed = workbenchSideChatsOf(current, owner);
  const sideChats = listed.some((entry) => isSameWorkbenchSession(entry, chat))
    ? { ...current.sideChats, [ownerKey]: listed.map((entry) => isSameWorkbenchSession(entry, chat) ? chat : entry) }
    : (() => {
        const others = withoutSideChat(current.sideChats, chat);
        return { ...others, [ownerKey]: [...(others[ownerKey] ?? []), chat] };
      })();
  const ownsVisibleSession = isSameWorkbenchSession(current.primary, owner);
  return withSideChats(current, sideChats, ownsVisibleSession ? { secondary: chat, pane: "secondary" } : {});
}

export type OpenSideChatOptions = {
  singleSlot?: boolean;
  activateOwner?: boolean;
  additionalPane?: boolean;
  preservePane?: (pane: WorkbenchSessionTab) => boolean;
};

export function openWorkbenchSideChatForOwner(
  current: WorkbenchSnapshot,
  owner: WorkbenchSessionTab,
  sideChat: WorkbenchSessionTab,
  options: OpenSideChatOptions = {},
): WorkbenchSnapshot {
  if (isSameWorkbenchSession(owner, sideChat)) return current;
  const chats = workbenchSideChatsOf(current, owner);
  const active = (isSameWorkbenchSession(current.primary, owner) && current.focusedPane === "secondary" && current.secondary
    ? findTab(chats, current.secondary) : undefined) ?? chats.at(-1);
  const activated = options.activateOwner && !isSameWorkbenchSession(current.primary, owner)
    ? { ...current, primary: owner, secondary: null, focusedPane: "primary" as const } : current;
  const withTabs = openWorkbenchTab(openWorkbenchTab(activated, owner), sideChat);
  if (!options.singleSlot || findTab(chats, sideChat) || !active || options.additionalPane || options.preservePane?.(active)) {
    return setWorkbenchSideChat(withTabs, owner, sideChat);
  }
  const replaced = replaceWorkbenchSideChat(withTabs, active, sideChat);
  return isSameWorkbenchSession(replaced.primary, owner) ? focusWorkbenchSideChat(replaced, sideChat) : replaced;
}

export function replaceWorkbenchSideChat(
  current: WorkbenchSnapshot,
  from: SessionKey,
  to: SessionKey,
): WorkbenchSnapshot {
  const chat = findTab(current.tabs, to);
  if (!chat) return current;
  if (!Object.values(current.sideChats).some((chats) => chats.some((entry) => isSameWorkbenchSession(entry, from)))) return current;
  const sideChats = Object.fromEntries(Object.entries(current.sideChats).flatMap(([owner, chats]) => {
    const next = chats.flatMap((entry) => isSameWorkbenchSession(entry, from) ? [chat]
      : isSameWorkbenchSession(entry, chat) ? [] : [entry]);
    return next.length > 0 ? [[owner, next]] : [];
  }));
  const wasFocused = isSameWorkbenchSession(current.secondary, from);
  return withSideChats(current, sideChats, wasFocused ? { secondary: chat } : {});
}

export function removeWorkbenchSideChat(
  current: WorkbenchSnapshot,
  session: SessionKey,
): WorkbenchSnapshot {
  const sideChats = withoutSideChat(current.sideChats, session);
  if (sideChats === current.sideChats) return current;
  const closesFocused = isSameWorkbenchSession(current.secondary, session);
  return withSideChats(current, sideChats, closesFocused ? { secondary: null, pane: "primary" } : {});
}

export function setWorkbenchSplit(
  current: WorkbenchSnapshot,
  session: SessionKey | null,
): WorkbenchSnapshot {
  if (!current.primary) return current;
  if (!session) return current.secondary ? removeWorkbenchSideChat(current, current.secondary) : current;
  return setWorkbenchSideChat(current, current.primary, session);
}

export function navigateWorkbenchSideChat(
  current: WorkbenchSnapshot,
  session: SessionKey,
): WorkbenchSnapshot {
  if (!current.secondary) return setWorkbenchSplit(current, session);
  if (workbenchSideChatsOf(current, current.primary).some((chat) => isSameWorkbenchSession(chat, session))) {
    return focusWorkbenchSideChat(current, session);
  }
  return replaceWorkbenchSideChat(current, current.secondary, session);
}

export function focusWorkbenchSideChat(
  current: WorkbenchSnapshot,
  session: SessionKey,
): WorkbenchSnapshot {
  const chat = findTab(workbenchSideChatsOf(current, current.primary), session);
  if (!chat) return current;
  return withRevision(current, {
    sideChats: current.sideChats,
    primary: current.primary,
    tabs: current.tabs,
    secondary: chat,
    focusedPane: "secondary",
  });
}

export function focusWorkbenchPane(
  current: WorkbenchSnapshot,
  pane: WorkbenchPane,
): WorkbenchSnapshot {
  const focusedPane = pane === "secondary" && !current.secondary ? "primary" : pane;
  return withRevision(current, {
    sideChats: current.sideChats,
    primary: current.primary,
    tabs: current.tabs,
    secondary: current.secondary,
    focusedPane,
  });
}

type WorkbenchStore = WorkbenchSnapshot & {
  sync: (input: SyncWorkbenchInput) => void;
  openTab: (tab: WorkbenchSessionTab) => void;
  closeTab: (tab: SessionKey) => void;
  archiveTab: (tab: SessionKey) => void;
  setSplit: (session: SessionKey | null) => void;
  navigateSplit: (session: SessionKey) => void;
  setSideChat: (owner: WorkbenchSessionTab, session: WorkbenchSessionTab) => void;
  openSideChatForOwner: (owner: WorkbenchSessionTab, sideChat: WorkbenchSessionTab, options?: OpenSideChatOptions) => void;
  replaceSideChat: (from: SessionKey, to: SessionKey) => void;
  removeSideChat: (session: SessionKey) => void;
  focusSideChat: (session: SessionKey) => void;
  focusPane: (pane: WorkbenchPane) => void;
};

function isPersistedTab(value: unknown): value is WorkbenchSessionTab {
  return typeof value === "object" && value !== null
    && typeof Reflect.get(value, "sessionId") === "string" && typeof Reflect.get(value, "workspaceId") === "string";
}

function persistedSideChats(value: unknown): Record<string, WorkbenchSessionTab[]> {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([owner, chats]: [string, unknown]) => {
    const list = (Array.isArray(chats) ? chats : [chats]).filter(isPersistedTab);
    return list.length > 0 ? [[owner, list]] : [];
  }));
}

export const useWorkbenchStore = create<WorkbenchStore>()(persist((set) => ({
  ...initialWorkbenchSnapshot,
  sync: (input) => set((state) => syncWorkbenchSnapshot(state, input)),
  openTab: (tab) => set((state) => openWorkbenchTab(state, tab)),
  closeTab: (tab) => set((state) => closeWorkbenchTab(state, tab)),
  archiveTab: (tab) => set((state) => closeWorkbenchTab(state, tab, false)),
  setSplit: (session) => set((state) => setWorkbenchSplit(state, session)),
  navigateSplit: (session) => set((state) => navigateWorkbenchSideChat(state, session)),
  setSideChat: (owner, session) => set((state) => setWorkbenchSideChat(state, owner, session)),
  openSideChatForOwner: (owner, sideChat, options) => set((state) => openWorkbenchSideChatForOwner(state, owner, sideChat, options)),
  replaceSideChat: (from, to) => set((state) => replaceWorkbenchSideChat(state, from, to)),
  removeSideChat: (session) => set((state) => removeWorkbenchSideChat(state, session)),
  focusSideChat: (session) => set((state) => focusWorkbenchSideChat(state, session)),
  focusPane: (pane) => set((state) => focusWorkbenchPane(state, pane)),
}), {
  name: "openwork.session-splits.v1",
  merge: (persisted, current) => {
    const saved = typeof persisted === "object" && persisted !== null ? persisted : {};
    const tabs = Reflect.get(saved, "tabs");
    return {
      ...current,
      tabs: Array.isArray(tabs) ? tabs.filter(isPersistedTab) : current.tabs,
      sideChats: persistedSideChats(Reflect.get(saved, "sideChats")),
    };
  },
  partialize: (state) => ({ tabs: state.tabs, sideChats: state.sideChats }),
}));
