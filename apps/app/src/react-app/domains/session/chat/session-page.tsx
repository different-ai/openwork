/** @jsxImportSource react */
import { focusPromptSoon } from "../surface/composer/prompt-focus";
import { focusPaneComposerSoon } from "./workbench-pane-focus";
import { isOpencodeConfigErrorMessage } from "@openwork/types/opencode-config-error";
import { childOrigin, prepareChildReturn } from "@/lib/child-navigation";
import { newSessionDraftOwnerKey } from "./new-session-destination";
import { canCloseSideChatPane, closeSideChatPane, hasSideChatDraftContent } from "./close-side-chat-pane";
import { returnToParentEligibility, returnToParentMenuProps, type ParentSideChatIndex } from "../sidebar/parent-side-chats";
import { SessionTitleFind, SessionTitleMenu } from "./session-title-menu";
import { markFeatureUsed } from "@/app/lib/den";
import { usePendingConversationStore } from "./pending-conversation-store";
import { PendingConversationView } from "./pending-conversation";
import type { CSSProperties, ReactNode, Ref } from "react";
import { APP_ACTION_EVENT, appActionFromEvent } from "@/react-app/kernel/app-actions";
import { AppFrame } from "@/react-app/kernel/modules/app-frame";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { usePanelRef } from "react-resizable-panels";
import { DesktopUpdateButton } from "../../settings/state/desktop-updater-provider";
import { Archive, ArchiveRestore, ArrowLeft, ChevronDown, Cloud, FileText, Globe, Columns2, MoreHorizontal, PanelRight, PanelRightClose, TextSearch, Zap } from "lucide-react";

import { resolveExtensionIconSrc } from "@/react-app/design-system/extension-icon-src";
import { t } from "../../../../i18n";
import { useCloudSignIn } from "../../cloud/sign-in-return";
import { type OpenworkServerClient, type OpenworkServerStatus } from "../../../../app/lib/openwork-server";
import { getDisplaySessionTitle } from "../../../../app/lib/session-title";
import type { BootPhase } from "../../../../app/lib/startup-boot";
import { openDesktopUrl, type WorkspaceInfo } from "../../../../app/lib/desktop";
import type {
  ComposerAttachment,
  PendingPermission,
  PendingQuestion,
  ProviderListItem,
  TodoItem,
  WorkspaceConnectionState,
  WorkspaceSessionGroup,
} from "../../../../app/types";
import { Button } from "@/components/ui/button";
import { TaskRecovery } from "@/components/chat/task-recovery";
import { toast } from "@/components/ui/sonner";
import { useIsMobile } from "@/hooks/use-mobile";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SessionReferenceProvider } from "@/components/chat/session-reference-context";
import type { SessionMetadataCallbacks, SessionMetadataRuntime, SessionReference, SessionReferenceIdentity, SessionReferenceInventory } from "@/components/chat/session-reference";
import { openSessionReference } from "./session-reference-navigation";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { GroupCreationContent } from "../sidebar/project-dialog";
import { ConfirmModal } from "../../../design-system/modals/confirm-modal";
import { useDenAuth } from "../../cloud/den-auth-provider";
import { panelSessionForChatItem, panelSessionForWorkbench } from "./workbench-panel-session";
import { WorkbenchPanelGroup, PRIMARY_PANEL_ID, sideChatPanelId } from "./workbench-panel-group";
import ProviderAuthModal, { type ProviderAuthModalProps } from "../../connections/provider-auth/provider-auth-modal";
import { RenameSessionModal } from "../modals/rename-session-modal";
import { AppSidebar } from "../sidebar/app-sidebar";
import type { ChatHistoryStatus } from "../sidebar/session-feed";
import { projectArchive, projectForChat, projectGroup, projectHistory, projectLabel, type ChatProjects, type ProjectMoveTarget } from "../sidebar/chat-projects";
import { WorkbenchPaneHeader } from "./workbench-pane-header";
import { SessionHeaderOrigin } from "./session-header-origin";
import { ComputerHeaderProvider, SessionHeaderComputerSlot } from "../surface/composer/session-computer-header";
import { MainSidebarControls } from "../../../shell/sidebar-chrome";
import { MobileChatActions, MobileChatNavigation } from "./mobile-chat-navigation";
import { useSessionManagementStore } from "../sidebar/session-management-store";
import { ActionMenuItems } from "@/components/ui/action-menu-items";
import type { MenuAction } from "@/components/ui/action-menu-model";
import { COMPACT_MENU_CONTENT_CLASS } from "../sidebar/compact-menu-style";
import { buildSessionMenuActions, captureSessionActionTarget, chatGroupMenu, type SessionActionTarget } from "../sidebar/session-menu-actions";
import type { SessionArchiveToggle } from "../sidebar/use-session-archive";
import { useLatestHandlers } from "@/react-app/infra/latest-functions";
import { SessionSurface, type SessionSurfaceProps } from "../surface/session-surface";
import { useSessionFindStore } from "../surface/find-store";
import {
  SidebarInset,
  SidebarProvider,
} from "@/components/ui/sidebar";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { SessionEmptyHero, type SessionEmptyHeroProps } from "./session-empty-hero";
import type { NewTaskComposerContext, NewTaskComposerHandoff } from "./new-task-composer";
import type { SessionCloudMcpMaintenanceState } from "../../connections/use-session-mcp-maintenance";
import { OwDotTicker } from "../../../shell/dot-ticker";
import { useReactRenderWatchdog } from "../../../shell/react-render-watchdog";
import { useShellConfig } from "../../../shell/shell-config";
import { type SidePanelItem, useUiStateStore } from "../../../shell/ui-state-store";
import type { SessionNumberShortcutsState } from "../../../shell/session-number-shortcuts";
import { useBootOverlayVisible } from "../../../shell/boot-state";
import {
  OPEN_SESSION_ACTION_EVENT,
  sessionDialogRequestFromEvent,
} from "../../../shell/session-actions-bus";

import { isElectronRuntime, isMacPlatform } from "../../../../app/utils";
import { isCollectibleArtifactTarget, isLocalhostBrowserTarget, isOpenableFileTarget, type OpenTarget } from "../artifacts/open-target";
import type { ArtifactFileService } from "../artifacts/artifact-file-service";
import { openSessionFile } from "../artifacts/open-session-file";
import { fileOriginForRuntime } from "../artifacts/resolve-open-target";
import { OpenTargetProvider, useOfficeVisualReview, type OpenTargetOptions } from "@/lib/target-provider";
import { createFileActionController, fileActionDesktopOs, fileActionRuntimeKey } from "../artifacts/file-actions/run-file-action";
import { SidePanel } from "../panel/side-panel";
import { getSidePanelSessionKey } from "../panel/side-panel-session";
import { PanelSessionProvider } from "@/react-app/kernel/panel-session-context";
import { useSessionExtensions } from "@/react-app/kernel/session-extensions";

import { isFilesRailActive, openFileTabId, type EmptyPanelView } from "../panel/files-rail";
import { useCreateTab, useOpenBrowserRailPane } from "../panel/use-side-panel-tabs";
import { useBrowserPresentationController } from "../panel/use-browser-presentation";
import { useBrowserAgentTurns } from "../panel/agent-viewport";
import { personBrowserPanelWidth } from "../panel/browser-panel-width";
import { BrowserPresentationSurfaces, BrowserRailButton } from "../panel/browser-presentation";
import { DebugRailProvider, DebugRailSlot } from "../panel/debug-rail-slot";
import { SessionDebugPanel } from "../surface/debug-panel";
import { FloatingSlotProvider, SessionFloatingLayer } from "../panel/floating-slot";
import { useCloudChatAccess } from "../status/use-desktop-feature";
import { useRemoteHelperScope } from "../remote-threads/use-remote-helper-scope";
import { SelectionSideChat } from "../links/selection-side-chat";
import { appendQuoteToDraft } from "../links/selection-quote";
import { getComposerDraft, useComposerStateStore } from "../surface/composer-state-store";
import { RetainedArtifactSurface } from "../../dashboard/retained-artifact-surface";
import { CloudComputerControl } from "../computer/cloud-computer-control";
import { ComputerControl } from "../computer/computer-control";
import { useComputerEndTurn } from "../computer/computer-store";
import { TerminalDock } from "../terminal/terminal-dock";
import { useActivePanelTab, usePanelTabStore, useSessionPanelState } from "../panel/panel-tab-store";
import { useWorkspaceShellLayout } from "../../../shell/workspace-shell-layout";
import { useControlAction, type OpenworkControlAction } from "../../../shell/control/control-provider";
import { cn } from "@/lib/utils";
import { useRouteWorkbench, useWorkbenchStore, workbenchSideChatsOf, type WorkbenchSessionTab } from "./workbench-store";
import { isSameWorkbenchSession, workbenchSessionKey } from "./workbench-store";
import { ReactSessionRuntime } from "../sync/runtime-sync";
import type { SessionWaitingKind } from "../status/session-activity-store";
import { useSessionInteractions } from "../sync/use-session-interactions";
import { createClient } from "@/app/lib/opencode";
import { createClientV2, isOpencodeV2BaseUrl } from "@/app/lib/opencode-v2-adapter";
import {
  availableNarrowPane,
  NarrowPaneSwitcher,
  SessionFrame,
  shouldShowNarrowPaneSwitcher,
  type NarrowPaneOption,
  type NarrowSessionPane,
} from "./responsive-session-layout";

const STARTUP_SKELETON_ROWS = [
  { id: "intro", titleWidth: "42%", bodyWidth: "88%" },
  { id: "middle", titleWidth: "56%", bodyWidth: "88%" },
  { id: "final", titleWidth: "36%", bodyWidth: "74%" },
];
const EMPTY_TRANSCRIPT_TARGETS: OpenTarget[] = [];
const EMPTY_SESSION_REFERENCE_INVENTORIES: readonly SessionReferenceInventory[] = [];

export type OpenSessionTab = WorkbenchSessionTab;

type StatusBarOverrides = {
  showSettingsButton: boolean;
  reloadBusy: boolean;
  reloadError: string | null;
  openWorkConnectState: SessionCloudMcpMaintenanceState;
  onOpenDiagnostics: () => void;
};

export type SessionPageHistoryControls = {
  canUndo: boolean;
  canRedo: boolean;
  busyAction: "undo" | "redo" | null;
  onUndo: () => void | Promise<void>;
  onRedo: () => void | Promise<void>;
};

export type SessionPageSidebarProps = {
  projects?: ChatProjects;
  onNewChat?: () => void;
  onConnectFolder?: () => void;
  workspaceSessionGroups: WorkspaceSessionGroup[];
  desktopRuns: ReadonlyMap<string, ReadonlySet<string>>;
  selectedWorkspaceId: string;
  selectedSessionId: string | null;
  developerMode: boolean;
  sessionStatusById: Record<string, string>;
  sideChatErrorParentIds?: ReadonlySet<string>;
  sessionAttentionLabelById?: Record<string, string>;
  sessionAttentionSourceById?: Record<string, "child" | "descendant">;
  sessionAttentionKindById?: Record<string, SessionWaitingKind>;
  connectingWorkspaceId: string | null;
  workspaceConnectionStateById: Record<string, WorkspaceConnectionState>;
  newTaskDisabled: boolean;
  chatHistoryStatus?: ChatHistoryStatus;
  onRetryChatHistory?: () => void;
  sidebarHydratedFromCache: boolean;
  startupPhase: BootPhase;
  onSelectWorkspace: (workspaceId: string) => Promise<boolean> | boolean | void;
  onOpenSession: (workspaceId: string, sessionId: string) => void;
  onPrefetchSession?: (workspaceId: string, sessionId: string) => void | (() => void);
  onCreateTaskInWorkspace: (workspaceId: string, groupId?: string, sectionId?: string) => void;
  onCreateSplitTaskInWorkspace: (workspaceId: string) => void;
  onCreateTaskWithPrompt?: (
    workspaceId: string,
    prompt: string,
    attachments?: ComposerAttachment[],
    handoff?: NewTaskComposerHandoff,
  ) => Promise<void>;
  onOpenRenameWorkspace: (workspaceId: string) => void;
  onRevealWorkspace: (workspaceId: string) => void;
  onOpenProjectSettings?: (workspaceId: string, groupId?: string) => void;
  onMoveSessionToProject?: (session: { workspaceId: string; sessionId: string }, target: ProjectMoveTarget) => void | Promise<void>;
  onRetryWorkspace: (workspaceId: string) => Promise<unknown> | void;
  onForgetWorkspace: (workspaceId: string) => void;
  onOpenCreateWorkspace: () => void;
  automationsActive?: boolean;
  automationsNeedAttention?: boolean;
  automationNotice?: string;
  onOpenAutomations?: () => void;
  dashboardActive?: boolean;
  dashboardLabel?: string;
  onOpenDashboard?: () => void;
  onOpenSessionSearch?: () => void;
  onReorderWorkspaces?: (workspaceIds: string[]) => void;
};

export type SessionPageSurfaceProps = Omit<
  SessionSurfaceProps,
  "client" | "workspaceId" | "sessionId" | "opencodeBaseUrl" | "openworkToken" | "isControlTarget" | "onMarkdownDelivery"
>;

export type SessionPagePaneRuntime = {
  status: "ready";
  workspaceId: string;
  workspaceTitle: string;
  workspaceRoot: string;
  workspaceType?: WorkspaceInfo["workspaceType"];
  sandboxBackend?: string | null;
  runtimeWorkspaceId: string;
  opencodeBaseUrl: string;
  openworkToken: string;
  client: OpenworkServerClient | null;
  environmentClient?: OpenworkServerClient | null;
  surface: SessionPageSurfaceProps;
} | {
  status: "unavailable";
  workspaceId: string;
  workspaceTitle: string;
  message: string;
};

export type SessionPageProps = {
  sandboxTrialNotice?: ReactNode;
  ref?: Ref<HTMLDivElement>;
  currentSessionArchive?: SessionArchiveToggle;
  currentSessionMenuActions?: readonly MenuAction[];
  parentSideChatIndex?: ParentSideChatIndex;
  sideChatStatusById?: Record<string, string>;
  sideChatCreateDisabledReason?: string;
  onPromoteSideChat?: (workspaceId: string, sessionId: string, options?: { showUndo?: boolean }) => void;
  onReturnSideChatToParent?: (workspaceId: string, sessionId: string) => void;
  sessionReferenceInventories?: readonly SessionReferenceInventory[];
  createWorkspaceSessionMetadataCallbacks?: (runtime: SessionMetadataRuntime) => SessionMetadataCallbacks;
  isSessionReferenceCurrent?: (reference: SessionReferenceIdentity) => boolean;
  sessionNumberShortcuts: SessionNumberShortcutsState;
  selectedSessionId: string | null;
  selectedWorkspaceId: string;
  selectedWorkspaceDisplay: {
    id?: string;
    name?: string;
    displayName?: string;
    workspaceType?: WorkspaceInfo["workspaceType"];
    sandboxBackend?: string | null;
  };
  selectedWorkspaceRoot: string;
  selectedWorkspaceError?: string | null;
  runtimeWorkspaceId: string | null;
  opencodeBaseUrl?: string | null;
  workspaces: WorkspaceInfo[];
  clientConnected: boolean;
  openworkServerStatus: OpenworkServerStatus;
  openworkServerClient: OpenworkServerClient | null;
  serverlessWorkspace?: boolean;
  fileService?: ArtifactFileService | null;
  environmentClient?: OpenworkServerClient | null;
  openworkServerToken?: string | null;
  developerMode: boolean;
  headerStatus: string;
  busyHint: string | null;
  startupPhase: BootPhase;
  providerConnectedIds: string[];
  hasUsableModel?: boolean;
  providers?: ProviderListItem[];
  mcpConnectedCount: number;
  onSendFeedback: () => void;
  onOpenSettings: () => void;
  onOpenExtensions: () => void;
  onLibraryStart?: (kind: "connection" | "skill") => void;
  connectedAppSuggestions?: SessionEmptyHeroProps["connectedAppSuggestions"];
  sidebar: SessionPageSidebarProps;
  runtimeSessionStatusById: Record<string, string>;
  surface?: SessionPageSurfaceProps | null;
  resolvePaneRuntime?: (session: OpenSessionTab) => SessionPagePaneRuntime;
  history?: SessionPageHistoryControls | null;
  todos: TodoItem[];
  sessionLoadingById: (sessionId: string | null) => boolean;
  providerAuthModal?: ProviderAuthModalProps | null;
  activePermission?: PendingPermission | null;
  activePermissionSourceTitle?: string | null;
  permissionReplyBusy?: boolean;
  respondPermission?: (requestID: string, reply: "once" | "always" | "reject", remember?: "always") => void;
  safeStringify?: (value: unknown) => string;
  activeQuestion?: PendingQuestion | null;
  questionReplyBusy?: boolean;
  respondQuestion?: (requestID: string, answers: string[][] | null) => void;
  statusBar?: Partial<StatusBarOverrides>;
  notFoundMessage?: string | null;
  mainContentTakeover?: React.ReactNode;
  mainContentTitle?: string;
  mainContentHeaderActionsRef?: React.Ref<HTMLDivElement>;
  extensionsActive?: boolean;
  onOpenProviderAuth?: () => void;
  onChatFirstTask?: (prompt: string, attachments?: ComposerAttachment[], handoff?: NewTaskComposerHandoff) => Promise<void>;
  chatFirstBusy?: boolean;
  startupComposerRef?: Ref<HTMLDivElement>;
  newTaskComposer?: NewTaskComposerContext | null;
  onOpenCloudChat?: NonNullable<NewTaskComposerContext["onOpenCloudChat"]>;
  onRenameSession?: (sessionId: string, title: string, workspaceId: string) => Promise<void> | void;
  onDeleteSession?: (sessionId: string, workspaceId: string) => Promise<void> | void;
  onArchiveSession?: (sessionId: string, archived: boolean, workspaceId: string) => Promise<void> | void;
  onArchiveSessions?: (sessions: { workspaceId: string; sessionId: string }[], archived: boolean) => Promise<void> | void;
  archiveDisabledReason?: string;
  onAccessibleTargetsChange?: (targets: OpenTarget[]) => void;
  settingsSlot?: React.ReactNode;
  primarySlot?: React.ReactNode;
  retainedArtifactSlot?: { scope: string; active: boolean; content: React.ReactNode };
  primarySlotIsConversation?: boolean;
  primarySurface?: "flat";
  primaryTitle?: string;
  primaryHeader?: React.ReactNode;
  onOpenRemoteTask?: (threadKey: string) => void;
  onStartSideChatWithQuote?: (text: string) => void;
  terminalOpen?: boolean;
  onTerminalOpenChange?: (open: boolean) => void;
  onSessionTabsChange?: (tabs: OpenSessionTab[]) => void;
};

function sessionTitleForId(groups: WorkspaceSessionGroup[], id: string | null | undefined, workspaceId?: string) {
  if (!id) return "";
  const matchingGroups = workspaceId ? groups.filter((group) => group.workspace.id === workspaceId) : groups;
  const sessionsById = new Map(matchingGroups.flatMap((group) => group.sessions.map((session) => [session.id, session] as const)));
  const match = sessionsById.get(id);
  return match ? getDisplaySessionTitle(match.title) : "";
}

function workspaceTitleForId(groups: WorkspaceSessionGroup[], workspaceId: string) {
  const workspace = groups.find((group) => group.workspace.id === workspaceId)?.workspace;
  return workspace?.displayName?.trim()
    || workspace?.name?.trim()
    || workspace?.path?.trim()
    || workspaceId;
}

function SplitSessionSurface({ metadataCallbacks, ...props }: SessionSurfaceProps & { metadataCallbacks?: SessionMetadataCallbacks }) {
  const client = useMemo(() => isOpencodeV2BaseUrl(props.opencodeBaseUrl)
    ? createClientV2(props.opencodeBaseUrl, props.workspaceRoot, { token: props.openworkToken })
    : createClient(props.opencodeBaseUrl, props.workspaceRoot, { token: props.openworkToken, mode: "openwork" }),
  [props.opencodeBaseUrl, props.openworkToken, props.workspaceRoot]);
  const interactions = useSessionInteractions({
    client, workspaceId: props.workspaceId, sessionId: props.sessionId, workspaceRoot: props.workspaceRoot ?? "",
  });
  return <>
    <ReactSessionRuntime {...metadataCallbacks} workspaceId={props.workspaceId} sessionId={props.sessionId}
      opencodeBaseUrl={props.opencodeBaseUrl} openworkToken={props.openworkToken} />
    <SessionSurface {...props} {...interactions} />
  </>;
}

function UnavailableWorkbenchPane(props: {
  layoutActive: boolean;
  workspaceTitle: string;
  message: string;
  onRetry: () => void;
  onClose: () => void;
}) {
  return (
    <div
      className="flex min-h-0 flex-1 items-center justify-center p-6"
      data-workbench-pane-unavailable
      role="status"
    >
      <div className="flex max-w-sm flex-col gap-3 text-center">
        <PublicPart path="session.pane.unavailable" active={props.layoutActive} value={{}}>
          <div>
            <h2 className="text-sm font-medium text-foreground">{props.workspaceTitle} is unavailable</h2>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">{props.message}</p>
          </div>
        </PublicPart>
        <div className="flex justify-center gap-2">
          <PublicPart path="session.pane.unavailable.retry" active={props.layoutActive} value={{ label: "Retry connection" }}>
            {({ label }) => <Button variant="outline" size="sm" onClick={props.onRetry}>{label}</Button>}
          </PublicPart>
          <PublicPart path="session.pane.unavailable.close" active={props.layoutActive} value={{ label: "Close pane" }}>
            {({ label }) => <Button variant="ghost" size="sm" onClick={props.onClose}>{label}</Button>}
          </PublicPart>
        </div>
      </div>
    </div>
  );
}

function isTrackableAccessibleTarget(target: OpenTarget) {
  return isOpenableFileTarget(target) || isLocalhostBrowserTarget(target);
}

function hiddenAccessibleTargetsStorageKey(workspaceId: string | null | undefined, sessionId: string | null | undefined) {
  if (!workspaceId || !sessionId) return null;
  return `openwork.session.hiddenAccessibleTargets.v1:${workspaceId}:${sessionId}`;
}

function readHiddenAccessibleTargetIds(workspaceId: string | null | undefined, sessionId: string | null | undefined): Set<string> {
  const key = hiddenAccessibleTargetsStorageKey(workspaceId, sessionId);
  if (!key || typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === "string" && id.trim().length > 0));
  } catch {
    return new Set();
  }
}

function writeHiddenAccessibleTargetIds(workspaceId: string | null | undefined, sessionId: string | null | undefined, ids: Set<string>) {
  const key = hiddenAccessibleTargetsStorageKey(workspaceId, sessionId);
  if (!key || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(Array.from(ids)));
  } catch {
  }
}

function controlObjectArg(args: unknown) {
  return args && typeof args === "object" && !Array.isArray(args) ? args : null;
}

function controlStringArg(args: unknown, key: string) {
  const object = controlObjectArg(args);
  const value = object ? Reflect.get(object, key) : null;
  return typeof value === "string" ? value.trim() : "";
}

export function SessionPage(pageProps: SessionPageProps) {
  const sidebar = useLatestHandlers(pageProps.sidebar);
  const props = { ...pageProps, sidebar };
  const extensions = useSessionExtensions();
  const hiddenSidebarSessionIds = extensions.hiddenSidebarSessionIds;
  const desktopRuns = props.sidebar.desktopRuns;
  const scheduled = props.sidebar.projects?.recent?.scheduled;
  const classicHiddenRuns = scheduled === undefined ? desktopRuns : undefined;
  const sidebarSessionGroups = useMemo(() => hiddenSidebarSessionIds.size === 0 && !classicHiddenRuns?.size
    ? props.sidebar.workspaceSessionGroups
    : props.sidebar.workspaceSessionGroups.map((group) => {
      const runs = classicHiddenRuns?.get(group.workspace.id);
      return { ...group, sessions: group.sessions.filter((session) => !hiddenSidebarSessionIds.has(session.id) && !runs?.has(session.id)) };
    }),
  [classicHiddenRuns, hiddenSidebarSessionIds, props.sidebar.workspaceSessionGroups]);
  const archivedInWorkspace = (workspaceId: string, sessionId: string | null) => {
    const session = props.sidebar.workspaceSessionGroups.find(group => group.workspace.id === workspaceId)
      ?.sessions.find(session => session.id === sessionId);
    return session ? Boolean(session.time?.archived) : undefined;
  };
  const { config: shellConfig } = useShellConfig();
  const denAuth = useDenAuth();
  const isMobile = useIsMobile();
  const bootOverlayVisible = useBootOverlayVisible();
  const sidebarOpen = useUiStateStore((state) => state.sidebarOpen);
  const setSidebarOpen = useUiStateStore((state) => state.setSidebarOpen);
  const projects = props.sidebar.projects;
  const projectState = useSessionManagementStore(state => projects?.active ? state.groupsByWorkspace[props.selectedWorkspaceId] : undefined);
  const parents = props.parentSideChatIndex?.byWorkspace.get(props.selectedWorkspaceId)?.parentById;
  const groupId = props.selectedSessionId ? projectGroup(projectState, parents, props.selectedSessionId) : props.newTaskComposer?.destination?.groupId;
  const isChatHome = props.selectedWorkspaceId === projects?.homeId;
  const folderName =
    props.selectedWorkspaceDisplay.displayName?.trim() ||
    props.selectedWorkspaceDisplay.name?.trim() ||
    t("session.workspace_fallback");
  const workspaceName = projects?.active ? projectLabel(props.selectedWorkspaceId, projects.homeId, folderName, projectState, groupId)
    || t(groupId ? "projects.unavailable" : "projects.none") : folderName;
  const projectWorkspace = projects?.active ? sidebarSessionGroups.find(item => item.workspace.id === props.selectedWorkspaceId) : undefined;
  const inProject = projectWorkspace && projectForChat(projectWorkspace.workspace, projects?.homeId, groupId);
  const projectPage = useMemo(() => {
    if (!inProject || !projectWorkspace || props.selectedSessionId) return;
    return {
      name: workspaceName,
      folder: isChatHome ? undefined : projectWorkspace.workspace.path,
      chats: projectHistory(projectWorkspace.sessions, parents, projectState, groupId),
      archived: projectArchive(projectWorkspace.sessions, projectState, groupId),
      open: (id: string) => props.sidebar.onOpenSession(props.selectedWorkspaceId, id),
      openSettings: props.sidebar.onOpenProjectSettings && (() => props.sidebar.onOpenProjectSettings?.(props.selectedWorkspaceId, groupId)),
    };
  }, [inProject, props.selectedSessionId, props.selectedWorkspaceId, props.sidebar.onOpenSession, props.sidebar.onOpenProjectSettings, projectWorkspace, isChatHome, groupId, projectState, parents, workspaceName]);
  const workbenchInput = useMemo(() => {
    const workspaceGroup = props.sidebar.workspaceSessionGroups.find(
      (group) => group.workspace.id === props.selectedWorkspaceId,
    );
    return {
      workspaceId: props.selectedWorkspaceId,
      workspaceTitle: workspaceName,
      primarySessionId: props.selectedSessionId,
      sessionsKnown: workspaceGroup?.status === "ready",
      archivedSessionIds: (workspaceGroup?.sessions ?? []).filter((session) => session.time?.archived).map((session) => session.id),
      sessions: (workspaceGroup?.sessions ?? []).map((session) => ({
        workspaceId: props.selectedWorkspaceId,
        sessionId: session.id,
        title: getDisplaySessionTitle(session.title),
        workspaceTitle: workspaceName,
      })),
    };
  }, [props.selectedWorkspaceId, props.selectedSessionId, props.sidebar.workspaceSessionGroups, workspaceName]);
  const {
    primary: workbenchPrimary,
    tabs: sessionTabs,
    secondary: splitSession,
    focusedPane: focusedWorkbenchPane,
    sideChats: workbenchSideChats,
  } = useRouteWorkbench(workbenchInput);
  const sidePanes = workbenchSideChatsOf({ sideChats: workbenchSideChats }, workbenchPrimary);
  const splitPanelOpen = useUiStateStore((state) => (
    splitSession ? state.sidePanelState[getSidePanelSessionKey(splitSession.sessionId)] != null : false
  ));
  const primarySidePanelSessionKey = getSidePanelSessionKey(props.selectedSessionId);
  const panelSessionId = panelSessionForWorkbench({
    primarySessionId: props.selectedSessionId ?? null,
    primaryWorkspaceId: props.selectedWorkspaceId,
    split: splitSession,
    splitPanelOpen,
    focusedPane: focusedWorkbenchPane,
  });
  const sidePanelSessionKey = getSidePanelSessionKey(panelSessionId);
  const sessionSidePanel = useUiStateStore((state) => (
    state.sidePanelState[sidePanelSessionKey] ?? null
  ));
  const setSidePanelState = useUiStateStore((state) => state.setSidePanelState);
  const openTab = usePanelTabStore((state) => state.openTab);
  const closeTab = usePanelTabStore((state) => state.closeTab);
  const selectTab = usePanelTabStore((state) => state.selectTab);
  const transcriptTargets = usePanelTabStore((state) => (
    panelSessionId ? state.transcriptArtifactTargets[panelSessionId] ?? EMPTY_TRANSCRIPT_TARGETS : EMPTY_TRANSCRIPT_TARGETS
  ));
  const sessionPanelState = useSessionPanelState(sidePanelSessionKey);
  const activePanelTab = useActivePanelTab(sidePanelSessionKey);
  const [hiddenTargetRevision, setHiddenTargetRevision] = useState(0);
  const hiddenAccessibleTargetIds = useMemo(
    () => readHiddenAccessibleTargetIds(props.selectedWorkspaceId, panelSessionId),
    [panelSessionId, props.selectedWorkspaceId, hiddenTargetRevision],
  );
  const accessibleTargets = useMemo(
    () => transcriptTargets.filter((target) => isTrackableAccessibleTarget(target) && !hiddenAccessibleTargetIds.has(target.id)),
    [hiddenAccessibleTargetIds, transcriptTargets],
  );
  const artifactFileTargets = useMemo(() => accessibleTargets.filter(isCollectibleArtifactTarget), [accessibleTargets]);
  const artifactTargetCount = artifactFileTargets.length;
  const hasArtifactTargets = artifactTargetCount > 0;
  const activeSidePanel = sessionSidePanel;
  const extensionSidePane = !isMobile && props.selectedSessionId && extensions.sidePane?.sessionIds.has(props.selectedSessionId)
    ? { ...extensions.sidePane, sessionId: props.selectedSessionId }
    : null;
  const sidePanelOpen = activeSidePanel !== null || extensionSidePane !== null;
  const panelRailActive = activeSidePanel === "panel";
  const browserRailActive = panelRailActive && activePanelTab?.type === "browser";
  const [emptyFilesPanelKey, setEmptyFilesPanelKey] = useState<string | null>(null);
  const emptyPanelView: EmptyPanelView = emptyFilesPanelKey === sidePanelSessionKey ? "files" : "chooser";
  const filesRailActive = isFilesRailActive({
    panelOpen: panelRailActive,
    activeTabType: activePanelTab?.type ?? null,
    emptyView: emptyPanelView,
  });
  const showCloudSignIn = shellConfig.cloudSignin && !denAuth.isSignedIn && denAuth.status !== "checking";
  const cloudSignIn = useCloudSignIn();
  const openCloudSignIn = useCallback(() => {
    cloudSignIn({ workspaceId: props.selectedWorkspaceId, sessionId: props.selectedSessionId });
  }, [cloudSignIn, props.selectedSessionId, props.selectedWorkspaceId]);

  useReactRenderWatchdog("SessionPage", {
    selectedSessionId: props.selectedSessionId,
    selectedWorkspaceId: props.selectedWorkspaceId,
    clientConnected: props.clientConnected,
    startupPhase: props.startupPhase,
    hasSurface: Boolean(props.surface),
    workspaceCount: props.workspaces.length,
  });

  const [renameOpen, setRenameOpen] = useState(false);
  const [renameTitle, setRenameTitle] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [sessionActionTarget, setSessionActionTarget] = useState<SessionActionTarget | null>(null);
  const pendingConversations = usePendingConversationStore((state) => state.conversations);
  const ownedSideChatKeys = props.parentSideChatIndex?.keys;
  const parentSideChatsEnabled = props.parentSideChatIndex !== undefined;
  const groupsByWorkspace = useSessionManagementStore(state => parentSideChatsEnabled ? state.groupsByWorkspace : undefined);
  const pinnedSessionIds = useSessionManagementStore(state => parentSideChatsEnabled ? state.pinnedIds : undefined);
  const [narrowPane, setNarrowPane] = useState<NarrowSessionPane>("chat");
  const narrowPaneNavigationRef = useRef<HTMLElement>(null);
  const artifactSurfaceVisible = Boolean(props.retainedArtifactSlot?.active)
    && !(isMobile && narrowPane === "panel" && sidePanelOpen);
  const activeWorkbenchPane = isMobile
    ? narrowPane === "split" ? "secondary" : "primary"
    : focusedWorkbenchPane;
  const openWorkbenchTab = useWorkbenchStore((state) => state.openTab);
  const setWorkbenchSplit = useWorkbenchStore((state) => state.setSplit);
  const focusWorkbenchPane = useWorkbenchStore((state) => state.focusPane);
  const focusSideChat = useWorkbenchStore((state) => state.focusSideChat);
  const removeSideChat = useWorkbenchStore((state) => state.removeSideChat);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [createGroupLabel, setCreateGroupLabel] = useState("");
  const [createGroupWorkspaceId, setCreateGroupWorkspaceId] = useState<string | null>(null);
  const groupKind = projects?.active ? createGroupWorkspaceId === projects.homeId ? "project" : "folder" : "group";
  const browserPanelRef = usePanelRef();

  const selectNarrowPane = useCallback((pane: NarrowSessionPane) => {
    setNarrowPane(pane);
    if (pane === "chat") focusWorkbenchPane("primary");
    if (pane === "split") focusWorkbenchPane("secondary");
  }, [focusWorkbenchPane]);

  useEffect(() => {
    if (!isMobile) return;
    const availablePane = availableNarrowPane(narrowPane, Boolean(splitSession), sidePanelOpen);
    if (availablePane !== narrowPane) selectNarrowPane(availablePane);
  }, [isMobile, narrowPane, selectNarrowPane, sidePanelOpen, splitSession]);

  useEffect(() => {
    if (!isMobile) return;
    if (focusedWorkbenchPane === "secondary" && splitSession) {
      setNarrowPane("split");
      return;
    }
    setNarrowPane("chat");
  }, [focusedWorkbenchPane, isMobile, splitSession]);

  const splitPaneKey = splitSession ? `${splitSession.workspaceId}:${splitSession.sessionId}` : null;
  const shownSplitPaneRef = useRef({ key: splitPaneKey, pane: focusedWorkbenchPane });
  useEffect(() => {
    const previous = shownSplitPaneRef.current;
    shownSplitPaneRef.current = { key: splitPaneKey, pane: focusedWorkbenchPane };
    if (isMobile || window.matchMedia("(pointer: coarse)").matches || splitPaneKey === previous.key) return;
    if (focusedWorkbenchPane === "secondary" || previous.pane === "secondary") {
      return focusPaneComposerSoon(focusedWorkbenchPane);
    }
  }, [focusedWorkbenchPane, isMobile, splitPaneKey]);

  useEffect(() => {
    if (isMobile && sidePanelOpen) setNarrowPane("panel");
  }, [isMobile, sidePanelOpen]);

  const lastFocusedNarrowPaneRef = useRef<NarrowSessionPane | null>(null);
  useEffect(() => {
    if (!isMobile) {
      lastFocusedNarrowPaneRef.current = null;
      return;
    }
    if (lastFocusedNarrowPaneRef.current === null) {
      lastFocusedNarrowPaneRef.current = narrowPane;
      return;
    }
    if (lastFocusedNarrowPaneRef.current === narrowPane) return;
    lastFocusedNarrowPaneRef.current = narrowPane;
    const frame = window.requestAnimationFrame(() => {
      narrowPaneNavigationRef.current
        ?.querySelector<HTMLElement>("[role='tab'][aria-selected='true']")
        ?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isMobile, narrowPane]);

  const setCurrentSidePanel = useCallback((panel: SidePanelItem | null) => {
    setSidePanelState(sidePanelSessionKey, panel);
    if (panel === null && primarySidePanelSessionKey !== sidePanelSessionKey) setSidePanelState(primarySidePanelSessionKey, null);
  }, [primarySidePanelSessionKey, setSidePanelState, sidePanelSessionKey]);

  useEffect(() => {
    if (!isElectronRuntime()) return;
    void (window as Window).__OPENWORK_ELECTRON__?.browser?.setVisibleSession?.(panelSessionId ?? null);
  }, [panelSessionId]);

  const browserPresentation = useBrowserPresentationController({
    enabled: isElectronRuntime(),
    sessionKey: sidePanelSessionKey,
    visibleSessionId: panelSessionId ?? null,
    sidePanel: activeSidePanel,
    setSidePanel: setCurrentSidePanel,
  });
  const { isPoppedOut: browserIsPoppedOut, placeOpenedBrowser, handlePanelClosed: handleBrowserPanelClosed } = browserPresentation;
  const sessionRunsLocally = fileOriginForRuntime({ desktop: isElectronRuntime(), serverUrl: props.openworkServerClient?.baseUrl, sandboxBackend: props.selectedWorkspaceDisplay.sandboxBackend }) === "local";
  const nativeShell = isElectronRuntime();
  const compactChrome = !isMobile && !props.mainContentHeaderActionsRef && (nativeShell || props.serverlessWorkspace === true);
  const nativeSignIn = compactChrome && nativeShell;
  const flatPanes = compactChrome && !props.developerMode && props.primarySurface !== "flat";
  const showRail = props.developerMode || (!compactChrome && (nativeShell || hasArtifactTargets));
  const [primaryChatElement, setPrimaryChatElement] = useState<HTMLElement | null>(null);
  const computerUse = isElectronRuntime();
  useComputerEndTurn(props.runtimeSessionStatusById, computerUse);
  useBrowserAgentTurns(props.runtimeSessionStatusById);

  const {
    leftSidebarResizing,
    leftSidebarWidth,
    rightSidebarExpandedWidth: browserPanelWidth,
    setRightSidebarExpandedWidth: setBrowserPanelWidth,
    startLeftSidebarResize,
  } = useWorkspaceShellLayout({
    expandedRightWidth: 520,
    minRightWidth: 320,
  });
  const [browserPanelDefaultWidth, setBrowserPanelDefaultWidth] = useState(browserPanelWidth);
  const panelGroupRef = useRef<HTMLDivElement | null>(null);
  const widenBrowserPanelForPerson = useEffectEvent((ownerSessionId: string | null | undefined) => {
    if (isMobile || (ownerSessionId != null && getSidePanelSessionKey(ownerSessionId) !== sidePanelSessionKey)) return;
    const width = personBrowserPanelWidth(browserPanelWidth, panelGroupRef.current?.clientWidth ?? window.innerWidth);
    if (width === browserPanelWidth) return;
    setBrowserPanelDefaultWidth(width);
    browserPanelRef.current?.resize(`${width}px`);
  });

  const openOwnerSidePanel = useCallback((ownerSessionId: string | null | undefined) => {
    const ownerKey = getSidePanelSessionKey(ownerSessionId ?? null);
    if (ownerSessionId == null || ownerKey === sidePanelSessionKey) {
      setCurrentSidePanel("panel");
      return;
    }
    setSidePanelState(ownerKey, "panel");
  }, [setCurrentSidePanel, setSidePanelState, sidePanelSessionKey]);

  useEffect(() => {
    if (!isElectronRuntime()) return;
    const browser = (window as Window).__OPENWORK_ELECTRON__?.browser;
    if (!browser) return;
    const unsubOpen = browser.onPanelOpened?.((payload) => {
      if (browserIsPoppedOut(payload?.ownerSessionId)) return;
      const ownerSessionId = payload?.ownerSessionId ?? panelSessionId;
      if (ownerSessionId && payload?.tab) {
        openTab(ownerSessionId, payload.tab);
      }
      if (payload?.forPerson) widenBrowserPanelForPerson(payload.ownerSessionId);
      if (placeOpenedBrowser(payload?.ownerSessionId)) return;
      openOwnerSidePanel(payload?.ownerSessionId);
    });
    const unsubClose = browser.onPanelClosed?.((payload) => {
      const ownerSessionId = payload?.ownerSessionId ?? null;
      handleBrowserPanelClosed(ownerSessionId);
      const ownerKey = getSidePanelSessionKey(ownerSessionId);
      if (ownerSessionId === null || ownerKey === sidePanelSessionKey) {
        setCurrentSidePanel(null);
        return;
      }
      setSidePanelState(ownerKey, null);
    });
    return () => { unsubOpen?.(); unsubClose?.(); };
  }, [browserIsPoppedOut, handleBrowserPanelClosed, openOwnerSidePanel, openTab, placeOpenedBrowser, panelSessionId, setCurrentSidePanel, setSidePanelState, sidePanelSessionKey]);
  const sidebarProviderStyle: CSSProperties & Record<"--sidebar-width", string> = {
    "--sidebar-width": `${leftSidebarWidth}px`,
  };
  useEffect(() => {
    if (sidePanelOpen) return;
    setBrowserPanelDefaultWidth(browserPanelWidth);
  }, [sidePanelOpen, browserPanelWidth]);
  useEffect(() => {
    props.onAccessibleTargetsChange?.(accessibleTargets);
  }, [accessibleTargets, props.onAccessibleTargetsChange]);
  const commitBrowserPanelWidth = useCallback(() => {
    const size = browserPanelRef.current?.getSize();
    if (size?.inPixels) setBrowserPanelWidth(Math.round(size.inPixels));
  }, [browserPanelRef, setBrowserPanelWidth]);
  const browserUrlForTarget = useCallback((target: OpenTarget) => {
    if (/^wss?:\/\//i.test(target.value)) return target.value.replace(/^ws:/i, "http:").replace(/^wss:/i, "https:");
    return target.value;
  }, []);
  const createBrowserTab = useCreateTab();
  const panelSessionForItemFrom = useCallback((sourceSessionId: string | null) => panelSessionForChatItem({
    sourceSessionId,
    panelSessionId: panelSessionId ?? null,
    primarySessionId: props.selectedSessionId ?? null,
    primaryWorkspaceId: props.selectedWorkspaceId,
    split: splitSession,
  }), [panelSessionId, props.selectedSessionId, props.selectedWorkspaceId, splitSession]);
  const panelSessionForChat = useCallback(
    (chatSessionId: string) => panelSessionForItemFrom(chatSessionId) ?? chatSessionId,
    [panelSessionForItemFrom],
  );
  const fileService = props.serverlessWorkspace ? props.fileService ?? null : null;
  const officeVisualReview = useOfficeVisualReview();
  const presentFilePreview = useCallback((fileTarget: OpenTarget, sessionId: string | null) => {
    const tabSessionId = panelSessionForItemFrom(sessionId);
    if (!tabSessionId) return;
    openTab(tabSessionId, {
      id: fileTarget.id,
      type: "artifact",
      label: fileTarget.name,
      preview: fileTarget.preview,
      target: fileTarget,
    });
    openOwnerSidePanel(tabSessionId);
  }, [openOwnerSidePanel, openTab, panelSessionForItemFrom]);
  const presentMarkdownDelivery = useCallback((target: OpenTarget) => {
    if (!officeVisualReview || sidePanelOpen || splitSession || activeWorkbenchPane !== "primary" || !props.selectedSessionId
      || useUiStateStore.getState().sidePanelState[primarySidePanelSessionKey] != null) return;
    const available = panelGroupRef.current?.clientWidth ?? window.innerWidth;
    const readingWidth = Math.min(680, Math.round(available * 0.48));
    setBrowserPanelDefaultWidth(width => Math.max(width, readingWidth));
    presentFilePreview(target, props.selectedSessionId);
  }, [activeWorkbenchPane, officeVisualReview, presentFilePreview, primarySidePanelSessionKey, props.selectedSessionId, sidePanelOpen, splitSession]);
  const openTargetForRuntime = useCallback((runtime: {
    client: OpenworkServerClient | null;
    runtimeWorkspaceId: string | null;
    workspaceRoot: string;
    workspaceType?: WorkspaceInfo["workspaceType"];
    sandboxBackend?: string | null;
  }, target: OpenTarget, options?: OpenTargetOptions, sourceSessionId?: string) => {
    const appPath = options?.appPath;
    const namedApp = appPath !== undefined;
    if (target.kind === "url" || target.preview === "browser") {
      if (namedApp) {
        toast.error(t("file_actions.named_app_failed", { file: target.name, app: options?.appName ?? appPath }));
        return;
      }
      const url = browserUrlForTarget(target);
      if (isElectronRuntime()) {
        if (options?.external) {
          void openDesktopUrl(url).catch((error: unknown) => {
            toast.error(error instanceof Error ? error.message : "Could not open this link.");
          });
          return;
        }
        const ownerSessionId = sourceSessionId ?? panelSessionId ?? null;
        const openLink = window.__OPENWORK_ELECTRON__?.browser?.openLink;
        if (openLink) {
          openLink(url, ownerSessionId);
          return;
        }
        openOwnerSidePanel(ownerSessionId);
        void createBrowserTab(url, ownerSessionId);
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
      return;
    }

    const sessionId = sourceSessionId ?? panelSessionId ?? undefined;
    if (fileService && !namedApp && target.kind === "file") {
      const preview = target.preview === "external" ? "code" : target.preview;
      presentFilePreview({ ...target, preview, computerRevision: target.computerRevision ?? fileService.revision ?? undefined }, sessionId ?? null);
      return;
    }
    void openSessionFile({ ...runtime, desktop: isElectronRuntime(), officeVisualReview }, target, options, sessionId,
      (fileTarget) => presentFilePreview(fileTarget, sessionId ?? null));
  }, [browserUrlForTarget, createBrowserTab, fileService, openOwnerSidePanel, panelSessionId, officeVisualReview, presentFilePreview]);
  const openTarget = useCallback((target: OpenTarget, options?: OpenTargetOptions, sourceSessionId?: string) => {
    openTargetForRuntime({
      client: props.openworkServerClient,
      runtimeWorkspaceId: props.runtimeWorkspaceId,
      workspaceRoot: props.selectedWorkspaceRoot,
      workspaceType: props.selectedWorkspaceDisplay.workspaceType,
      sandboxBackend: props.selectedWorkspaceDisplay.sandboxBackend,
    }, target, options, sourceSessionId);
  }, [
    openTargetForRuntime,
    props.openworkServerClient,
    props.runtimeWorkspaceId,
    props.selectedWorkspaceDisplay.workspaceType,
    props.selectedWorkspaceDisplay.sandboxBackend,
    props.selectedWorkspaceRoot,
  ]);
  const closeExtensionSidePane = extensionSidePane?.close;
  const extensionSidePaneSessionId = extensionSidePane?.sessionId;
  const closeRightPane = useCallback(() => {
    if (closeExtensionSidePane && extensionSidePaneSessionId) {
      closeExtensionSidePane(extensionSidePaneSessionId);
      return;
    }
    setCurrentSidePanel(null);
  }, [closeExtensionSidePane, extensionSidePaneSessionId, setCurrentSidePanel]);
  const openTargetFromPrimarySlot = useCallback((target: OpenTarget, options?: OpenTargetOptions) => {
    if (closeExtensionSidePane && extensionSidePaneSessionId) closeExtensionSidePane(extensionSidePaneSessionId);
    openTarget(target, options, props.selectedSessionId ?? undefined);
  }, [closeExtensionSidePane, extensionSidePaneSessionId, openTarget, props.selectedSessionId]);
  const openGeneralSidePanel = useCallback(() => {
    setCurrentSidePanel("panel");
  }, [setCurrentSidePanel]);
  const openBrowserRailPane = useOpenBrowserRailPane(sidePanelSessionKey, browserRailActive, setCurrentSidePanel);
  const openBrowserUrlControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "browser.open_url",
    label: "Open URL in built-in browser",
    description: "Open a built-in browser tab and return its tab_id and CDP handle. The tab is protected from suspension for its task lifetime until browser.release_tab declares all running and queued browser work complete.",
    sideEffect: "navigation",
    requiresArgs: true,
    args: [
      { name: "url", type: "string", required: true, description: "The website URL to open." },
      { name: "provider", type: "string", description: "Browser provider. Use builtin or auto." },
    ],
    previewArgs: { url: "https://example.com", provider: "builtin" },
    disabled: !isElectronRuntime(),
    execute: async (args, helpers) => {
      const url = controlStringArg(args, "url");
      if (!url) return { ok: false, error: "Missing URL." };
      const provider = controlStringArg(args, "provider") || "builtin";
      if (provider !== "auto" && provider !== "builtin") {
        return { ok: false, error: `Browser provider is not available yet: ${provider}` };
      }
      const ownerSessionId = helpers.origin?.sessionId ?? panelSessionId ?? null;
      if (!placeOpenedBrowser(ownerSessionId)) openOwnerSidePanel(ownerSessionId);
      return window.__OPENWORK_ELECTRON__?.browser?.openUrl?.(url, provider, { sessionId: ownerSessionId });
    },
  }), [openOwnerSidePanel, placeOpenedBrowser, panelSessionId]);
  useControlAction(openBrowserUrlControlAction);
  const restoreBrowserTabControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "browser.restore_tab",
    label: "Restore browser tab",
    description: "Acquire a fresh protected CDP handle for a tab owned by this conversation. A suspended tab reloads its saved URL, not its previous document, retaining tab_id with a new target_id. A live tab keeps its document. Always use the returned handle. Protection lasts until browser.release_tab.",
    sideEffect: "mutation",
    requiresArgs: true,
    args: [{ name: "tabId", type: "string", required: true, description: "The logical tab_id returned by browser.open_url or browser.restore_tab." }],
    disabled: !isElectronRuntime(),
    execute: async (args, helpers) => {
      const tabId = controlStringArg(args, "tabId");
      if (!tabId) return { ok: false, error: "Missing tabId." };
      const restoreTab = window.__OPENWORK_ELECTRON__?.browser?.restoreTab;
      if (!restoreTab) return { ok: false, error: "Built-in browser is not available." };
      const ownerSessionId = helpers.origin?.sessionId ?? panelSessionId ?? null;
      return restoreTab(tabId, ownerSessionId);
    },
  }), [panelSessionId]);
  useControlAction(restoreBrowserTabControlAction);
  const releaseBrowserTabControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "browser.release_tab",
    label: "Release browser tab",
    description: "Declare all running and queued browser work on this conversation's tab complete and remove its suspension protection. Release does not close, suspend, or invalidate the current target. The user may then manually suspend it. Before starting later browser work, call browser.restore_tab and use its returned protected handle.",
    sideEffect: "mutation",
    requiresArgs: true,
    args: [{ name: "tabId", type: "string", required: true, description: "The logical tab_id whose browser work is complete." }],
    disabled: !isElectronRuntime(),
    execute: async (args, helpers) => {
      const tabId = controlStringArg(args, "tabId");
      if (!tabId) return { ok: false, error: "Missing tabId." };
      const releaseTab = window.__OPENWORK_ELECTRON__?.browser?.releaseTab;
      if (!releaseTab) return { ok: false, error: "Built-in browser is not available." };
      const ownerSessionId = helpers.origin?.sessionId ?? panelSessionId ?? null;
      return releaseTab(tabId, ownerSessionId);
    },
  }), [panelSessionId]);
  useControlAction(releaseBrowserTabControlAction);
  const setBrowserProxyControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "browser.set_proxy",
    label: "Set built-in browser proxy",
    description: "Route all built-in browser traffic through an HTTP/SOCKS proxy (e.g. to browse from another location). Applies to every built-in browser tab until cleared. Pass an empty proxy to restore system network settings.",
    sideEffect: "mutation",
    args: [
      { name: "proxy", type: "string", description: "Proxy URL like http://user:pass@host:8080 or socks5://host:1080, env:NAME to use the OPENWORK_BROWSER_PROXY_NAME environment variable, or empty to clear." },
    ],
    previewArgs: { proxy: "env:DE" },
    disabled: !isElectronRuntime(),
    execute: async (args) => {
      const proxy = controlStringArg(args, "proxy") || "";
      const setProxy = window.__OPENWORK_ELECTRON__?.browser?.setProxy;
      if (!setProxy) return { ok: false, error: "Built-in browser is not available." };
      return setProxy(proxy);
    },
  }), []);
  useControlAction(setBrowserProxyControlAction);
  const openArtifactRailPane = useCallback(() => {
    if (!hasArtifactTargets) {
      const fileTabId = openFileTabId(sessionPanelState.tabs, sessionPanelState.activeTabId);
      selectTab(sidePanelSessionKey, fileTabId);
      if (!fileTabId) setEmptyFilesPanelKey(sidePanelSessionKey);
      setCurrentSidePanel("panel");
      return;
    }
    if (!panelSessionId) return;
    const activeTab = sessionPanelState.tabs.find((tab) => tab.id === sessionPanelState.activeTabId);
    const artifactTargetIds = new Set(artifactFileTargets.map((target) => target.id));
    const currentArtifactTab = activeTab?.type === "artifact" && artifactTargetIds.has(activeTab.id) ? activeTab : null;
    const artifactTab = sessionPanelState.tabs.find((tab) => (
      tab.type === "artifact" && artifactTargetIds.has(tab.id)
    ));
    const firstArtifact = artifactFileTargets[0];
    const tabToSelect = currentArtifactTab?.id ?? artifactTab?.id ?? firstArtifact?.id ?? null;

    for (const target of artifactFileTargets) {
      if (sessionPanelState.tabs.some((tab) => tab.id === target.id)) continue;
      openTab(panelSessionId, {
        id: target.id,
        type: "artifact",
        label: target.name,
        preview: target.preview,
      });
    }

    if (tabToSelect) {
      selectTab(panelSessionId, tabToSelect);
    }

    setCurrentSidePanel("panel");
  }, [artifactFileTargets, hasArtifactTargets, openTab, panelSessionId, selectTab, sessionPanelState, setCurrentSidePanel, sidePanelSessionKey]);
  const showEmptyPanelChooser = useCallback(() => setEmptyFilesPanelKey(null), []);
  const openArtifactTarget = useCallback((target: OpenTarget) => {
    if (!panelSessionId) return;
    openTab(panelSessionId, { id: target.id, type: "artifact", label: target.name, preview: target.preview, target });
    setCurrentSidePanel("panel");
  }, [openTab, panelSessionId, setCurrentSidePanel]);
  const removeAccessibleTarget = useCallback((target: OpenTarget) => {
    const nextHiddenIds = new Set(hiddenAccessibleTargetIds);
    nextHiddenIds.add(target.id);
    writeHiddenAccessibleTargetIds(props.selectedWorkspaceId, panelSessionId, nextHiddenIds);
    setHiddenTargetRevision((value) => value + 1);
    if (panelSessionId) {
      closeTab(panelSessionId, target.id);
    }
  }, [closeTab, hiddenAccessibleTargetIds, panelSessionId, props.selectedWorkspaceId]);
  useEffect(() => {
    const open = (event: Event) => {
      const requested = (event as CustomEvent<OpenTarget>).detail;
      const target = accessibleTargets.find((item) => item.id === requested?.id || item.value === requested?.value) ?? (
        requested?.kind && requested?.value ? requested : null
      );
      if (target) openTarget(target);
    };
    const hide = (event: Event) => {
      const requested = (event as CustomEvent<OpenTarget>).detail;
      const target = accessibleTargets.find((item) => item.id === requested?.id || item.value === requested?.value);
      if (target) removeAccessibleTarget(target);
    };
    window.addEventListener("openwork-open-accessible-target", open);
    window.addEventListener("openwork-hide-accessible-target", hide);
    return () => {
      window.removeEventListener("openwork-open-accessible-target", open);
      window.removeEventListener("openwork-hide-accessible-target", hide);
    };
  }, [accessibleTargets, openTarget, removeAccessibleTarget]);
  const runPanelAppAction = useEffectEvent((event: Event) => {
    const target = appActionFromEvent(event);
    if (target?.type !== "app") return;
    if (target.actionId === "panel.toggle") {
      setCurrentSidePanel(activeSidePanel ? null : "panel");
      return;
    }
    if (target.actionId !== "browser.open") return;
    if (browserPresentation.enabled && browserPresentation.mode === "floating") {
      browserPresentation.toggle();
      return;
    }
    void openBrowserRailPane();
  });
  useEffect(() => {
    const handler = () => setCurrentSidePanel(null);
    const action = (event: Event) => runPanelAppAction(event);
    window.addEventListener("openwork-close-right-pane", handler);
    window.addEventListener(APP_ACTION_EVENT, action);
    return () => {
      window.removeEventListener("openwork-close-right-pane", handler);
      window.removeEventListener(APP_ACTION_EVENT, action);
    };
  }, [setCurrentSidePanel]);
  const [showDelayedSessionLoadingState, setShowDelayedSessionLoadingState] = useState(false);

  const selectedSessionTitle = useMemo(
    () => sessionTitleForId(props.sidebar.workspaceSessionGroups, props.selectedSessionId, props.selectedWorkspaceId),
    [props.selectedSessionId, props.selectedWorkspaceId, props.sidebar.workspaceSessionGroups],
  );
  useEffect(() => {
    props.onSessionTabsChange?.(sessionTabs.filter((tab) => !tab.draftDestination));
  }, [sessionTabs, props.onSessionTabsChange]);
  const sessionActionTitle = sessionActionTarget?.title ?? "";
  const providerCount = props.hasUsableModel ? 1 : props.providerConnectedIds.length;
  const messageCountVisible = props.selectedSessionId ? 1 : 0;
  const hasMainContentTakeover = Boolean(props.mainContentTakeover);
  const sidebarOnlyChrome = isMobile && !isElectronRuntime() && shellConfig.sidebar && (!props.primarySlot || props.primarySlotIsConversation) && !hasMainContentTakeover && !props.mainContentHeaderActionsRef && !props.primaryTitle && !props.mainContentTitle;
  const showWorkspaceSetupEmptyState = props.workspaces.length === 0 && !props.selectedSessionId;
  const compactHeaderTitle = compactChrome && !props.primaryTitle && !props.mainContentTitle && !showWorkspaceSetupEmptyState;
  const showStartupSkeleton =
    !props.startupComposerRef &&
    !bootOverlayVisible &&
    !props.primarySlot &&
    !hasMainContentTakeover &&
    !props.selectedSessionId &&
    !props.onOpenCloudChat &&
    !props.clientConnected &&
    props.startupPhase !== "sessionIndexReady" &&
    props.startupPhase !== "firstSessionReady" &&
    props.startupPhase !== "ready";
  const selectedWorkspaceConnectionMessage = (() => {
    const state = props.sidebar.workspaceConnectionStateById[props.selectedWorkspaceId];
    if (state?.status === "error") return state.message?.trim() ?? "";
    return "";
  })();
  const selectedWorkspaceGroupError = (() => {
    const group = props.sidebar.workspaceSessionGroups.find(
      (item) => item.workspace.id === props.selectedWorkspaceId,
    );
    return group?.error?.trim() ?? "";
  })();
  const selectedWorkspaceErrorMessage =
    props.selectedWorkspaceError?.trim() ||
    selectedWorkspaceConnectionMessage ||
    selectedWorkspaceGroupError ||
    "";
  const showSelectedWorkspaceError = Boolean(selectedWorkspaceErrorMessage);
  const selectedWorkspaceErrorTitle = isOpencodeConfigErrorMessage(selectedWorkspaceErrorMessage)
    ? selectedWorkspaceErrorMessage
    : "OpenCode unavailable";

  const reactSessionBaseUrl = props.opencodeBaseUrl?.trim() ?? "";
  const reactSessionToken =
    props.openworkServerToken?.trim() ||
    props.openworkServerClient?.token?.trim() ||
    "";
  const hasWorkspaceRuntime = Boolean(props.openworkServerClient) || props.serverlessWorkspace === true;
  const canRenderReactSurface = Boolean(
    props.selectedSessionId &&
      props.runtimeWorkspaceId &&
      hasWorkspaceRuntime &&
      reactSessionBaseUrl &&
      reactSessionToken &&
      props.surface,
  );
  const canRenderSplitSurface = Boolean(canRenderReactSurface && splitSession);
  const layoutActive = !hasMainContentTakeover && !props.notFoundMessage && (canRenderReactSurface || !showSelectedWorkspaceError);
  const runPages = useCloudChatAccess(useRemoteHelperScope()).enabled;
  const fileActionController = useMemo(() => createFileActionController({
    officeVisualReview,
    runtimeKey: fileActionRuntimeKey(props.openworkServerClient, props.selectedWorkspaceRoot),
    desktop: isElectronRuntime(),
    os: fileActionDesktopOs(),
    client: props.openworkServerClient,
    workspaceId: props.runtimeWorkspaceId,
    workspaceRoot: props.selectedWorkspaceRoot,
    sandboxBackend: props.selectedWorkspaceDisplay.sandboxBackend,
    sessionId: panelSessionId ?? undefined,
    onPreview: (target, sourceSessionId) => openTarget(target, { intent: "preview" }, sourceSessionId),
  }), [officeVisualReview, props.openworkServerClient, props.runtimeWorkspaceId, props.selectedWorkspaceRoot, props.selectedWorkspaceDisplay.sandboxBackend, panelSessionId, openTarget]);
  const paneRuntimeFor = (pane: WorkbenchSessionTab): SessionPagePaneRuntime => {
    const paneWorkspaceTitle = pane.workspaceTitle ?? workspaceTitleForId(props.sidebar.workspaceSessionGroups, pane.workspaceId);
    if (pane.workspaceId !== props.selectedWorkspaceId) {
      return props.resolvePaneRuntime?.(pane) ?? {
        status: "unavailable",
        workspaceId: pane.workspaceId,
        workspaceTitle: paneWorkspaceTitle,
        message: "This workspace does not have a connected runtime.",
      };
    }
    if (
      props.runtimeWorkspaceId
      && hasWorkspaceRuntime
      && reactSessionBaseUrl
      && reactSessionToken
      && props.surface
    ) {
      return {
        status: "ready",
        workspaceId: pane.workspaceId,
        workspaceTitle: paneWorkspaceTitle,
        workspaceRoot: props.selectedWorkspaceRoot,
        workspaceType: props.selectedWorkspaceDisplay.workspaceType,
        sandboxBackend: props.selectedWorkspaceDisplay.sandboxBackend,
        runtimeWorkspaceId: props.runtimeWorkspaceId,
        opencodeBaseUrl: reactSessionBaseUrl,
        openworkToken: reactSessionToken,
        client: props.openworkServerClient,
        environmentClient: props.environmentClient,
        surface: props.surface,
      };
    }
    return {
      status: "unavailable",
      workspaceId: pane.workspaceId,
      workspaceTitle: paneWorkspaceTitle,
      message: selectedWorkspaceErrorMessage || "This workspace is disconnected.",
    };
  };
  const splitPaneRuntime = splitSession ? paneRuntimeFor(splitSession) : null;
  const visibleSidePanes = isMobile
    ? narrowPane === "split" && splitSession ? [splitSession] : []
    : sidePanes;
  const narrowPaneOptions = useMemo<NarrowPaneOption[]>(() => {
    const options: NarrowPaneOption[] = [{ id: "chat", label: "Chat" }];
    if (splitSession) options.push({ id: "split", label: t("session_management.split_view") });
    if (sidePanelOpen) {
      options.push({
        id: "panel",
        label: activeSidePanel === "extensions" ? "Extensions" : "Tools",
      });
    }
    return options;
  }, [activeSidePanel, sidePanelOpen, splitSession]);
  const showNarrowPaneSwitcher = shouldShowNarrowPaneSwitcher(
    isMobile,
    Boolean(splitSession),
    sidePanelOpen,
  );
  const crossWorkspaceSplit = Boolean(splitSession && splitSession.workspaceId !== props.selectedWorkspaceId);
  const showSessionLoadingState =
    !bootOverlayVisible &&
    !props.primarySlot &&
    Boolean(props.selectedSessionId) &&
    props.sessionLoadingById(props.selectedSessionId) &&
    !hasMainContentTakeover &&
    !showWorkspaceSetupEmptyState &&
    !canRenderReactSurface;
  const findButtonSessionId = props.selectedSessionId;
  const showSessionHeaderFind = Boolean(findButtonSessionId) && !hasMainContentTakeover;
  const currentSessionArchive = props.currentSessionArchive;
  const showArchiveButton = Boolean(
    findButtonSessionId && !props.primarySlot && !hasMainContentTakeover && currentSessionArchive,
  );
  const archiveLabel = currentSessionArchive?.archived
    ? t("session_management.unarchive_session")
    : t("session_management.archive_session");

  const openSessionTab = useCallback((workspaceId: string, sessionId: string) => {
    openWorkbenchTab({
      workspaceId,
      sessionId,
      title: sessionTitleForId(props.sidebar.workspaceSessionGroups, sessionId, workspaceId),
      workspaceTitle: workspaceTitleForId(props.sidebar.workspaceSessionGroups, workspaceId),
    });
    focusWorkbenchPane("primary");
    props.sidebar.onOpenSession(workspaceId, sessionId);
  }, [focusWorkbenchPane, openWorkbenchTab, props.sidebar]);

  const handleOpenSessionReference = useCallback((reference: SessionReference) => {
    const workbench = useWorkbenchStore.getState();
    openSessionReference(reference, workbench, {
      openTab: workbench.openTab,
      focusPane: workbench.focusPane,
      focusSideChat: workbench.focusSideChat,
      navigateSplit: parentSideChatsEnabled ? workbench.setSplit : workbench.navigateSplit,
      onOpenSession: props.sidebar.onOpenSession,
    });
  }, [parentSideChatsEnabled, props.sidebar.onOpenSession]);

  const closeSplitPane = (pane: WorkbenchSessionTab) => closeSideChatPane(pane, {
    parentSideChats: parentSideChatsEnabled,
    owned: ownedSideChatKeys?.has(workbenchSessionKey(pane)),
    draftScope: props.newTaskComposer?.draftScope,
  });

  const maximizeMain = () => {
    markFeatureUsed("parentSideChats");
    const workbench = useWorkbenchStore.getState();
    let keptDraft = false;
    for (const pane of workbenchSideChatsOf(workbench, workbench.primary)) {
      if (hasSideChatDraftContent(pane, props.newTaskComposer?.draftScope)) keptDraft = true;
      else closeSplitPane(pane);
    }
    if (keptDraft) toast.info(t("session_management.side_chat_draft_kept"));
    if (props.selectedSessionId) useSessionFindStore.getState().setLastFocused(props.selectedSessionId);
    focusWorkbenchPane("primary");
    if (!isMobile) focusPromptSoon();
  };

  const expandSideChat = useCallback((pane: WorkbenchSessionTab) => {
    if (pane.draftDestination) return;
    if (parentSideChatsEnabled) markFeatureUsed("parentSideChats");
    removeSideChat(pane);
    openSessionTab(pane.workspaceId, pane.sessionId);
  }, [openSessionTab, parentSideChatsEnabled, removeSideChat]);

  const closePrimaryWorkbenchPane = useCallback(() => {
    if (splitSession) expandSideChat(splitSession);
  }, [expandSideChat, splitSession]);

  const navigateSideChat = useCallback((pane: WorkbenchSessionTab, target: { workspaceId: string; sessionId: string }) => {
    const workbench = useWorkbenchStore.getState();
    workbench.replaceSideChat(pane, target);
    workbench.focusSideChat(target);
  }, []);

  const renderSideChatPane = (pane: WorkbenchSessionTab) => {
    const paneRuntime = paneRuntimeFor(pane);
    if (!paneRuntime) return null;
    const paneFocused = activeWorkbenchPane === "secondary" && isSameWorkbenchSession(splitSession, pane);
    const panePending = pane.pendingConversationId ? pendingConversations[pane.pendingConversationId] : undefined;
    const archived = Boolean(archivedInWorkspace(pane.workspaceId, pane.sessionId));
    const owned = ownedSideChatKeys?.has(workbenchSessionKey(pane));
    const archive = parentSideChatsEnabled && !pane.draftDestination && props.onArchiveSession && !props.archiveDisabledReason
      ? () => {
        markFeatureUsed("parentSideChats");
        void props.onArchiveSession?.(pane.sessionId, !archived, pane.workspaceId);
      } : undefined;
    const groups = groupsByWorkspace?.[pane.workspaceId];
    const isPinned = Boolean(pinnedSessionIds?.includes(pane.sessionId));
    const listed = props.sidebar.workspaceSessionGroups.some(group => group.workspace.id === pane.workspaceId
      && group.sessions.some(session => session.id === pane.sessionId));
    const paneOwned = props.parentSideChatIndex?.byWorkspace.get(pane.workspaceId);
    const paneSessions = props.sidebar.workspaceSessionGroups.find(group => group.workspace.id === pane.workspaceId)?.sessions ?? [];
    const returnEligibility = paneOwned && !archived && !pane.draftDestination
      ? returnToParentEligibility(paneSessions, pane.sessionId, paneOwned) : null;
    const moveToSidebar = owned ? () => props.onPromoteSideChat?.(pane.workspaceId, pane.sessionId) : undefined;
    const actions = parentSideChatsEnabled && !pane.draftDestination ? buildSessionMenuActions({
      ...chatGroupMenu(projects?.chatGroups, [pane]),
      isPinned, isArchived: archived,
      groups: groups?.groups ?? [], assignedGroupId: groups?.assignments[pane.sessionId] ?? null,
      onAssignGroup: groupId => {
        if (groupId) props.onPromoteSideChat?.(pane.workspaceId, pane.sessionId, { showUndo: false });
        useSessionManagementStore.getState().assignGroup(pane.workspaceId, pane.sessionId, groupId);
      },
      onCreateGroup: () => openCreateGroupModal(pane.workspaceId),
      onTogglePin: () => {
        if (!isPinned) props.onPromoteSideChat?.(pane.workspaceId, pane.sessionId, { showUndo: false });
        useSessionManagementStore.getState().togglePin(pane.sessionId);
      },
      onRename: listed && props.onRenameSession ? () => openRenameModal(pane.sessionId, pane.workspaceId) : undefined,
      onMoveToSidebar: moveToSidebar,
      ...returnToParentMenuProps(returnEligibility, props.onReturnSideChatToParent ? () => props.onReturnSideChatToParent?.(pane.workspaceId, pane.sessionId) : undefined),
      onOpenAsMain: () => expandSideChat(pane),
      openAsMainLabel: t("session_management.open_side_chat_full_screen"),
      onArchive: listed ? archive : undefined,
      onDelete: listed && props.onDeleteSession ? () => openDeleteModal(pane.sessionId, pane.workspaceId) : undefined,
    }) : undefined;
    const focusPane = () => {
      focusSideChat(pane);
      if (parentSideChatsEnabled && !pane.draftDestination) useSessionFindStore.getState().setLastFocused(pane.sessionId);
    };
    const paneId = sideChatPanelId(pane);
    const computerSlot = `pane:${paneId}`;
    return (
      <ComputerHeaderProvider key={paneId} slot={computerSlot} workspaceId={pane.workspaceId}>
                        {!isMobile ? <ResizableHandle /> : null}
                        <ResizablePanel
                          id={paneId}
                          minSize={isMobile ? "0px" : "260px"}
                          className="min-h-0 min-w-0"
                          data-workbench-pane="secondary"
                          data-workbench-workspace-id={pane.workspaceId}
                          data-workbench-pane-focused={paneFocused ? "true" : undefined}
                          onPointerDown={focusPane}
                          onFocusCapture={focusPane}
                        >
                          <div className="flex h-full min-h-0 flex-col">
                            <WorkbenchPaneHeader
                              pane="secondary"
                              layoutActive={layoutActive}
                              computerSlot={computerSlot}
                              session={pane}
                              workspaceTitle={paneRuntime.workspaceTitle}
                              showWorkspace={crossWorkspaceSplit}
                              focused={paneFocused}
                              onFocus={focusPane}
                              onClose={() => closeSplitPane(pane)}
                              parentSideChats={parentSideChatsEnabled}
                              actions={actions}
                              canFind={parentSideChatsEnabled && paneRuntime.status === "ready"}
                              onOpenMenu={parentSideChatsEnabled ? () => markFeatureUsed("parentSideChats") : undefined}
                              onArchive={!archived && listed ? archive : undefined}
                              closeDisabled={!canCloseSideChatPane(pane, parentSideChatsEnabled)}
                              onExpand={pane.draftDestination ? undefined : () => expandSideChat(pane)}
                              status={props.sidebar.sessionStatusById[pane.sessionId]}
                              attentionLabel={props.sidebar.sessionAttentionLabelById?.[pane.sessionId]}
                            />
                            {panePending && panePending.scope === props.newTaskComposer?.draftScope ? (
                              <PendingConversationView conversation={panePending} composer={props.newTaskComposer ?? null} />
                            ) : pane.draftDestination && props.newTaskComposer ? (
                              <div className="min-h-0 flex-1 overflow-y-auto py-6">
                                <SessionEmptyHero
                                  key={pane.sessionId}
                                  providerCount={providerCount}
                                  onRunTask={(prompt, attachments, handoff) => props.sidebar.onCreateTaskWithPrompt?.(pane.workspaceId, prompt, attachments, handoff)}
                                  onOpenProviderAuth={props.onOpenProviderAuth}
                                  composer={{
                                    ...props.newTaskComposer,
                                    ...(parentSideChatsEnabled ? { workspaceId: pane.workspaceId } : {}),
                                    draftOwnerKey: newSessionDraftOwnerKey(props.newTaskComposer.draftScope, pane.draftDestination),
                                    draftSessionId: pane.sessionId,
                                    destination: pane.draftDestination,
                                  }}
                                />
                              </div>
                            ) : paneRuntime.status === "ready" ? (
                              <div className="min-h-0 flex-1">
                                <SplitSessionSurface
                                  {...paneRuntime.surface}
                                  metadataCallbacks={props.createWorkspaceSessionMetadataCallbacks?.({
                                    workspaceId: pane.workspaceId,
                                    runtimeWorkspaceId: paneRuntime.runtimeWorkspaceId,
                                    opencodeBaseUrl: paneRuntime.opencodeBaseUrl,
                                    openworkToken: paneRuntime.openworkToken,
                                  })}
                                  client={paneRuntime.client}
                                  environmentClient={paneRuntime.environmentClient}
                                  workspaceId={paneRuntime.runtimeWorkspaceId}
                                  workspaceRoot={paneRuntime.workspaceRoot}
                                  sandboxBackend={paneRuntime.sandboxBackend}
                                  sessionId={pane.sessionId}
                                  archived={archivedInWorkspace(pane.workspaceId, pane.sessionId)}
                                  onRestoreSession={async () => { await props.onArchiveSession?.(pane.sessionId, false, pane.workspaceId); }}
                                  isControlTarget={paneFocused}
                                  chatPane="secondary"
                                  onFindShortcut={parentSideChatsEnabled ? () => markFeatureUsed("parentSideChats") : undefined}
                                  opencodeBaseUrl={paneRuntime.opencodeBaseUrl}
                                  openworkToken={paneRuntime.openworkToken}
                                  onOpenTarget={(target, options, sourceSessionId) => openTargetForRuntime({
                                    client: paneRuntime.client,
                                    runtimeWorkspaceId: paneRuntime.runtimeWorkspaceId,
                                    workspaceRoot: paneRuntime.workspaceRoot,
                                    workspaceType: paneRuntime.workspaceType,
                                    sandboxBackend: paneRuntime.sandboxBackend,
                                  }, target, options, sourceSessionId)}
                                  sessionTitle={pane.title}
                                  onOpenSubagentSession={(sessionId) => {
                                    openWorkbenchTab({ workspaceId: pane.workspaceId, sessionId,
                                      title: sessionTitleForId(props.sidebar.workspaceSessionGroups, sessionId, pane.workspaceId) });
                                    navigateSideChat(pane, { workspaceId: pane.workspaceId, sessionId });
                                  }}
                                  onReturnToParent={() => {
                                    const scope = JSON.stringify([paneRuntime.opencodeBaseUrl, paneRuntime.runtimeWorkspaceId, paneRuntime.surface.draftScope]);
                                    const origin = childOrigin(scope, pane.sessionId);
                                    const nativeParent = props.sidebar.workspaceSessionGroups.find(group => group.workspace.id === pane.workspaceId)?.sessions.find(session => session.id === pane.sessionId)?.parentID;
                                    const parent = origin?.parentId ?? nativeParent;
                                    if (parent) { openWorkbenchTab({ workspaceId: pane.workspaceId, sessionId: parent,
                                      title: origin?.title ?? sessionTitleForId(props.sidebar.workspaceSessionGroups, parent, pane.workspaceId) });
                                      navigateSideChat(pane, { workspaceId: pane.workspaceId, sessionId: parent }); }
                                  }}
                                />
                              </div>
                            ) : (
                              <UnavailableWorkbenchPane
                                layoutActive={layoutActive}
                                workspaceTitle={paneRuntime.workspaceTitle}
                                message={paneRuntime.message}
                                onRetry={() => void Promise.resolve(
                                  props.sidebar.onRetryWorkspace(paneRuntime.workspaceId),
                                )}
                                onClose={() => closeSplitPane(pane)}
                              />
                            )}
                          </div>
                        </ResizablePanel>
      </ComputerHeaderProvider>
    );
  };

  const openSubagentSession = useCallback((sessionId: string) => {
    const workspaceId = props.runtimeWorkspaceId ?? props.selectedWorkspaceId;
    if (!workspaceId || !sessionId.trim()) return;
    openSessionTab(workspaceId, sessionId.trim());
  }, [openSessionTab, props.runtimeWorkspaceId, props.selectedWorkspaceId]);

  const parentSessionLink = useMemo(() => {
    const sessionId = props.selectedSessionId;
    if (!sessionId) return null;
    for (const group of props.sidebar.workspaceSessionGroups) {
      const session = group.sessions.find((entry) => entry.id === sessionId);
      if (!session) continue;
      const parentID = session.parentID?.trim() || session.openworkSessionLink?.parentID;
      if (!parentID) return null;
      const parent = group.sessions.find((entry) => entry.id === parentID);
      if (!parent && !(props.surface?.readOnlyChildSessions && session.parentID)) return null;
      return {
        workspaceId: group.workspace.id,
        sessionId: parentID,
        title: parent ? getDisplaySessionTitle(parent.title) : "",
      };
    }
    return null;
  }, [props.selectedSessionId, props.sidebar.workspaceSessionGroups, props.surface?.readOnlyChildSessions]);

  const returnFromChild = useCallback(() => {
    if (!parentSessionLink) return;
    prepareChildReturn(JSON.stringify([reactSessionBaseUrl, props.runtimeWorkspaceId, props.surface?.draftScope]), props.selectedSessionId!);
    openSessionTab(parentSessionLink.workspaceId, parentSessionLink.sessionId);
  }, [parentSessionLink, openSessionTab, reactSessionBaseUrl, props.runtimeWorkspaceId, props.surface?.draftScope, props.selectedSessionId]);
  const focusWorkbenchSessionControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "workbench.session.focus",
    label: "Focus an open session",
    description: "Focus a session already visible in either split-screen pane, or reuse its existing tab without opening a duplicate.",
    effects: { data: "none", ui: "navigate", external: false },
    sideEffect: "navigation",
    requiresArgs: true,
    args: [{
      name: "sessionId",
      type: "string",
      required: true,
      description: "Session id from the OpenWork context resources or conversation tabs.",
    }],
    execute: (args) => {
      if (!args || typeof args !== "object" || !("sessionId" in args) || typeof args.sessionId !== "string") {
        return { ok: false, error: "sessionId is required" };
      }
      const sessionId = args.sessionId.trim();
      if (!sessionId) return { ok: false, error: "sessionId is required" };
      if (sessionId === workbenchPrimary?.sessionId) {
        focusWorkbenchPane("primary");
        return { ok: true, sessionId, reused: "primary-pane" };
      }
      if (sessionId === splitSession?.sessionId) {
        focusWorkbenchPane("secondary");
        return { ok: true, sessionId, reused: "secondary-pane" };
      }
      const tab = sessionTabs.find((entry) => entry.sessionId === sessionId);
      if (tab) {
        focusWorkbenchPane("primary");
        props.sidebar.onOpenSession(tab.workspaceId, tab.sessionId);
        return { ok: true, sessionId, reused: "tab" };
      }
      const workspace = props.sidebar.workspaceSessionGroups.find((group) => (
        group.sessions.some((session) => session.id === sessionId)
      ));
      if (!workspace) return { ok: false, error: `Session is unavailable: ${sessionId}` };
      openSessionTab(workspace.workspace.id, sessionId);
      return { ok: true, sessionId, reused: "new-tab" };
    },
  }), [
    focusWorkbenchPane,
    openSessionTab,
    props.sidebar,
    sessionTabs,
    splitSession,
    workbenchPrimary,
  ]);
  useControlAction(focusWorkbenchSessionControlAction);

  useEffect(() => {
    if (!showSessionLoadingState) {
      setShowDelayedSessionLoadingState(false);
      return;
    }
    const id = window.setTimeout(() => {
      setShowDelayedSessionLoadingState(true);
    }, 1000);
    return () => window.clearTimeout(id);
  }, [showSessionLoadingState]);

  useEffect(() => {
    setRenameOpen(false);
    setDeleteOpen(false);
    setRenameBusy(false);
    setDeleteBusy(false);
    setSessionActionTarget(null);
  }, [props.selectedSessionId, props.selectedWorkspaceId]);

  const openRenameModal = (sessionId: string, workspaceId: string) => {
    if (!props.onRenameSession) return;
    const target = captureSessionActionTarget(props.sidebar.workspaceSessionGroups, sessionId, workspaceId);
    if (!target) return;
    setSessionActionTarget(target);
    setRenameTitle(target.title);
    setRenameOpen(true);
  };

  const openDeleteModal = (sessionId: string, workspaceId: string) => {
    if (!props.onDeleteSession) return;
    const target = captureSessionActionTarget(props.sidebar.workspaceSessionGroups, sessionId, workspaceId);
    if (!target) return;
    setSessionActionTarget(target);
    setDeleteOpen(true);
  };

  const openCreateGroupModal = (workspaceId: string) => {
    if (!props.sidebar.workspaceSessionGroups.some((entry) => entry.workspace.id === workspaceId)) return;
    setCreateGroupWorkspaceId(workspaceId);
    setCreateGroupLabel("");
    setCreateGroupOpen(true);
  };

  const handleSessionDialogRequest = useEffectEvent((event: Event) => {
    const request = sessionDialogRequestFromEvent(event);
    if (!request) return;
    if (request.action === "create-group") openCreateGroupModal(request.workspaceId);
    else if (request.action === "rename") openRenameModal(request.target.sessionId, request.target.workspaceId);
    else openDeleteModal(request.target.sessionId, request.target.workspaceId);
  });

  useEffect(() => {
    const handler = (event: Event) => handleSessionDialogRequest(event);
    window.addEventListener(OPEN_SESSION_ACTION_EVENT, handler);
    return () => window.removeEventListener(OPEN_SESSION_ACTION_EVENT, handler);
  }, []);

  const submitRename = async () => {
    const target = sessionActionTarget;
    const nextTitle = renameTitle.trim();
    if (!target || !props.onRenameSession || !nextTitle || nextTitle === sessionActionTitle.trim()) return;
    setRenameBusy(true);
    try {
      await props.onRenameSession(target.sessionId, nextTitle, target.workspaceId);
      setRenameOpen(false);
    } finally {
      setRenameBusy(false);
    }
  };

  const confirmDelete = async () => {
    const target = sessionActionTarget;
    if (!target || !props.onDeleteSession) return;
    setDeleteBusy(true);
    try {
      await props.onDeleteSession(target.sessionId, target.workspaceId);
      setDeleteOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setDeleteBusy(false);
    }
  };

  const showStartSideChat = parentSideChatsEnabled && Boolean(workbenchPrimary && props.selectedSessionId && !props.primarySlot
    && !hasMainContentTakeover && !archivedInWorkspace(props.selectedWorkspaceId, props.selectedSessionId));
  const openSideChatPanes = useMemo(() => parentSideChatsEnabled ? new Map(
    (canRenderSplitSurface && !props.primarySlot && !hasMainContentTakeover ? visibleSidePanes : [])
      .map(pane => [workbenchSessionKey(pane), pane]),
  ) : undefined, [canRenderSplitSurface, hasMainContentTakeover, parentSideChatsEnabled, props.primarySlot, visibleSidePanes]);
  const focusedSideChatPane = activeWorkbenchPane === "secondary" && splitSession
    ? openSideChatPanes?.get(workbenchSessionKey(splitSession)) : undefined;
  const openSidebarSideChat = (workspaceId: string, parentId: string, chat: { id: string; title?: string }) => {
    const workspaceTitle = workspaceTitleForId(props.sidebar.workspaceSessionGroups, workspaceId);
    const owner = { workspaceId, sessionId: parentId, workspaceTitle,
      title: sessionTitleForId(props.sidebar.workspaceSessionGroups, parentId, workspaceId) };
    markFeatureUsed("parentSideChats");
    useWorkbenchStore.getState().openSideChatForOwner(owner, { workspaceId, workspaceTitle, sessionId: chat.id, title: chat.title }, {
      activateOwner: true,
    });
    if (!isSameWorkbenchSession(owner, workbenchPrimary)) props.sidebar.onOpenSession(workspaceId, parentId);
    if (!isMobile) focusPaneComposerSoon("secondary");
  };
  const sideChatCreateDisabledReason = props.sideChatCreateDisabledReason
    ?? (props.sidebar.newTaskDisabled ? t("session_management.side_chat_parent_unavailable") : undefined);
  const startSideChat = () => {
    if (workbenchPrimary) {
      props.sidebar.onCreateSplitTaskInWorkspace(workbenchPrimary.workspaceId);
    }
  };
  const startSideChatButton = showStartSideChat && workbenchPrimary ? (
    <PublicPart path="session.header.startSideChat" active={layoutActive} value={{
      label: t("session_management.start_side_chat"), Icon: Columns2, disabled: Boolean(sideChatCreateDisabledReason),
    }}>
      {({ label, Icon, disabled }) => <Tooltip>
        <TooltipTrigger render={
          <span className="hidden lg:inline-flex" tabIndex={disabled ? 0 : undefined}>
            <Button
              variant="ghost"
              size="icon-sm"
              className="rounded-xl text-gray-10 transition-colors hover:bg-muted hover:text-foreground"
              aria-label={label}
              data-start-side-chat-button
              disabled={disabled}
              onClick={startSideChat}
            >
              <Icon size={16} strokeWidth={1.5} />
            </Button>
          </span>
        } />
        <TooltipContent>{sideChatCreateDisabledReason ?? label}</TooltipContent>
      </Tooltip>}
    </PublicPart>
  ) : null;
  const deleteBlockedBySideChats = Boolean(sessionActionTarget && props.parentSideChatIndex?.byWorkspace
    .get(sessionActionTarget.workspaceId)?.childrenOf(sessionActionTarget.sessionId).length);

  const sidePanelContent = extensionSidePane ? (
    <extensionSidePane.Pane sessionId={extensionSidePane.sessionId} titlebar={flatPanes} onClose={closeRightPane} />
  ) : activeSidePanel === "extensions" && props.settingsSlot ? (
    <div className={cn("flex h-full min-h-0 flex-col", !flatPanes && "bg-background")}>
      {flatPanes ? (
        <div data-panel-titlebar className="window-titlebar flex shrink-0 items-center justify-end px-2 electron:titlebar-drag">
          <PublicPart path="session.header.closeSettings" active={layoutActive} value={{ label: "Close side panel", Icon: PanelRight }}>
            {({ label, Icon }) => <Button variant="ghost" size="icon-sm" className="rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground titlebar-no-drag" aria-label={label} title={label} onClick={closeRightPane}>
              <Icon size={16} />
            </Button>}
          </PublicPart>
        </div>
      ) : null}
      <div className={cn("flex min-h-0 flex-1 flex-col overflow-y-auto", flatPanes && "rounded-r-[14px] border border-border bg-dls-surface shadow-[0_8px_24px_rgba(15,23,42,0.06)] dark:shadow-[0_10px_30px_rgba(0,0,0,0.45)]")}>{props.settingsSlot}</div>
    </div>
  ) : activeSidePanel === "panel" ? (
    <SidePanel
      sessionId={sidePanelSessionKey}
      client={props.openworkServerClient}
      workspaceId={props.runtimeWorkspaceId}
      workspaceRoot={props.selectedWorkspaceRoot}
      runPages={runPages}
      fileService={fileService}
      fileActionController={fileService ? undefined : fileActionController}
      onClose={closeRightPane}
      compactChrome={compactChrome}
      titlebar={flatPanes}
      files={compactChrome ? artifactFileTargets : undefined}
      onOpenFile={compactChrome ? openArtifactTarget : undefined}
      onOpenBrowser={compactChrome && browserPresentation.enabled && browserPresentation.mode === "floating" ? browserPresentation.toggle : undefined}
      onOpenExtensions={props.settingsSlot ? () => setCurrentSidePanel("extensions") : undefined}
      emptyView={emptyPanelView}
      onShowEmptyChooser={showEmptyPanelChooser}
      onOpenFiles={openArtifactRailPane}
      browserPresentation={browserPresentation.enabled ? { onPresent: browserPresentation.present } : undefined}
      browserShownElsewhere={browserPresentation.mode === "fullscreen"}
      onOpenRemoteTask={props.onOpenRemoteTask}
    />
  ) : null;

  const projectCrumb = (
    <PublicPart path="session.header.workspace" active={layoutActive} value={{ interactive: Boolean(inProject && props.selectedSessionId) }}>
      {inProject && props.selectedSessionId
        ? <button type="button" className="max-w-full truncate hover:text-foreground hover:underline" onClick={() => props.sidebar.onCreateTaskInWorkspace(props.selectedWorkspaceId, groupId)}>{workspaceName}</button>
        : workspaceName}
    </PublicPart>
  );
  const sessionHeader = (
        <PublicPart path="session.header" active={layoutActive} value={{ mobile: isMobile, split: canRenderSplitSurface, panelOpen: sidePanelOpen }}>
          {sidebarOnlyChrome ? <div className="flex min-w-0 shrink-0 items-end gap-2 pe-2">
            <MobileChatNavigation layoutActive={layoutActive} />
            <extensions.HeaderTitle sessionId={props.selectedSessionId}>{null}</extensions.HeaderTitle>
            <SessionHeaderComputerSlot slot="primary" className="titlebar-no-drag" />
          </div> : <header
            data-session-header
            data-sidebar-hidden={!shellConfig.sidebar || !sidebarOpen || isMobile}
            data-window-edge={flatPanes && sidePanelOpen ? "false" : undefined}
            className={cn(
              "window-titlebar relative flex shrink-0 items-center justify-between gap-3 border-b border-border bg-dls-surface px-3 electron:titlebar-drag @container/titlebar lg:px-4 mac:bg-transparent",
              "[&_[data-session-centered-title]]:absolute [&_[data-session-centered-title]]:left-1/2 [&_[data-session-centered-title]]:max-w-[32%] [&_[data-session-centered-title]]:-translate-x-1/2 lg:[&_[data-session-title-panel-open=true]]:left-[calc(50%-9.375rem)]",
              props.mainContentHeaderActionsRef ? "min-h-13" : flatPanes ? "lg:px-3" : !showRail ? "lg:pr-2" : "lg:pr-1",
              props.primarySurface !== "flat" && "lg:border-b-0 lg:bg-transparent",
              (!shellConfig.sidebar || !sidebarOpen || isMobile) && "mac:mac-window-controls-inset",
            )}
          >
            <div className="flex min-w-0 items-center gap-3">
              {shellConfig.sidebar ? <MainSidebarControls onOpenSessionSearch={props.sidebar.onOpenSessionSearch} /> : null}
              {props.primaryHeader && !hasMainContentTakeover ? props.primaryHeader : null}
              {!props.primaryHeader && parentSessionLink && !props.primarySlot && !hasMainContentTakeover ? (
                <PublicPart path="session.header.parent" active={layoutActive} value={{ label: "Back to parent chat", Icon: ArrowLeft }}>
                  {({ label, Icon }) => <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 shrink-0 cursor-pointer gap-1 rounded-lg px-1.5 text-[12px] text-gray-10 transition-colors hover:bg-muted hover:text-foreground titlebar-no-drag"
                          data-parent-session-back={parentSessionLink.sessionId}
                          aria-label={parentSessionLink.title && label === "Back to parent chat" ? `Back to ${parentSessionLink.title}` : label}
                          onClick={returnFromChild}
                        >
                          <Icon size={14} />
                          <span className="max-w-40 truncate max-lg:hidden">
                            {parentSessionLink.title || t("session.default_title")}
                          </span>
                        </Button>
                      }
                    />
                    <TooltipContent>{label}</TooltipContent>
                  </Tooltip>}
                </PublicPart>
              ) : null}
              {props.primaryHeader && !hasMainContentTakeover ? null : <extensions.HeaderTitle
                sessionId={props.primaryTitle || props.mainContentTitle ? null : props.selectedSessionId}
                layout={compactHeaderTitle ? "compact" : undefined}
              >
                <PublicPart path="session.header.heading" active={layoutActive} value={{ project: Boolean(projectPage) }}>
                  {projectPage && !props.primaryTitle && !props.mainContentTitle && !showWorkspaceSetupEmptyState ? (
                    <h1 data-session-header-title className="truncate text-[13px] font-medium text-dls-text">{projectPage.name}</h1>
                  ) : compactHeaderTitle ? (
                    <PublicPart path="session.header.breadcrumb" active={layoutActive} value={{ label: "Breadcrumb" }}>
                      {({ label }) => <nav aria-label={label} className="flex min-w-0 items-center gap-1 text-[13px] titlebar-no-drag" data-session-header-workspace={workspaceName}>
                        <span className="max-w-40 shrink-0 truncate px-1 text-dls-secondary">{projectCrumb}</span>
                        <span aria-hidden="true" className="text-dls-secondary/50">/</span>
                        {!showSessionHeaderFind && !props.currentSessionMenuActions ? (
                          <h1 data-session-header-title className="truncate px-1.5 text-[13px] font-medium text-dls-text">{projects?.active && !props.selectedSessionId ? t("projects.new_chat") : selectedSessionTitle || t("session.default_title")}</h1>
                        ) : parentSideChatsEnabled ? <SessionTitleMenu main layoutActive={layoutActive} title={selectedSessionTitle || t("session.default_title")}
                          sessionId={showSessionHeaderFind ? findButtonSessionId : null} actions={props.currentSessionMenuActions} /> : <DropdownMenu>
                          <PublicPart path="session.header.menu" active={layoutActive} value={{ label: t("session_management.session_menu"), Icon: ChevronDown }}>
                            {({ label, Icon }) => <DropdownMenuTrigger
                              render={
                                <Button variant="ghost" size="sm" className="h-7 min-w-0 gap-1 rounded-lg px-1.5 font-normal text-dls-text" aria-label={label} data-session-header-menu>
                                  <h1 data-session-header-title className="truncate text-[13px] font-medium">{selectedSessionTitle || t("session.default_title")}</h1>
                                  <Icon className="size-3.5 shrink-0 text-dls-secondary" />
                                </Button>
                              }
                            />}
                          </PublicPart>
                          <DropdownMenuContent align="start" className={cn("w-56", COMPACT_MENU_CONTENT_CLASS)}>
                            {showSessionHeaderFind && findButtonSessionId ? (
                              <SessionTitleFind main layoutActive={layoutActive} sessionId={findButtonSessionId} />
                            ) : null}
                            {showSessionHeaderFind && props.currentSessionMenuActions ? <DropdownMenuSeparator /> : null}
                            {props.currentSessionMenuActions ? <ActionMenuItems actions={props.currentSessionMenuActions} variant="dropdown" /> : null}
                          </DropdownMenuContent>
                        </DropdownMenu>}
                        <SessionHeaderOrigin layoutActive={layoutActive} local={sessionRunsLocally} connected={props.clientConnected} />
                      </nav>}
                    </PublicPart>
                  ) : <>
                    {parentSideChatsEnabled && props.currentSessionMenuActions && !props.primaryTitle && !props.mainContentTitle && !hasMainContentTakeover
                      ? <SessionTitleMenu main layoutActive={layoutActive} title={selectedSessionTitle || t("session.default_title")} sessionId={findButtonSessionId} actions={props.currentSessionMenuActions} />
                      : <h1 data-session-header-title className={cn("truncate font-medium text-dls-text", !isElectronRuntime() && !props.primaryTitle && !props.mainContentTitle && "max-lg:hidden", props.mainContentHeaderActionsRef ? "text-base leading-6" : "text-[13px]")}>
                      {props.primaryTitle
                        ? props.primaryTitle
                        : props.mainContentTitle
                        ? props.mainContentTitle
                        : showWorkspaceSetupEmptyState
                        ? t("session.create_or_connect_workspace")
                        : projects?.active && !props.selectedSessionId ? t("projects.new_chat")
                        : selectedSessionTitle || t("session.default_title")}
                    </h1>}
                    {!props.primaryTitle && !props.mainContentTitle && !showWorkspaceSetupEmptyState ? (
                      <span
                        className="hidden min-w-0 shrink-0 items-center gap-1.5 text-[12px] text-dls-secondary lg:flex"
                        data-session-header-workspace={workspaceName}
                      >
                        <span aria-hidden="true">·</span>
                        <span className="max-w-40 truncate">{projectCrumb}</span>
                      </span>
                    ) : null}
                  </>}
                </PublicPart>
              </extensions.HeaderTitle>}
              <SessionHeaderComputerSlot slot="primary" className={cn("titlebar-no-drag", compactHeaderTitle && "-ms-1")} />
              {props.developerMode && !props.mainContentHeaderActionsRef ? (
                <span className="hidden text-[12px] text-dls-secondary lg:inline">
                  {props.headerStatus}
                </span>
              ) : null}
              {props.busyHint && !props.mainContentHeaderActionsRef ? (
                <span className="hidden text-[12px] text-dls-secondary lg:inline">
                  {props.busyHint}
                </span>
              ) : null}
            </div>

            {props.mainContentHeaderActionsRef ? (
              <div ref={props.mainContentHeaderActionsRef} className="shrink-0 titlebar-no-drag" />
            ) : <div className="flex shrink-0 items-center gap-1.5 text-gray-10 titlebar-no-drag">
              {parentSideChatsEnabled && canRenderSplitSurface && sidePanes.length > 1 && !props.primarySlot && !hasMainContentTakeover ? (
                <PublicPart path="session.header.maximize" active={layoutActive} value={{ label: t("session_management.maximize_main_chat"), Icon: PanelRightClose, disabled: sidePanes.some(pane => !canCloseSideChatPane(pane, true)) }}>
                  {({ label, Icon, disabled }) => <Button variant="ghost" size="icon-sm" aria-label={label} title={label} disabled={disabled} onClick={maximizeMain}>
                    <Icon size={16} strokeWidth={1.5} />
                  </Button>}
                </PublicPart>
              ) : null}
              <DesktopUpdateButton />
              {(!parentSideChatsEnabled || !props.currentSessionMenuActions) && !compactChrome && !props.primarySlot && findButtonSessionId && !hasMainContentTakeover ? (
                <PublicPart path="session.header.find" active={layoutActive} value={{ label: t("session_management.find_in_conversation"), Icon: TextSearch, invoke: () => useSessionFindStore.getState().openFind({ sessionId: findButtonSessionId }) }}>
                  {({ label, Icon, invoke }) => <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="hidden rounded-xl text-gray-10 transition-colors hover:bg-muted hover:text-foreground lg:inline-flex"
                          aria-label={label}
                          onClick={invoke}
                        >
                          <Icon size={16} />
                        </Button>
                      }
                    />
                    <TooltipContent>{label === t("session_management.find_in_conversation")
                      ? t("session_management.find_in_conversation_shortcut", { shortcut: isMacPlatform() ? "⌘F" : "Ctrl+F" })
                      : `${label} (${isMacPlatform() ? "⌘F" : "Ctrl+F"})`}</TooltipContent>
                  </Tooltip>}
                </PublicPart>
              ) : null}
              {!compactChrome && showArchiveButton && currentSessionArchive ? (
                <PublicPart path="session.header.archive" active={layoutActive} value={{ label: archiveLabel, Icon: currentSessionArchive.archived ? ArchiveRestore : Archive, archived: currentSessionArchive.archived }}>
                  {({ label, Icon }) => <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="hidden rounded-xl text-gray-10 transition-colors hover:bg-muted hover:text-foreground lg:inline-flex"
                          aria-label={label}
                          aria-keyshortcuts={isMacPlatform() ? "Meta+Shift+E" : "Control+Shift+E"}
                          data-session-header-archive={currentSessionArchive.archived ? "archived" : "active"}
                          onClick={currentSessionArchive.toggle}
                        >
                          <Icon size={16} />
                        </Button>
                      }
                    />
                    <TooltipContent>{label} ({isMacPlatform() ? "⌘⇧E" : "Ctrl+Shift+E"})</TooltipContent>
                  </Tooltip>}
                </PublicPart>
              ) : null}
              {showCloudSignIn && !nativeSignIn ? (
                <Button
                  variant="secondary"
                  size="sm"
                  className="hidden lg:inline-flex"
                  onClick={openCloudSignIn}
                  title={t("den.signin_title")}
                  aria-label={t("den.signin_title")}
                >
                  <Cloud className="size-3.5" />
                  <span>{t("den.signin_button")}</span>
                </Button>
              ) : null}
              <DropdownMenu>
                <PublicPart path="session.navigation.more" active={layoutActive} value={{ label: "More actions", Icon: MoreHorizontal }}>
                  {({ label, Icon }) => <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="rounded-xl text-gray-10 transition-colors hover:bg-muted hover:text-foreground lg:hidden"
                        aria-label={label}
                      >
                        <Icon size={18} />
                      </Button>
                    }
                  />}
                </PublicPart>
                <DropdownMenuContent align="end" className="w-56">
                  {showStartSideChat ? (
                    <PublicPart path="session.navigation.actions.startSideChat" active={layoutActive} value={{ label: t("session_management.start_side_chat"), Icon: Columns2, disabled: Boolean(sideChatCreateDisabledReason) }}>
                      {({ label, Icon, disabled }) => <DropdownMenuItem disabled={disabled} title={sideChatCreateDisabledReason} onClick={startSideChat}>
                        <Icon size={16} strokeWidth={1.5} />{label}
                      </DropdownMenuItem>}
                    </PublicPart>
                  ) : null}
                  {(!parentSideChatsEnabled || !props.currentSessionMenuActions) && !props.primarySlot && findButtonSessionId && !hasMainContentTakeover ? (
                    <PublicPart path="session.navigation.actions.find" active={layoutActive} value={{ label: t("session_management.find_in_conversation"), Icon: TextSearch, invoke: () => useSessionFindStore.getState().openFind({ sessionId: findButtonSessionId }) }}>
                      {({ label, Icon, invoke }) => <DropdownMenuItem onClick={invoke}>
                        <Icon className="size-4" />
                        {label}
                      </DropdownMenuItem>}
                    </PublicPart>
                  ) : null}
                  {(!parentSideChatsEnabled || !props.currentSessionMenuActions) && showArchiveButton && currentSessionArchive ? (
                    <PublicPart path="session.navigation.actions.archive" active={layoutActive} value={{ label: archiveLabel, Icon: currentSessionArchive.archived ? ArchiveRestore : Archive, archived: currentSessionArchive.archived }}>
                      {({ label, Icon }) => <DropdownMenuItem onClick={currentSessionArchive.toggle}>
                        <Icon className="size-4" />
                        {label}
                      </DropdownMenuItem>}
                    </PublicPart>
                  ) : null}
                  <PublicPart path="session.navigation.actions.files" active={layoutActive} value={{ label: "Files", Icon: FileText, count: artifactTargetCount, invoke: openArtifactRailPane }}>
                    {({ label, Icon, count, invoke }) => <DropdownMenuItem onClick={invoke}>
                      <Icon className="size-4" />
                      {label}{count > 0 ? ` (${count})` : ""}
                    </DropdownMenuItem>}
                  </PublicPart>
                  {showCloudSignIn ? (
                    <DropdownMenuItem onClick={openCloudSignIn}>
                      <Cloud className="size-4" />
                      {t("den.signin_button")}
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
              {!isElectronRuntime() && props.openworkServerClient ? <CloudComputerControl client={props.openworkServerClient} /> : null}
              {computerUse && props.selectedSessionId ? <ComputerControl key={props.selectedSessionId} sessionId={props.selectedSessionId} /> : null}
              {startSideChatButton}
              {flatPanes && sidePanelOpen ? null : (
                <PublicPart path="session.header.panel" active={layoutActive} value={{ label: sidePanelOpen ? "Close side panel" : "Open side panel", Icon: PanelRight, pressed: sidePanelOpen, invoke: sidePanelOpen ? closeRightPane : openGeneralSidePanel }}>
                  {({ label, Icon, invoke }) => <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className={cn(
                            "hidden rounded-xl text-gray-10 transition-colors hover:bg-muted hover:text-foreground lg:inline-flex",
                            sidePanelOpen && "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary",
                          )}
                          aria-label={label}
                          aria-pressed={sidePanelOpen}
                          onClick={invoke}
                        >
                          <Icon size={16} />
                        </Button>
                      }
                    />
                    <TooltipContent>{label}</TooltipContent>
                  </Tooltip>}
                </PublicPart>
              )}
            </div>}
          </header>}
        </PublicPart>
  );

  const sidebarStatus = useLatestHandlers({
    clientConnected: props.clientConnected,
    openworkServerStatus: props.openworkServerStatus,
    developerMode: props.developerMode,
    showConnectionStatus: Boolean(props.selectedWorkspaceId),
    providerConnectedIds: props.providerConnectedIds,
    mcpConnectedCount: props.mcpConnectedCount,
    showSettingsButton: props.statusBar?.showSettingsButton,
    reloadBusy: props.statusBar?.reloadBusy,
    reloadError: props.statusBar?.reloadError,
    openWorkConnectState: props.statusBar?.openWorkConnectState,
    onOpenDiagnostics: props.statusBar?.onOpenDiagnostics,
    onSendFeedback: props.onSendFeedback,
    directSignIn: nativeSignIn,
  });

  const extensionPanel = (
    <extensions.Panel
      compact={isMobile}
      framed={props.primarySurface !== "flat"}
      titlebar={flatPanes}
      sessionId={props.primaryTitle || props.mainContentTitle ? null : props.selectedSessionId}
    />
  );

  const rail = showRail ? (
    <aside className={cn("w-10 shrink-0 flex-col items-center gap-1 px-1 py-2 text-muted-foreground mac:titlebar-no-drag", props.developerMode ? "flex" : "hidden", props.primarySurface !== "flat" && "lg:flex")}>
      {!compactChrome ? <>
        {isElectronRuntime() && browserPresentation.enabled ? <BrowserRailButton controller={browserPresentation} /> : isElectronRuntime() ? (
          <PublicPart path="session.frame.rail.browser" active={layoutActive} value={{ label: "Browser", Icon: Globe, pressed: browserRailActive }}>
            {({ label, Icon }) => <Button
              variant="ghost"
              size="icon-sm"
              className={cn(
                "rounded-xl transition-colors hover:bg-muted hover:text-foreground",
                browserRailActive && "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary",
              )}
              onClick={openBrowserRailPane}
              title={label}
              aria-label={label}
              aria-pressed={browserRailActive}
            >
              <Icon size={15} />
            </Button>}
          </PublicPart>
        ) : null}
        {hasArtifactTargets ? <PublicPart path="session.frame.rail.files" active={layoutActive} value={{ label: "Files", Icon: FileText, pressed: filesRailActive, count: artifactTargetCount }}>
          {({ label, Icon }) => <Button
            variant="ghost"
            size="icon-sm"
            className={cn(
              "rounded-xl transition-colors hover:bg-muted hover:text-foreground",
              filesRailActive && "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary",
            )}
            onClick={filesRailActive ? closeRightPane : openArtifactRailPane}
            title={`${label} (${artifactTargetCount})`}
            aria-label={`${label} (${artifactTargetCount})`}
            aria-pressed={filesRailActive}
          >
            <Icon size={15} />
            <span className="absolute right-0 top-0 flex min-w-3.5 translate-x-1 -translate-y-1 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-semibold leading-3 text-primary-foreground">
              {artifactTargetCount > 9 ? "9+" : artifactTargetCount}
            </span>
          </Button>}
        </PublicPart> : null}
      </> : null}
      <DebugRailSlot />
    </aside>
  ) : null;

  return (
    <ComputerHeaderProvider slot="primary" connection={props.clientConnected ? "connected" : "disconnected"}>
    <SessionReferenceProvider
      inventories={props.sessionReferenceInventories ?? EMPTY_SESSION_REFERENCE_INVENTORIES}
      isReferenceCurrent={props.isSessionReferenceCurrent}
      onOpenReference={handleOpenSessionReference}
    >
    <PanelSessionProvider value={panelSessionForChat}>
    <div ref={props.ref} data-chat-viewport className="flex h-full min-h-0 flex-col bg-[radial-gradient(circle_at_top,rgba(74,111,255,0.12),transparent_42%),var(--app-bg,#0b1020)] text-dls-text max-lg:fixed max-lg:inset-x-0 max-lg:top-[var(--chat-viewport-top,0px)] max-lg:h-[var(--chat-viewport-height,100dvh)] max-lg:overflow-hidden max-lg:pt-[env(safe-area-inset-top)] mac:bg-transparent">
      <SidebarProvider
        open={sidebarOpen}
        onOpenChange={setSidebarOpen}
        className={cn(
          "relative min-h-0 flex-1 mac:bg-transparent",
          leftSidebarResizing &&
            "**:data-[slot=sidebar-container]:transition-none **:data-[slot=sidebar-gap]:transition-none",
          !shellConfig.sidebar && "**:data-[slot=sidebar-container]:hidden **:data-[slot=sidebar-gap]:hidden",
        )}
        style={sidebarProviderStyle}
      >
        <AppFrame section="workspace" active={layoutActive} navigation={<AppSidebar
          projects={projects}
          groupedRuns={scheduled === "grouped" ? desktopRuns : undefined}
          hiddenRuns={scheduled === "hidden" ? desktopRuns : classicHiddenRuns}
          onNewChat={props.sidebar.onNewChat}
          onConnectFolder={props.sidebar.onConnectFolder}
          sessionNumberShortcuts={props.sessionNumberShortcuts}
          parentSideChatIndex={props.parentSideChatIndex}
          hiddenSessionIds={hiddenSidebarSessionIds}
          openSideChatPanes={openSideChatPanes}
          focusedSideChatPane={focusedSideChatPane}
          sideChatStatusById={props.sideChatStatusById}
          onOpenSideChat={openSidebarSideChat}
          onOpenSideChatAsMain={expandSideChat}
          sideChatCreateDisabledReason={sideChatCreateDisabledReason}
          onPromoteSideChat={props.onPromoteSideChat}
          onReturnSideChatToParent={props.onReturnSideChatToParent}
          onCloseSidePane={parentSideChatsEnabled ? closeSplitPane : undefined}
          workspaceSessionGroups={sidebarSessionGroups}
          chatHistoryStatus={props.sidebar.chatHistoryStatus}
          onRetryChatHistory={props.sidebar.onRetryChatHistory}
          selectedWorkspaceId={props.sidebar.selectedWorkspaceId}
          developerMode={props.sidebar.developerMode}
          selectedSessionId={props.sidebar.selectedSessionId}
          showSessionActions={Boolean(props.onRenameSession || props.onDeleteSession || props.onArchiveSession)}
          sessionStatusById={props.sidebar.sessionStatusById}
          sideChatErrorParentIds={props.sidebar.sideChatErrorParentIds}
          sessionAttentionLabelById={props.sidebar.sessionAttentionLabelById}
          sessionAttentionSourceById={props.sidebar.sessionAttentionSourceById}
          sessionAttentionKindById={props.sidebar.sessionAttentionKindById}
          connectingWorkspaceId={props.sidebar.connectingWorkspaceId}
          workspaceConnectionStateById={props.sidebar.workspaceConnectionStateById}
          newTaskDisabled={props.sidebar.newTaskDisabled}
          onSelectWorkspace={props.sidebar.onSelectWorkspace}
          onOpenSession={openSessionTab}
          onPrefetchSession={props.sidebar.onPrefetchSession}
          onCreateTaskInWorkspace={props.sidebar.onCreateTaskInWorkspace}
          draftScope={props.newTaskComposer?.draftScope}
          onCreateSplitTaskInWorkspace={props.sidebar.onCreateSplitTaskInWorkspace}
          onOpenRenameSession={props.onRenameSession ? openRenameModal : undefined}
          onOpenDeleteSession={props.onDeleteSession ? openDeleteModal : undefined}
          onArchiveSession={props.onArchiveSession ? (sessionId, archived, workspaceId) => {
            void props.onArchiveSession?.(sessionId, archived, workspaceId);
          } : undefined}
          onArchiveSessions={props.onArchiveSessions ? (sessions, archived) => {
            void props.onArchiveSessions?.(sessions, archived);
          } : undefined}
          archiveDisabledReason={props.archiveDisabledReason}
          onOpenCreateGroupModal={openCreateGroupModal}
          onOpenRenameWorkspace={props.sidebar.onOpenRenameWorkspace}
          onRevealWorkspace={props.sidebar.onRevealWorkspace}
          onOpenProjectSettings={props.sidebar.onOpenProjectSettings}
          onMoveSessionToProject={props.sidebar.onMoveSessionToProject}
          onForgetWorkspace={props.sidebar.onForgetWorkspace}
          onOpenCreateWorkspace={props.sidebar.onOpenCreateWorkspace}
          onOpenSessionSearch={props.sidebar.onOpenSessionSearch}
          automationsActive={props.sidebar.automationsActive}
          automationsNeedAttention={props.sidebar.automationsNeedAttention}
          automationNotice={props.sidebar.automationNotice}
          onOpenAutomations={props.sidebar.onOpenAutomations}
          dashboardActive={props.sidebar.dashboardActive}
          dashboardLabel={props.sidebar.dashboardLabel}
          onOpenDashboard={props.sidebar.onOpenDashboard}
          onReorderWorkspaces={props.sidebar.onReorderWorkspaces}
          onStartResize={startLeftSidebarResize}
          onOpenAccountSettings={props.onOpenSettings}
          onOpenExtensions={props.onOpenExtensions}
          mobileChatActions={sidebarOnlyChrome ? (
            <MobileChatActions
              layoutActive={layoutActive}
              onFind={findButtonSessionId ? () => useSessionFindStore.getState().openFind({ sessionId: findButtonSessionId }) : undefined}
              onFiles={openArtifactRailPane}
              fileCount={artifactTargetCount}
              onSignIn={showCloudSignIn ? openCloudSignIn : undefined}
              onParent={parentSessionLink ? returnFromChild : undefined}
            />
          ) : undefined}
          extensionsActive={props.extensionsActive}
          status={sidebarStatus}
        />}>
        <SidebarInset
          className="min-h-0 min-w-0 overflow-hidden bg-sidebar mac:bg-transparent"
        >
          <DebugRailProvider>
          <FloatingSlotProvider>
          {flatPanes ? null : sessionHeader}

          <div className={cn("flex min-h-0 flex-1 max-lg:p-0", props.primarySurface !== "flat" && "lg:pb-2 lg:pl-2", props.primarySurface !== "flat" && !showRail && "lg:pr-2")}>
          <SessionFrame
            active={layoutActive}
            narrow={isMobile}
            split={canRenderSplitSurface}
            panelOpen={sidePanelOpen}
            extensions={extensionPanel}
            rail={rail}
          >
          <ResizablePanelGroup
            orientation="horizontal"
            elementRef={panelGroupRef}
            onLayoutChanged={sidePanelOpen ? commitBrowserPanelWidth : undefined}
            className={cn("min-h-0 flex-1 max-lg:rounded-none", props.primarySurface !== "flat" && !flatPanes && "lg:rounded-[14px]")}
          >
            <ResizablePanel minSize={isMobile ? "0px" : "360px"} className="min-w-0">
              <div data-session-column className="flex h-full min-w-0 flex-col">
              {flatPanes ? sessionHeader : null}
              <main data-session-pane className={cn("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-dls-surface", flatPanes && "lg:border lg:border-border lg:shadow-[0_8px_24px_rgba(15,23,42,0.06)] dark:lg:shadow-[0_10px_30px_rgba(0,0,0,0.45)]", flatPanes && (sidePanelOpen ? "lg:rounded-l-[14px] lg:border-r-0" : "lg:rounded-[14px]"), props.primarySurface !== "flat" && !flatPanes && "max-lg:rounded-none max-lg:border-0 max-lg:shadow-none lg:rounded-[14px] lg:border lg:border-border lg:shadow-[0_8px_24px_rgba(15,23,42,0.06)] dark:lg:shadow-[0_10px_30px_rgba(0,0,0,0.45)] mac:bg-dls-surface/85 mac:backdrop-blur-2xl mac:backdrop-saturate-150")}>
          {props.sandboxTrialNotice}
          {showNarrowPaneSwitcher ? (
            <NarrowPaneSwitcher
              activePane={narrowPane}
              layoutActive={layoutActive}
              options={narrowPaneOptions}
              navigationRef={narrowPaneNavigationRef}
              onSelect={selectNarrowPane}
            />
          ) : null}

          {showNarrowPaneSwitcher ? narrowPaneOptions
            .filter((option) => option.id !== narrowPane)
            .map((option) => (
              <div
                key={option.id}
                id={`narrow-session-pane-${option.id}`}
                role="tabpanel"
                aria-labelledby={`narrow-session-tab-${option.id}`}
                hidden
              />
            )) : null}

          <div className="flex min-h-0 flex-1 flex-col">
            {props.retainedArtifactSlot ? (
              <RetainedArtifactSurface key={props.retainedArtifactSlot.scope} active={artifactSurfaceVisible}>
                {props.retainedArtifactSlot.content}
              </RetainedArtifactSurface>
            ) : null}
            <div className={artifactSurfaceVisible ? "hidden" : "flex min-h-0 flex-1 flex-col"} hidden={artifactSurfaceVisible} inert={artifactSurfaceVisible}>
          {isMobile && narrowPane === "panel" && sidePanelOpen ? (
            <div
              id="narrow-session-pane-panel"
              role="tabpanel"
              aria-labelledby="narrow-session-tab-panel"
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-dls-surface"
            >
              {sidePanelContent}
            </div>
          ) : (
          <ResizablePanelGroup
            id={`narrow-session-pane-${narrowPane}`}
            role={showNarrowPaneSwitcher ? "tabpanel" : undefined}
            aria-labelledby={showNarrowPaneSwitcher ? `narrow-session-tab-${narrowPane}` : undefined}
            orientation="vertical"
            className="min-h-0 flex-1 overflow-hidden"
          >
            <ResizablePanel minSize="180px" className="min-h-0">
            <div className="relative h-full min-w-0 overflow-hidden bg-dls-surface mac:bg-dls-surface/85">
              <SessionFloatingLayer />
              {props.primarySlot && !props.retainedArtifactSlot?.active ? (
                <div className="h-full overflow-y-auto" data-workspace-primary-slot>
                  <OpenTargetProvider sessionId={props.selectedSessionId ?? undefined} onOpenTarget={openTargetFromPrimarySlot}>
                    {props.primarySlot}
                  </OpenTargetProvider>
                </div>
              ) : null}
              {hasMainContentTakeover ? props.mainContentTakeover : null}
              {showStartupSkeleton ? (
                <PublicPart path="session.fallback.startup" active={layoutActive} value={{}}>
                  <div className="px-6 py-14" role="status" aria-live="polite" data-testid="session-startup-skeleton">
                    <div className="mx-auto max-w-2xl space-y-6">
                      <div className="space-y-2">
                        <div className="h-4 w-32 animate-pulse rounded-full bg-dls-hover/80" />
                        <div className="h-3 w-64 animate-pulse rounded-full bg-dls-hover/60" />
                      </div>
                      <div className="space-y-3">
                        {STARTUP_SKELETON_ROWS.map((row) => (
                          <div key={row.id} className="rounded-2xl border border-dls-border bg-dls-hover/40 p-4">
                            <div
                              className="mb-3 h-3 animate-pulse rounded-full bg-dls-hover/80"
                              style={{ width: row.titleWidth }}
                            />
                            <div className="space-y-2">
                              <div className="h-2.5 animate-pulse rounded-full bg-dls-hover/70" />
                              <div
                                className="h-2.5 animate-pulse rounded-full bg-dls-hover/60"
                                style={{ width: row.bodyWidth }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </PublicPart>
              ) : null}

              {!hasMainContentTakeover && showDelayedSessionLoadingState ? (
                <div className="px-6 py-16">
                  <div
                    className="mx-auto flex max-w-[320px] flex-col items-center gap-3 text-center"
                    role="status"
                    aria-live="polite"
                  >
                    <OwDotTicker size="md" />
                    <PublicPart path="session.fallback.loading" active={layoutActive} value={{ label: t("session.loading_detail"), delayed: true }}>
                      {({ label }) => <div className="text-[12px] leading-5 text-dls-secondary">
                        {label}
                      </div>}
                    </PublicPart>
                  </div>
                </div>
              ) : null}

              {!props.primarySlot && !hasMainContentTakeover && !showDelayedSessionLoadingState && canRenderReactSurface ? (
                <div className="flex h-full min-h-0 flex-col">
                  <WorkbenchPanelGroup
                    owner={props.surface?.draftScope ? JSON.stringify([
                      props.surface.draftScope, reactSessionBaseUrl, props.runtimeWorkspaceId,
                    ]) : null}
                    primaryVisible={!isMobile || narrowPane === "chat"}
                    preserveReplacementLayout={parentSideChatsEnabled}
                    sidePaneIds={canRenderSplitSurface ? visibleSidePanes.map(sideChatPanelId) : []}
                  >
                    {!isMobile || narrowPane === "chat" ? (
                      <ResizablePanel
                        id={PRIMARY_PANEL_ID}
                        minSize={isMobile ? "0px" : "320px"}
                        className="min-h-0 min-w-0"
                        data-workbench-pane="primary"
                        data-workbench-workspace-id={props.selectedWorkspaceId}
                        data-workbench-pane-focused={activeWorkbenchPane === "primary" ? "true" : undefined}
                        onPointerDown={() => focusWorkbenchPane("primary")}
                        onFocusCapture={() => focusWorkbenchPane("primary")}
                      >
                      <div className="flex h-full min-h-0 flex-col">
                        {!parentSideChatsEnabled && canRenderSplitSurface && workbenchPrimary ? (
                          <WorkbenchPaneHeader
                            pane="primary"
                            layoutActive={layoutActive}
                            session={workbenchPrimary}
                            workspaceTitle={workbenchPrimary.workspaceTitle ?? workspaceName}
                            showWorkspace={crossWorkspaceSplit}
                            focused={activeWorkbenchPane === "primary"}
                            onFocus={() => focusWorkbenchPane("primary")}
                            onClose={closePrimaryWorkbenchPane}
                          />
                        ) : null}
                        <div className="min-h-0 flex-1" ref={setPrimaryChatElement}>
                          {props.onStartSideChatWithQuote ? (
                            <SelectionSideChat
                              key={props.selectedSessionId}
                              scope={primaryChatElement}
                              onStart={props.onStartSideChatWithQuote}
                              onAdd={currentSessionArchive?.archived ? undefined : (text) => {
                                const id = props.selectedSessionId;
                                if (!id) return;
                                const composer = useComposerStateStore.getState();
                                composer.setDraft(id, appendQuoteToDraft(getComposerDraft(composer, id), text));
                                focusPaneComposerSoon("primary");
                              }}
                            />
                          ) : null}
                          <SessionSurface
                            {...props.surface!}
                            computerFiles={fileService}
                            client={props.openworkServerClient}
                            sandboxBackend={props.selectedWorkspaceDisplay.sandboxBackend}
                            environmentClient={props.environmentClient}
                            workspaceId={props.runtimeWorkspaceId!}
                            sessionId={props.selectedSessionId!}
                            archived={archivedInWorkspace(props.selectedWorkspaceId, props.selectedSessionId)}
                            onRestoreSession={async () => { await props.onArchiveSession?.(props.selectedSessionId!, false, props.selectedWorkspaceId!); }}
                            isControlTarget={activeWorkbenchPane === "primary"}
                            chatPane={canRenderSplitSurface ? "primary" : undefined}
                            opencodeBaseUrl={reactSessionBaseUrl}
                            openworkToken={reactSessionToken}
                            todos={props.todos}
                            activePermission={props.activePermission}
                            activePermissionSourceTitle={props.activePermissionSourceTitle}
                            permissionReplyBusy={props.permissionReplyBusy}
                            respondPermission={props.respondPermission}
                            activeQuestion={props.activeQuestion}
                            questionReplyBusy={props.questionReplyBusy}
                            respondQuestion={props.respondQuestion}
                            safeStringify={props.safeStringify}
                            onOpenTarget={props.surface?.onOpenTarget ?? openTarget}
                            onMarkdownDelivery={officeVisualReview && !sidePanelOpen && !splitSession ? presentMarkdownDelivery : undefined}
                            sessionTitle={sessionTitleForId(props.sidebar.workspaceSessionGroups, props.selectedSessionId!, props.selectedWorkspaceId!)}
                            parentSessionTitle={parentSessionLink?.title}
                            onReturnToParent={parentSessionLink ? returnFromChild : undefined}
                            onOpenSubagentSession={openSubagentSession}
                            onOpenRemoteTask={props.onOpenRemoteTask}
                          />
                        </div>
                      </div>
                      </ResizablePanel>
                    ) : null}
                    {canRenderSplitSurface ? visibleSidePanes.map(renderSideChatPane) : null}
                  </WorkbenchPanelGroup>
                </div>
              ) : null}

              {!props.primarySlot && !hasMainContentTakeover && !showDelayedSessionLoadingState && !canRenderReactSurface && !showStartupSkeleton ? (
                <div className={cn("mx-auto max-w-[800px] px-6 max-lg:h-full max-lg:min-h-0 max-lg:w-full max-lg:px-0 max-lg:pt-0", showWorkspaceSetupEmptyState ? "pt-20" : "pt-10", projectPage && "lg:h-full lg:overflow-y-auto")}>
                  {props.notFoundMessage ? (
                    <div className="px-6 py-16 text-center">
                      <div className="mx-auto max-w-md rounded-2xl border border-dls-border bg-dls-card px-5 py-6 shadow-[var(--dls-card-shadow)]">
                        <PublicPart path="session.fallback.notFound" active={!hasMainContentTakeover} value={{ label: "Workspace or session not found" }}>
                          {({ label }) => <h3 className="text-base font-medium text-dls-text">{label}</h3>}
                        </PublicPart>
                        <p className="mt-2 text-sm leading-6 text-dls-secondary">{props.notFoundMessage}</p>
                      </div>
                    </div>
                  ) : showWorkspaceSetupEmptyState ? (
                    <SessionEmptyHero
                      key={props.newTaskComposer?.draftOwnerKey}
                      onLibraryStart={props.onLibraryStart}
                      connectedAppSuggestions={props.connectedAppSuggestions}
                      providerCount={providerCount}
                      busy={props.chatFirstBusy}
                      onRunTask={(prompt, attachments, handoff) => props.onChatFirstTask?.(prompt, attachments, handoff)}
                      onOpenProviderAuth={props.onOpenProviderAuth}
                      composer={props.newTaskComposer}
                      onOpenCloudChat={props.onOpenCloudChat}
                    />
                  ) : showSelectedWorkspaceError ? (
                    <div className="px-6 py-16">
                      <PublicPart path="session.fallback.workspaceError" active={!hasMainContentTakeover} value={{}}>
                        <TaskRecovery title={selectedWorkspaceErrorTitle}
                          technicalDetails={selectedWorkspaceErrorMessage}
                          onRetry={() => void Promise.resolve(props.sidebar.onRetryWorkspace(props.selectedWorkspaceId))} />
                      </PublicPart>
                    </div>
                  ) : props.selectedSessionId ? (
                    <PublicPart path="session.fallback.loading" active={layoutActive} value={{ label: t("session.loading_detail"), delayed: false }}>
                      {({ label }) => <div className="px-6 py-16 text-center text-sm text-dls-secondary">
                        {label}
                      </div>}
                    </PublicPart>
                  ) : (
                    <div ref={props.startupComposerRef} className={cn("flex flex-1 items-center justify-center max-lg:h-full max-lg:min-h-0", projectPage ? "lg:pt-2 lg:pb-8" : "lg:pt-[max(2rem,16dvh)] lg:pb-16")}>
                      <SessionEmptyHero
                        busy={Boolean(props.startupComposerRef)}
                        onLibraryStart={props.onLibraryStart}
                        connectedAppSuggestions={props.connectedAppSuggestions}
                        key={props.newTaskComposer?.draftOwnerKey}
                        project={projectPage && { ...projectPage, restore: props.onArchiveSession && !props.archiveDisabledReason
                          ? (id) => { void props.onArchiveSession?.(id, false, props.selectedWorkspaceId); } : undefined }}
                        providerCount={providerCount}
                        onRunTask={(prompt, attachments, handoff) =>
                          props.sidebar.onCreateTaskWithPrompt?.(props.selectedWorkspaceId, prompt, attachments, handoff)
                        }
                        onOpenProviderAuth={props.onOpenProviderAuth}
                        composer={props.newTaskComposer}
                        onOpenCloudChat={props.onOpenCloudChat}
                      />
                    </div>
                  )}
                </div>
              ) : null}
            </div>
            </ResizablePanel>
            {props.terminalOpen && !isMobile ? (
              <>
                <ResizableHandle />
                <ResizablePanel defaultSize="280px" minSize="160px" maxSize="55%" className="min-h-0">
                  <TerminalDock
                    workspaceRoot={props.selectedWorkspaceRoot}
                    onClose={() => props.onTerminalOpenChange?.(false)}
                  />
                </ResizablePanel>
              </>
            ) : null}
          </ResizablePanelGroup>
          )}
            </div>
          </div>

              </main>
              </div>
            </ResizablePanel>
              {sidePanelOpen && !isMobile ? (
              <>
                <ResizableHandle withHandle aria-label="Resize side panel" className={cn("hidden bg-transparent transition-colors hover:bg-border focus-visible:bg-border lg:flex [&>div]:opacity-0 [&>div]:transition-opacity hover:[&>div]:opacity-100 focus-visible:[&>div]:opacity-100", flatPanes && "lg:w-0")} />
                <ResizablePanel
                  panelRef={browserPanelRef}
                  defaultSize={`${extensionSidePane
                    ? personBrowserPanelWidth(browserPanelDefaultWidth, panelGroupRef.current?.clientWidth ?? window.innerWidth)
                    : activeSidePanel === "extensions" ? Math.max(browserPanelDefaultWidth, 480) : browserPanelDefaultWidth}px`}
                  minSize={!extensionSidePane && activeSidePanel === "extensions" ? "420px" : "320px"}
                  maxSize="70%"
                  className={cn("min-h-0 overflow-hidden lg:flex lg:flex-col", !flatPanes && "pl-2")}
                >
                  <div className={cn("flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden", flatPanes ? null : "rounded-[14px] border border-border bg-dls-surface shadow-[0_8px_24px_rgba(15,23,42,0.06)] dark:shadow-[0_10px_30px_rgba(0,0,0,0.45)] mac:bg-dls-surface/85 mac:backdrop-blur-2xl mac:backdrop-saturate-150")}>
                    {sidePanelContent}
                  </div>
                </ResizablePanel>
              </>
            ) : null}
          </ResizablePanelGroup>
          </SessionFrame>
          </div>
          <BrowserPresentationSurfaces sessionId={sidePanelSessionKey} controller={browserPresentation} />
          {props.developerMode && !canRenderReactSurface ? <SessionDebugPanel
            client={props.openworkServerClient} workspaceId={props.runtimeWorkspaceId ?? ""} workspaceRoot={props.selectedWorkspaceRoot}
            opencodeBaseUrl={reactSessionBaseUrl} openworkToken={reactSessionToken} thread={null}
            workspace={{ name: workspaceName, startupPhase: props.startupPhase, providersConnected: props.providerConnectedIds.length, mcpConnected: props.mcpConnectedCount }}
          /> : null}
          </FloatingSlotProvider>
          </DebugRailProvider>
        </SidebarInset>
        </AppFrame>
      </SidebarProvider>

      {props.providerAuthModal ? <ProviderAuthModal {...props.providerAuthModal} /> : null}

      {props.onRenameSession ? (
        <RenameSessionModal
          open={renameOpen}
          title={renameTitle}
          busy={renameBusy}
          canSave={renameTitle.trim().length > 0 && renameTitle.trim() !== sessionActionTitle.trim()}
          onClose={() => {
            if (!renameBusy) setRenameOpen(false);
          }}
          onSave={() => void submitRename()}
          onTitleChange={setRenameTitle}
        />
      ) : null}

      {props.onDeleteSession && deleteBlockedBySideChats && deleteOpen ? (
        <ConfirmModal open title={t("session_management.delete_parent_with_side_chats_title", { title: sessionActionTitle })}
          message={t("session_management.delete_parent_with_side_chats")}
          confirmLabel={t("session_management.archive_instead")} cancelLabel={t("common.cancel")}
          confirmDisabled={!props.onArchiveSession || Boolean(props.archiveDisabledReason)}
          onConfirm={() => {
            if (!sessionActionTarget || !props.onArchiveSession || props.archiveDisabledReason) return;
            setDeleteOpen(false);
            void props.onArchiveSession(sessionActionTarget.sessionId, true, sessionActionTarget.workspaceId);
          }} onCancel={() => setDeleteOpen(false)} />
      ) : props.onDeleteSession ? (
        <ConfirmModal
          open={deleteOpen}
          title={t("session.delete_session_title")}
          message={
            sessionActionTitle.trim()
              ? t("session.delete_named_session_message", { title: sessionActionTitle.trim() })
              : t("session.delete_session_generic")
          }
          confirmLabel={deleteBusy ? t("session.deleting") : t("session.delete")}
          cancelLabel={t("common.cancel")}
          variant="danger"
          onConfirm={() => void confirmDelete()}
          onCancel={() => {
            if (!deleteBusy) setDeleteOpen(false);
          }}
        />
      ) : null}

      <Dialog open={createGroupOpen} onOpenChange={(open) => { if (!open) setCreateGroupOpen(false); }}>
        <DialogContent className="sm:max-w-lg">
          <PublicPart path="projects.group.create" value={{ kind: groupKind }}>
            <GroupCreationContent
              kind={groupKind}
              name={createGroupLabel}
              onChange={setCreateGroupLabel}
              onSave={(name) => {
                if (createGroupWorkspaceId) useSessionManagementStore.getState().createGroup(createGroupWorkspaceId, name);
                setCreateGroupOpen(false);
              }}
            />
          </PublicPart>
        </DialogContent>
      </Dialog>


    </div>
    </PanelSessionProvider>
    </SessionReferenceProvider>
    </ComputerHeaderProvider>
  );
}
