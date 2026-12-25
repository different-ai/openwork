import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import type { DynamicToolUIPart } from "ai";
import type { AutomationChatCards } from "@/components/chat/message-list-provider";
import type { ConnectionAuthentication } from "./connection-authentication";

export type SessionProposalCardProps = {
  sessionId: string;
  workspaceId: string;
  part: DynamicToolUIPart;
  latest: boolean;
  readOnly: boolean;
  setPrompt: (text: string) => void;
  submitPrompt: (text: string) => Promise<boolean>;
  submitPromptDisabled?: boolean;
};

export type SessionGreetingProps = {
  sessionId: string;
  setPrompt: (text: string) => void;
};

export type SessionHeaderTitleProps = {
  sessionId: string | null;
  layout?: "compact";
  children: ReactNode;
};

export type SessionMentionableAgent = {
  id: string;
  name: string;
  routineCount?: number;
  paused?: boolean;
};

export type SessionAgentIdentity = {
  agentId: string | null;
  name: string;
};

export type SessionSidePaneExtension = {
  sessionIds: ReadonlySet<string>;
  Pane: ComponentType<{ sessionId: string; titlebar: boolean; onClose: () => void }>;
  close: (sessionId: string) => void;
};

export type SessionExtensions = {
  SidebarSection: ComponentType;
  HeaderTitle: ComponentType<SessionHeaderTitleProps>;
  Greeting: ComponentType<SessionGreetingProps>;
  ProposalCard: ComponentType<SessionProposalCardProps>;
  TranscriptFooter: ComponentType<{ sessionId: string }>;
  renderStandingChat?: (sessionId: string) => ReactNode;
  renderChatApprovalDock?: (completedAt: number, active: boolean, onContinue?: () => void | Promise<void>) => ReactNode;
  connectionAuthentication?: ReadonlyMap<string, ConnectionAuthentication>;
  mentionableAgents?: readonly SessionMentionableAgent[];
  sessionAgents?: ReadonlyMap<string, SessionAgentIdentity>;
  Panel: ComponentType<{ sessionId: string | null; compact?: boolean; framed?: boolean; titlebar?: boolean }>;
  sidePane?: SessionSidePaneExtension;
  proposalCards: boolean;
  automationCards?: AutomationChatCards;
  ownedSessionIds: ReadonlySet<string>;
  hiddenSidebarSessionIds: ReadonlySet<string>;
  composerPlaceholders: ReadonlyMap<string, string>;
};

const NO_SESSION_IDS: ReadonlySet<string> = new Set();
const NO_PLACEHOLDERS: ReadonlyMap<string, string> = new Map();

function Nothing() {
  return null;
}

function Passthrough({ children }: { children: ReactNode }) {
  return children;
}

const NO_SESSION_EXTENSIONS: SessionExtensions = {
  SidebarSection: Nothing,
  HeaderTitle: Passthrough,
  Greeting: Nothing,
  ProposalCard: Nothing,
  TranscriptFooter: Nothing,
  Panel: Nothing,
  proposalCards: false,
  ownedSessionIds: NO_SESSION_IDS,
  hiddenSidebarSessionIds: NO_SESSION_IDS,
  composerPlaceholders: NO_PLACEHOLDERS,
};

const SessionExtensionsContext = createContext<SessionExtensions>(NO_SESSION_EXTENSIONS);

export const SessionExtensionsProvider = SessionExtensionsContext.Provider;

export function useSessionExtensions(): SessionExtensions {
  return useContext(SessionExtensionsContext);
}

export const AUTOMATION_SESSION_TITLE_PREFIX = "Automation: ";
