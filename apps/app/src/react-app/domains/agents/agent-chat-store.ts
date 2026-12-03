import type { ArtifactItem } from "@openwork/artifacts";
import type { RemoteDesktopTask, RemoteDesktopView } from "@openwork/remote-desktop";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import type { AgentScope } from "./agents-runtime";

export const PERSISTED_AGENT_CHAT_STORE_KEY = "openwork:personal-agent-chats:v2";

export type AgentChat = AgentScope & {
  workspaceId: string;
  sessionId: string;
  agentId: string | null;
  agentName: string | null;
  proposalId: string | null;
  routineId: string | null;
  routineName: string | null;
  firstRunId: string | null;
  chatLinkPending?: boolean;
  asked: boolean;
  createdAt: number;
};

type StoredAgentChat = Omit<AgentChat, "denBaseUrl" | "principal"> & Partial<Pick<AgentScope, "denBaseUrl" | "principal">>;

export type AgentChatProgress = Partial<Pick<AgentChat, "agentId" | "agentName" | "proposalId" | "routineId" | "routineName" | "firstRunId" | "chatLinkPending">>;

export type AgentPanelView = "overview" | "settings" | "memory";

export type AgentSettingsScope = "all" | "connectors" | "skills";

export type AgentSideView =
  | { kind: "artifact"; file: ArtifactItem }
  | { kind: "desktop"; view: RemoteDesktopView; task?: RemoteDesktopTask };

export type AgentSideState = {
  opened: AgentSideView | null;
  expanded: boolean;
  control: boolean;
  held: boolean;
};

export const EMPTY_AGENT_SIDE: AgentSideState = { opened: null, expanded: false, control: false, held: false };

type AgentChatStore = {
  chats: Record<string, StoredAgentChat>;
  order: Record<string, string[]>;
  panel: { chatKey: string; view: AgentPanelView; scope?: AgentSettingsScope } | null;
  sides: Record<string, AgentSideState>;
  setSide: (chatKey: string, change: Partial<AgentSideState> | ((current: AgentSideState) => Partial<AgentSideState>)) => void;
  open: (chat: AgentScope & Pick<AgentChat, "workspaceId" | "sessionId"> & AgentChatProgress) => void;
  save: (scope: AgentScope, sessionId: string, progress: AgentChatProgress) => void;
  markAsked: (scope: AgentScope, sessionId: string) => void;
  forget: (scope: AgentScope, sessionId: string) => void;
  setPanel: (chatKey: string | null, view?: AgentPanelView, scope?: AgentSettingsScope) => void;
  reorder: (scope: AgentScope, keys: string[]) => void;
};

export function agentChatKey(scope: AgentScope, sessionId: string): string {
  return JSON.stringify([scope.denBaseUrl, scope.organizationId, scope.principal, sessionId]);
}

export function agentOrderKey(scope: AgentScope): string {
  return JSON.stringify([scope.denBaseUrl, scope.organizationId, scope.principal]);
}

function chatInScope(chat: StoredAgentChat, scope: AgentScope): chat is AgentChat {
  return Boolean(scope.principal) && chat.principal === scope.principal
    && chat.organizationId === scope.organizationId && chat.denBaseUrl === scope.denBaseUrl;
}

export function agentChatsInScope(chats: Record<string, StoredAgentChat>, scope: AgentScope): AgentChat[] {
  return Object.values(chats).filter((chat) => chatInScope(chat, scope));
}

export const useAgentChatStore = create<AgentChatStore>()(persist((set) => ({
  chats: {},
  order: {},
  panel: null,
  sides: {},
  setSide: (chatKey, change) => set((state) => {
    const current = state.sides[chatKey] ?? EMPTY_AGENT_SIDE;
    const patch = typeof change === "function" ? change(current) : change;
    const next = { ...current, ...patch };
    const same = next.opened === current.opened && next.expanded === current.expanded
      && next.control === current.control && next.held === current.held;
    return same ? state : { sides: { ...state.sides, [chatKey]: next } };
  }),
  open: (chat) => set((state) => {
    const key = agentChatKey(chat, chat.sessionId);
    const existing = agentChatFor(state.chats, chat, chat.sessionId) ?? {
      agentId: null,
      agentName: null,
      proposalId: null,
      routineId: null,
      routineName: null,
      firstRunId: null,
      asked: false,
      createdAt: Date.now(),
    };
    return { chats: { ...state.chats, [key]: { ...existing, ...chat } } };
  }),
  save: (scope, sessionId, progress) => set((state) => {
    const chat = agentChatFor(state.chats, scope, sessionId);
    return chat ? { chats: { ...state.chats, [agentChatKey(scope, sessionId)]: { ...chat, ...progress } } } : state;
  }),
  markAsked: (scope, sessionId) => set((state) => {
    const chat = agentChatFor(state.chats, scope, sessionId);
    return chat && !chat.asked ? { chats: { ...state.chats, [agentChatKey(scope, sessionId)]: { ...chat, asked: true } } } : state;
  }),
  forget: (scope, sessionId) => set((state) => {
    const key = agentChatKey(scope, sessionId);
    const { [key]: _removed, ...chats } = state.chats;
    return { chats, panel: state.panel?.chatKey === key ? null : state.panel };
  }),
  setPanel: (chatKey, view = "overview", scope) => set({ panel: chatKey === null ? null : { chatKey, view, scope } }),
  reorder: (scope, keys) => set((state) => ({ order: { ...state.order, [agentOrderKey(scope)]: keys } })),
}), {
  name: PERSISTED_AGENT_CHAT_STORE_KEY,
  storage: createJSONStorage(() => localStorage),
  partialize: (state) => ({ chats: state.chats, order: state.order }),
}));

export function takeBackDesktop(chatKey: string): boolean {
  const store = useAgentChatStore.getState();
  const side = store.sides[chatKey];
  if (!side?.control && !side?.held) return false;
  store.setSide(chatKey, { control: false, held: false });
  return true;
}

export function isStandingChat(chat: Pick<AgentChat, "agentId" | "routineId" | "proposalId">): boolean {
  return chat.agentId !== null && (chat.routineId !== null || chat.proposalId === null);
}

export function agentChatFor(chats: Record<string, StoredAgentChat>, scope: AgentScope | null, sessionId: string | null): AgentChat | null {
  if (!scope || !sessionId) return null;
  const chat = chats[agentChatKey(scope, sessionId)];
  return chat && chatInScope(chat, scope) ? chat : null;
}

export function agentChatForAgent(chats: Record<string, StoredAgentChat>, scope: AgentScope, workspaceId: string, agentId: string): AgentChat | null {
  return agentChatsInScope(chats, scope)
    .filter((chat) => chat.workspaceId === workspaceId && chat.agentId === agentId)
    .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
}
