/** @jsxImportSource react */
import * as React from "react";
import type { WorkbenchSessionTab } from "../chat/workbench-store";
import type { SidebarSessionItem, WorkspaceConnectionState } from "../../../../app/types";
import type { SessionNumberShortcutOs } from "../../../shell/session-number-shortcuts";
import type { SessionWaitingKind } from "../status/session-activity-store";

export type SidebarContextValue = {
  projects?: boolean;
  chatGroups?: import("./chat-groups").ChatGroupControls;
  projectMoveTargets?: readonly import("./chat-projects").ProjectMoveTarget[];
  onMoveSessionToProject?: (
    session: import("./session-selection-store").SessionSelectionRef,
    target: import("./chat-projects").ProjectMoveTarget,
  ) => void | Promise<void>;
  draftScope?: string | null;
  parentSideChats?: boolean;
  sideChatStatusById?: Record<string, string>;
  sideChatDisclosure?: {
    childrenOf: (workspaceId: string, parentId: string) => readonly SidebarSessionItem[];
    isExpanded: (workspaceId: string, parentId: string) => boolean;
    toggle: (workspaceId: string, parentId: string) => void;
    openPanes: ReadonlyMap<string, WorkbenchSessionTab>;
    focusedPane?: WorkbenchSessionTab;
    onOpen: (workspaceId: string, parentId: string, sideChat: SidebarSessionItem) => void;
    onOpenAsMain: (pane: WorkbenchSessionTab) => void;
  };
  onPromoteSideChat?: (workspaceId: string, sessionId: string, options?: { showUndo?: boolean }) => void;
  onReturnSideChatToParent?: (workspaceId: string, sessionId: string) => void;
  returnToParentEligibilityFor?: (workspaceId: string, sessionId: string) => import("./parent-side-chats").ReturnToParentEligibility | null;
  onCloseSidePane?: (pane: { workspaceId: string; sessionId: string }) => void;
  selectedWorkspaceId: string;
  selectedSessionId: string | null;
  developerMode: boolean;
  showSessionActions?: boolean;
  sessionStatusById?: Record<string, string>;
  sideChatCreateDisabledReason?: string;
  sessionAttentionLabelById?: Record<string, string>;
  sessionAttentionSourceById?: Record<string, "child" | "descendant">;
  sessionAttentionKindById?: Record<string, SessionWaitingKind>;
  newTaskDisabled: boolean;
  connectingWorkspaceId: string | null;
  workspaceConnectionStateById: Record<string, WorkspaceConnectionState>;
  onSelectWorkspace: (workspaceId: string) => Promise<boolean> | boolean | void;
  onOpenSession: (workspaceId: string, sessionId: string) => void;
  prefetchIntent?: import("../surface/session-history").SessionPrefetchIntent;
  onPrefetchSession?: (workspaceId: string, sessionId: string) => void | (() => void);
  onCreateTaskInWorkspace: (workspaceId: string, groupId?: string, sectionId?: string) => void;
  onCreateSplitTaskInWorkspace: (workspaceId: string) => void;
  onOpenRenameSession?: (sessionId: string, workspaceId: string) => void;
  onOpenDeleteSession?: (sessionId: string, workspaceId: string) => void;
  onArchiveSession?: (sessionId: string, archived: boolean, workspaceId: string) => void;
  onArchiveSessions?: (sessions: { workspaceId: string; sessionId: string }[], archived: boolean) => void;
  isSessionArchived: (workspaceId: string, sessionId: string) => boolean;
  archiveDisabledReason?: string;
  onOpenCreateGroupModal?: (workspaceId: string) => void;
  onOpenRenameWorkspace: (workspaceId: string) => void;
  onRevealWorkspace: (workspaceId: string) => void;
  onOpenProjectSettings?: (workspaceId: string, groupId?: string) => void;
  onForgetWorkspace: (workspaceId: string) => void;
  expandWorkspace: (workspaceId: string) => void;
  toggleWorkspaceExpanded: (workspaceId: string) => void;
  expandedWorkspaceIds: Set<string>;
  sessionNumberShortcutOs: SessionNumberShortcutOs;
  sessionNumberShortcutByTarget: ReadonlyMap<string, number>;
};

export const SidebarContext = React.createContext<SidebarContextValue | null>(null);

export function useSidebarContext() {
  const context = React.use(SidebarContext);
  if (!context) throw new Error("useSidebarContext must be used within SidebarProvider");
  return context;
}
