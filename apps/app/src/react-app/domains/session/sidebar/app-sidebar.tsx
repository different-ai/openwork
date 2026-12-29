/** @jsxImportSource react */
import { useNewTaskDraftState } from "../sync/draft-store";
import { newSessionDraftOwnerKey, newSessionDraftSlot } from "../chat/new-session-destination";
import { persistableComposerDraftText, useComposerStateStore } from "../surface/composer-state-store";
import * as React from "react";
import { useLocation, useNavigate } from "react-router";
import { usePendingConversationStore, withPendingGroupAssignments, type PendingConversation } from "../chat/pending-conversation-store";
import { workspaceSessionRoute } from "../../../shell/workspace-routes";
import { memoWithLatestHandlers } from "@/react-app/infra/latest-functions";
import { createSessionPrefetchIntent, useSessionPrefetchIntent } from "../surface/session-history";
import { hasPendingComposerAutoSend, subscribeComposerAutoSend } from "../surface/composer-auto-send";
import { getQueuedDrainState, subscribeQueuedDrain } from "../surface/queued-drain-machine";
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Blocks,
  Folder,
  Clock3,
  ChevronRight,
  FolderCog,
  FolderPlus,
  LayoutGrid,
  Layers,
  ListFilter,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Tag,
  Trash2,
  RotateCcw,
  FolderOpen,
  X,
} from "lucide-react";
import { LazyMotion, MotionContext, Reorder, domMax, m, useDragControls } from "motion/react";

import { getDisplaySessionTitle } from "../../../../app/lib/session-title";
import type { WorkspaceInfo } from "../../../../app/lib/desktop";
import { SidebarActions, SidebarBrand, SidebarNewSession, SidebarTitlebar } from "../../../shell/sidebar-chrome";
import { useUiStateStore } from "../../../shell/ui-state-store";
import type {
  WorkspaceConnectionState,
  WorkspaceSessionGroup,
} from "../../../../app/types";
import {
  getWorkspaceTaskLoadErrorDisplay,
  isWindowsPlatform,
} from "../../../../app/utils";
import { t } from "../../../../i18n";
import { useSessionExtensions } from "@/react-app/kernel/session-extensions";
import { useBrandAppName, useBrandLogoUrl } from "../../cloud/brand-theme";
import { canCreateWorkspaces } from "../../../../app/lib/workspace-creation-policy";

import {
  Sidebar,
  SidebarGroup,
  SidebarHeader,
  useSidebar,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarFooter,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSkeleton,
  SidebarMenuSubItem,
  SidebarRail,
} from "@/components/ui/sidebar";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ActionContextMenu } from "@/components/ui/action-context-menu";
import { SessionActionsDropdown, SessionStatusIndicator, SESSION_ROW_BUTTON_CLASS, OUTCOME_DOT_UNREAD, OUTCOME_DOT_NEEDS_ACTION, isSessionActivityStatus } from "./session-row-controls";
import type { MenuAction } from "@/components/ui/action-menu-model";
import { COMPACT_MENU_CONTENT_CLASS } from "./compact-menu-style";
import { buildOwnedSideChatMenuActions, buildSelectedSessionsMenuActions, buildSessionMenuActions, chatGroupMenu } from "./session-menu-actions";
import { sessionSelectionKey, useSessionSelectionStore, visibleSessionRowOrder, type SessionSelectionRef } from "./session-selection-store";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { SidebarContext, useSidebarContext } from "./app-sidebar-provider";
import { projectGroup, projectLabel, projectList, type ChatProjects, type RecentChatOptions } from "./chat-projects";
import { sectionChatKeys, type ChatSection, type GroupEntry } from "./chat-groups";
import { ChatGroupsSection, newChatGroup, RecentChatsDropZone, useChatSections } from "./chat-groups-section";
import { RemoteTaskSidebarRows } from "./remote-task-sidebar-rows";
import { AccountStatusMenu, type AccountStatusMenuProps } from "./account-status-menu";
import { ActivationCard } from "../../cloud/activation/activation-card";
import { usePlatform } from "../../../kernel/platform";
import {
  sessionNumberAriaKeyShortcut,
  sessionNumberShortcutDescription,
  sessionNumberShortcutLabel,
  sessionNumberShortcutTargetKey,
  type SessionNumberShortcutsState,
} from "../../../shell/session-number-shortcuts";
import type { SidebarContextValue } from "./app-sidebar-provider";
import {
  MAX_SESSIONS_PREVIEW,
  buildGlobalArchivedSessions,
  buildGlobalPinnedSessions,
  flattenSessionRows,
  formatSessionRelativeTime,
  getRootSessions,
  groupSessionRows,
  isActiveWorkSessionStatus,
  isNewUnreadSessionResult,
  isNeedsAttentionSessionStatus,
  isSessionArchived,
  partitionArchivedSessions,
  workspaceKindLabel,
  workspaceLabel,
} from "./utils";
import type { FlattenedSessionRow, GlobalArchivedSessionEntry, GlobalPinnedSessionEntry, SessionListItem } from "./utils";
import {
  DEFAULT_FEED_GROUP_BY,
  DEFAULT_FEED_SORT_BY,
  FEED_GROUP_BY_OPTIONS,
  FEED_SORT_BY_OPTIONS,
  useSessionManagementStore,
  usePinnedSessionIds,
  useSessionOrder,
  useWorkspaceGroups,
  type FeedGroupBy,
  type FeedSortBy,
  type SessionGroupDefinition,
  type SidebarView,
} from "./session-management-store";
import { sessionLastActivityAt, useActivityNow } from "./session-activity";
import { buildSessionFeed, feedKeyBetween, flattenVisibleFeedRows, type ChatHistoryStatus, type FeedEntry, type FeedSection, type SessionFeed, type VisibleFeedRow } from "./session-feed";
import { cn } from "@/lib/utils";
import { getSessionActivityStatusLabel, useSessionActivityStore, type SessionWaitingKind } from "../status/session-activity-store";
import { SessionDotMatrixLoader } from "./session-dot-matrix-loader";
import {
  SIDEBAR_ROW_LANE,
  SIDEBAR_HEADER_ICON_BUTTON,
  SIDEBAR_SECTION_LABEL,
  SIDEBAR_SECTION_LANE,
  SidebarDisclosureChevron,
  SidebarGlyphSlot,
  sidebarRowPaddingInlineStart,
} from "./sidebar-lanes";
import { WorkspaceAvatarPicker } from "./workspace-avatar-picker";
import { isSameWorkbenchSession, useWorkbenchStore, workbenchSessionKey, type WorkbenchSessionTab } from "../chat/workbench-store";
import { shouldHideAttachedSideChat } from "./side-chat-status";
import { hideParentSideChat, returnToParentEligibility, returnToParentMenuProps, sideChatStatus, type ParentSideChatIndex } from "./parent-side-chats";
import { SidebarDestination } from "./sidebar-destination";
import { SessionTitle } from "./session-title";
import { VirtualFeedRows } from "./virtual-feed-rows";
import { isKeyboardFocus } from "./session-title-marquee";
import { getSessionOrder } from "./session-order";
import { SessionDragScope, SessionDropZone, SessionReorderList, useDraggedSession, useSessionReorderTarget, useSessionSection, type SessionReorderMove } from "./session-reorder";

const SESSION_ROW_METADATA_CLASS = "min-w-[1.25rem] text-right text-[11px] tabular-nums text-muted-foreground/80";

const SidebarReorderContext = React.createContext<{
  isReordering: boolean;
  setIsReordering: (value: boolean) => void;
} | null>(null);

export function SidebarReorderScope({ children }: { children: React.ReactNode }) {
  const [isReordering, setIsReordering] = React.useState(false);

  return (
    <SidebarReorderContext.Provider value={{ isReordering, setIsReordering }}>
      <SessionDragScope>
        <LazyMotion features={domMax}>{children}</LazyMotion>
      </SessionDragScope>
    </SidebarReorderContext.Provider>
  );
}

function SidebarLayoutAnimationGate() {
  const reorder = React.useContext(SidebarReorderContext);
  const { visualElement } = React.useContext(MotionContext);
  if (!reorder) throw new Error("SidebarLayoutAnimationGate requires SidebarReorderScope");

  React.useLayoutEffect(() => {
    const projection: unknown = visualElement?.projection;
    if (typeof projection !== "object" || projection === null) return;
    Object.assign(projection, { isAnimationBlocked: !reorder.isReordering });
  }, [visualElement, reorder.isReordering]);

  return null;
}

function SidebarReorderItem(props: React.ComponentProps<typeof Reorder.Item>) {
  const reorder = React.useContext(SidebarReorderContext);
  const ownsGesture = React.useRef(false);
  if (!reorder) throw new Error("SidebarReorderItem requires SidebarReorderScope");

  React.useEffect(() => () => {
    if (ownsGesture.current) reorder.setIsReordering(false);
  }, [reorder.setIsReordering]);

  return (
    <Reorder.Item
      {...props}
      layout="position"
      dragElastic={0}
      onDragStart={() => {
        ownsGesture.current = true;
        reorder.setIsReordering(true);
      }}
      onDragEnd={() => {
        ownsGesture.current = false;
        reorder.setIsReordering(false);
      }}
      transformTemplate={(_latest, generated) => generated.replace(/ ?scale[XY]?\([^)]*\)/g, "")}
    />
  );
}

const sidebarAdmissionObservations = new WeakMap<object, { runStartedAt: number; observed: boolean }>();

function useSessionStarting(workspaceId: string, sessionId: string | undefined, status: string | undefined) {
  const subscribe = React.useCallback((listener: () => void) => {
    if (!sessionId) return () => {};
    const unsubscribeDrain = subscribeQueuedDrain(sessionId, listener);
    const unsubscribeAutoSend = subscribeComposerAutoSend(sessionId, listener);
    return () => {
      unsubscribeDrain();
      unsubscribeAutoSend();
    };
  }, [sessionId]);
  const getSnapshot = React.useCallback(() => {
    if (!sessionId) return false;
    const admission = getQueuedDrainState(sessionId);
    if (admission.phase.kind === "sending" || admission.phase.kind === "awaiting_observation") return admission;
    return admission.phase.kind === "ready" && hasPendingComposerAutoSend(sessionId);
  }, [sessionId]);
  const pending = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const runStartedAt = useSessionActivityStore((state) => sessionId
    ? state.recordsByWorkspaceId[workspaceId]?.[sessionId]?.runStartedAt ?? 0
    : 0);
  const admission = typeof pending === "boolean" ? undefined : pending;
  const token = admission?.attemptsByItemId;
  const previous = token ? sidebarAdmissionObservations.get(token) : undefined;
  const observed = previous?.observed === true || isActiveWorkSessionStatus(status)
    || (admission?.phase.kind === "sending" && admission.phase.busySeen)
    || (runStartedAt > 0 && (previous
      ? runStartedAt > previous.runStartedAt
      : admission?.phase.kind === "awaiting_observation" && runStartedAt >= admission.phase.admittedAt));

  React.useLayoutEffect(() => {
    if (!token) return;
    sidebarAdmissionObservations.set(token, {
      runStartedAt: previous?.runStartedAt ?? runStartedAt,
      observed: observed || sidebarAdmissionObservations.get(token)?.observed === true,
    });
  }, [token, previous?.runStartedAt, runStartedAt, observed]);

  return Boolean(pending) && !observed && (status === undefined || status === "idle");
}

function ShowMoreSessionsButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <SidebarMenuSubItem>
      <SidebarMenuSubButton
        className="h-8 text-[13px] text-muted-foreground"
        style={{ paddingInlineStart: sidebarRowPaddingInlineStart(0) }}
        onClick={onClick}
      >
        <SidebarGlyphSlot />
        <span className="truncate">{label}</span>
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  );
}

function useCanManageSession() {
  return true;
}

type SessionRowMenuProps = {
  className?: string;
  sessionId: string;
  workspaceId: string;
  sessionTitle?: string;
  workspaceTitle?: string;
  isPinned: boolean;
  isArchived: boolean;
};

type SessionMenuActionsOptions = {
  sessionId: string;
  workspaceId: string;
  sessionTitle?: string;
  workspaceTitle?: string;
  isPinned: boolean;
  isArchived: boolean;
};

function useSessionMenuActions({
  sessionId,
  workspaceId,
  sessionTitle,
  workspaceTitle,
  isPinned,
  isArchived,
}: SessionMenuActionsOptions): MenuAction[] {
  const ctx = useSidebarContext();
  const { groups, assignments } = useWorkspaceGroups(workspaceId);
  const store = useSessionManagementStore;
  const assignedGroupId = assignments[sessionId] ?? null;
  const selectedActions = useSelectedSessionsMenuActions({ workspaceId, sessionId }, groups);
  const section = useSessionSection(sessionId, workspaceId);

  const primary = useWorkbenchStore((state) => state.primary);
  const secondary = useWorkbenchStore((state) => state.secondary);
  const sessionRef = { workspaceId, sessionId };
  const isPrimary = isSameWorkbenchSession(sessionRef, primary);
  const sidePane = ctx.sideChatDisclosure?.openPanes.get(workbenchSessionKey(sessionRef))
    ?? (isSameWorkbenchSession(sessionRef, secondary) ? secondary : null);
  const paneToClose = isPrimary ? secondary : sidePane;
  const canOpenInSplit = Boolean(primary) && !isPrimary && !sidePane;
  const openInSplitView = () => {
    const tab = {
      workspaceId,
      workspaceTitle: workspaceTitle?.trim() || workspaceId,
      sessionId,
      title: sessionTitle,
    };
    const workbench = useWorkbenchStore.getState();
    if (workbench.primary) workbench.openSideChatForOwner(workbench.primary, tab);
  };
  const closeSplitView = () => {
    if (ctx.onCloseSidePane && paneToClose) ctx.onCloseSidePane(paneToClose);
    else useWorkbenchStore.getState().setSplit(null);
  };

  if (selectedActions) return selectedActions;
  const returnEligibility = ctx.parentSideChats && !isArchived
    ? ctx.returnToParentEligibilityFor?.(workspaceId, sessionId) ?? null : null;
  return buildSessionMenuActions({
    ...chatGroupMenu(ctx.chatGroups, [sessionRef]),
    onRemoveFromSection: section ? () => section.remove({ id: sessionId, workspaceId }) : undefined,
    isPinned, isArchived,
    groups, assignedGroupId,
    onTogglePin: () => {
      if (!isPinned) ctx.onPromoteSideChat?.(workspaceId, sessionId, { showUndo: false });
      store.getState().togglePin(sessionId);
    },
    startSideChatDisabledReason: ctx.sideChatCreateDisabledReason,
    onStartSideChat: ctx.parentSideChats && isPrimary && !isArchived
      ? () => ctx.onCreateSplitTaskInWorkspace(workspaceId) : undefined,
    onAssignGroup: (groupId) => {
      if (groupId) ctx.onPromoteSideChat?.(workspaceId, sessionId, { showUndo: false });
      store.getState().assignGroup(workspaceId, sessionId, groupId);
    },
    onCreateGroup: ctx.onOpenCreateGroupModal ? () => ctx.onOpenCreateGroupModal?.(workspaceId) : undefined,
    onOpenSplit: canOpenInSplit ? openInSplitView : undefined,
    onCloseSplit: paneToClose ? closeSplitView : undefined,
    ...returnToParentMenuProps(returnEligibility, ctx.onReturnSideChatToParent ? () => ctx.onReturnSideChatToParent?.(workspaceId, sessionId) : undefined),
    onRename: ctx.onOpenRenameSession ? () => ctx.onOpenRenameSession?.(sessionId, workspaceId) : undefined,
    onArchive: ctx.onArchiveSession && !ctx.archiveDisabledReason ? () => ctx.onArchiveSession?.(sessionId, !isArchived, workspaceId) : undefined,
    onDelete: ctx.onOpenDeleteSession ? () => ctx.onOpenDeleteSession?.(sessionId, workspaceId) : undefined,
  });
}

function useRowSelection(row: SessionSelectionRef): SessionSelectionRef[] | null {
  const selected = useSessionSelectionStore((state) => state.selected);
  if (selected.length < 2) return null;
  const key = sessionSelectionKey(row);
  return selected.some((ref) => sessionSelectionKey(ref) === key) ? selected : null;
}

function useSelectedSessionsMenuActions(row: SessionSelectionRef, workspaceGroups: readonly { id: string; label: string }[]): MenuAction[] | null {
  const ctx = useSidebarContext();
  const selection = useRowSelection(row);
  const pinnedIds = useSessionManagementStore((state) => state.pinnedIds);
  if (!selection) return null;
  const clear = () => useSessionSelectionStore.getState().clear();
  const archived = selection.filter((ref) => ctx.isSessionArchived(ref.workspaceId, ref.sessionId));
  const pinned = selection.filter((ref) => pinnedIds.includes(ref.sessionId));
  const sameWorkspace = selection.every((ref) => ref.workspaceId === row.workspaceId);
  const onArchiveSessions = ctx.onArchiveSessions;
  return buildSelectedSessionsMenuActions({
    ...chatGroupMenu(ctx.chatGroups, selection),
    count: selection.length,
    archivedCount: archived.length,
    pinnedCount: pinned.length,
    onArchive: onArchiveSessions && !ctx.archiveDisabledReason ? (archive) => {
      const changing = selection.filter((ref) => ctx.isSessionArchived(ref.workspaceId, ref.sessionId) !== archive);
      clear();
      onArchiveSessions(changing, archive);
    } : undefined,
    onPin: (pin) => {
      const store = useSessionManagementStore.getState();
      for (const ref of selection) {
        if (store.pinnedIds.includes(ref.sessionId) === pin) continue;
        if (pin) ctx.onPromoteSideChat?.(ref.workspaceId, ref.sessionId);
        store.togglePin(ref.sessionId);
      }
      clear();
    },
    group: sameWorkspace ? {
      groups: workspaceGroups,
      onAssignGroup: (groupId) => {
        const store = useSessionManagementStore.getState();
        for (const ref of selection) {
          if (groupId) ctx.onPromoteSideChat?.(ref.workspaceId, ref.sessionId);
          store.assignGroup(ref.workspaceId, ref.sessionId, groupId);
        }
        clear();
      },
    } : undefined,
    onClear: clear,
  });
}

function SessionSelectionBar() {
  const ctx = useSidebarContext();
  const selected = useSessionSelectionStore((state) => state.selected);
  if (selected.length < 2) return null;
  const count = selected.length;
  const clear = () => useSessionSelectionStore.getState().clear();
  const unarchived = selected.filter((ref) => !ctx.isSessionArchived(ref.workspaceId, ref.sessionId));
  const archive = unarchived.length > 0;
  const changing = archive ? unarchived : selected;
  const onArchiveSessions = ctx.onArchiveSessions;
  const canArchive = Boolean(onArchiveSessions) && !ctx.archiveDisabledReason;
  const archiveLabel = archive
    ? t("session_management.archive_sessions", { count: changing.length })
    : t("session_management.unarchive_sessions", { count: changing.length });
  return (
    <div
      data-session-selection-bar
      role="toolbar"
      aria-label={t("session_management.sessions_selected", { count })}
      className={cn("flex h-9 shrink-0 items-center gap-1 border-t border-sidebar-border/60", SIDEBAR_SECTION_LANE)}
    >
      <span className="min-w-0 flex-1 truncate text-xs text-sidebar-foreground/70" aria-live="polite">
        {t("session_management.sessions_selected", { count })}
      </span>
      {ctx.chatGroups && unarchived.length === count && <Button type="button" size="icon" variant="ghost"
        className="size-7" aria-label={t("chat_groups.add")} title={t("chat_groups.add")}
        onClick={() => ctx.chatGroups?.select(selected)}><Tag className="size-3.5" /></Button>}
      {canArchive ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-session-selection-bar-archive
          className="h-7 gap-1.5 px-2 text-xs"
          onClick={() => {
            clear();
            onArchiveSessions?.(changing, archive);
          }}
        >
          {archive ? <Archive className="size-3.5" /> : <ArchiveRestore className="size-3.5" />}
          {archiveLabel}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        data-session-selection-bar-clear
        className="size-7"
        aria-label={t("session_management.clear_selection")}
        title={t("session_management.clear_selection")}
        onClick={clear}
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
}

function SessionRowMenu({ className, sessionId, workspaceId, sessionTitle, workspaceTitle, isPinned, isArchived }: SessionRowMenuProps) {
  const actions = useSessionMenuActions({ sessionId, workspaceId, sessionTitle, workspaceTitle, isPinned, isArchived });
  return <SessionActionsDropdown actions={actions} sessionId={sessionId} className={className} />;
}

type SessionContextMenuProps = {
  children: React.ReactElement;
  sessionId: string;
  workspaceId: string;
  sessionTitle?: string;
  workspaceTitle?: string;
  isPinned: boolean;
  isArchived: boolean;
};

function SessionContextMenu({
  children,
  sessionId,
  workspaceId,
  sessionTitle,
  workspaceTitle,
  isPinned,
  isArchived,
}: SessionContextMenuProps) {
  const actions = useSessionMenuActions({ sessionId, workspaceId, sessionTitle, workspaceTitle, isPinned, isArchived });
  if (!useCanManageSession()) return children;

  return (
    <ActionContextMenu actions={actions} render={children} contentClassName="w-56" />
  );
}

type WorkspaceActionsMenuProps = {
  workspace: WorkspaceInfo;
  className: string;
};

function WorkspaceActionsMenu({ workspace, className }: WorkspaceActionsMenuProps) {
  const ctx = useSidebarContext();
  const platform = usePlatform();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            className={cn("size-6", className)}
            onClick={(e) => {
              e.stopPropagation();
            }}
            aria-label={ctx.projects ? t("projects.actions") + ": " + workspaceLabel(workspace) : t("workspace_list.workspace_options")}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        }
      />
      <DropdownMenuContent align="end" side="bottom" sideOffset={4} className="w-56">
        <DropdownMenuItem onClick={() => ctx.onOpenRenameWorkspace(workspace.id)}>
          <Pencil className="size-4" />
          {t("workspace_list.edit_name")}
        </DropdownMenuItem>
        {workspace.workspaceType === "local" && platform.capabilities.revealInFileManager ? (
          <DropdownMenuItem onClick={() => ctx.onRevealWorkspace(workspace.id)}>
            <FolderOpen className="size-4" />
            {isWindowsPlatform() ? t("workspace_list.reveal_explorer") : t("workspace_list.reveal_finder")}
          </DropdownMenuItem>
        ) : null}
        {ctx.onOpenProjectSettings ? <DropdownMenuItem onClick={() => ctx.onOpenProjectSettings?.(workspace.id)}>
          <FolderCog className="size-4" />
          {t("project_settings.title")}
        </DropdownMenuItem> : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => ctx.onOpenCreateGroupModal?.(workspace.id)}>
          <FolderPlus className="size-4" />
          {ctx.projects ? t("chat_groups.new_folder") : t("session_management.new_group")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          onClick={() => ctx.onForgetWorkspace(workspace.id)}
        >
          <Trash2 className="size-4" />
          {ctx.projects ? t("projects.disconnect") : t("workspace_list.remove_workspace")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export type AppSidebarProps = {
  groupedRuns?: ReadonlyMap<string, ReadonlySet<string>>;
  hiddenRuns?: ReadonlyMap<string, ReadonlySet<string>>;
  projects?: ChatProjects;
  onNewChat?: () => void;
  onConnectFolder?: () => void;
  parentSideChatIndex?: ParentSideChatIndex;
  hiddenSessionIds?: ReadonlySet<string>;
  openSideChatPanes?: ReadonlyMap<string, WorkbenchSessionTab>;
  focusedSideChatPane?: WorkbenchSessionTab;
  sideChatStatusById?: SidebarContextValue["sideChatStatusById"];
  onOpenSideChat?: NonNullable<SidebarContextValue["sideChatDisclosure"]>["onOpen"];
  onOpenSideChatAsMain?: NonNullable<SidebarContextValue["sideChatDisclosure"]>["onOpenAsMain"];
  onPromoteSideChat?: (workspaceId: string, sessionId: string, options?: { showUndo?: boolean }) => void;
  onReturnSideChatToParent?: (workspaceId: string, sessionId: string) => void;
  onCloseSidePane?: SidebarContextValue["onCloseSidePane"];
  draftScope?: string | null;
  sessionNumberShortcuts: SessionNumberShortcutsState;
  workspaceSessionGroups: WorkspaceSessionGroup[];
  chatHistoryStatus?: ChatHistoryStatus;
  onRetryChatHistory?: () => void;
  selectedWorkspaceId: string;
  developerMode: boolean;
  selectedSessionId: string | null;
  showSessionActions?: boolean;
  sessionStatusById?: Record<string, string>;
  sideChatErrorParentIds?: ReadonlySet<string>;
  sideChatCreateDisabledReason?: string;
  sessionAttentionLabelById?: Record<string, string>;
  sessionAttentionSourceById?: Record<string, "child" | "descendant">;
  sessionAttentionKindById?: Record<string, SessionWaitingKind>;
  connectingWorkspaceId: string | null;
  workspaceConnectionStateById: Record<string, WorkspaceConnectionState>;
  newTaskDisabled: boolean;
  onSelectWorkspace: (workspaceId: string) => Promise<boolean> | boolean | void;
  onOpenSession: (workspaceId: string, sessionId: string) => void;
  onPrefetchSession?: (workspaceId: string, sessionId: string) => void | (() => void);
  onCreateTaskInWorkspace: (workspaceId: string, groupId?: string) => void;
  onCreateSplitTaskInWorkspace: (workspaceId: string) => void;
  onOpenRenameSession?: (sessionId: string, workspaceId: string) => void;
  onOpenDeleteSession?: (sessionId: string, workspaceId: string) => void;
  onArchiveSession?: (sessionId: string, archived: boolean, workspaceId: string) => void;
  onArchiveSessions?: (sessions: SessionSelectionRef[], archived: boolean) => void;
  archiveDisabledReason?: string;
  onOpenCreateGroupModal?: (workspaceId: string) => void;
  onOpenRenameWorkspace: (workspaceId: string) => void;
  onRevealWorkspace: (workspaceId: string) => void;
  onOpenProjectSettings?: (workspaceId: string, groupId?: string) => void;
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
  onStartResize?: React.PointerEventHandler<HTMLButtonElement>;
  onOpenAccountSettings?: () => void;
  onOpenExtensions: () => void;
  mobileChatActions?: React.ReactNode;
  extensionsActive?: boolean;
  status: Omit<AccountStatusMenuProps, "onOpenAccountSettings">;
};

export const AppSidebar = memoWithLatestHandlers(AppSidebarContent);

function AppSidebarContent(props: AppSidebarProps) {
  const { open, isMobile } = useSidebar();
  const extensions = useSessionExtensions();
  const expandedWorkspaceIdList = useUiStateStore((state) => state.expandedWorkspaceIds);
  const expandWorkspace = useUiStateStore((state) => state.expandWorkspace);
  const toggleWorkspaceExpanded = useUiStateStore((state) => state.toggleWorkspaceExpanded);
  const expandedWorkspaceIds = React.useMemo(
    () => new Set(expandedWorkspaceIdList),
    [expandedWorkspaceIdList],
  );
  const [previewCountByWorkspaceId, setPreviewCountByWorkspaceId] = React.useState<Record<string, number>>({});
  const previousSessionStatusRef = React.useRef<Record<string, string>>({});
  const sessionNumberShortcutByTarget = React.useMemo(
    () => new Map(props.sessionNumberShortcuts.targets.map((target) => [
      sessionNumberShortcutTargetKey(target.workspaceId, target.sessionId),
      target.digit,
    ])),
    [props.sessionNumberShortcuts.targets],
  );

  React.useEffect(() => {
    const statuses = props.sessionStatusById ?? {};
    const previous = previousSessionStatusRef.current;
    const selectedId = props.selectedSessionId;
    const store = useSessionManagementStore.getState();

    for (const [sessionId, status] of Object.entries(statuses)) {
      const prior = previous[sessionId];
      if (isActiveWorkSessionStatus(status) !== isActiveWorkSessionStatus(prior)) store.noteActivity(sessionId);
      if (isNewUnreadSessionResult(prior, status, sessionId === selectedId)) {
        store.markUnread(sessionId);
      }
    }

    if (selectedId) store.clearUnread(selectedId);
    previousSessionStatusRef.current = statuses;
  }, [props.selectedSessionId, props.sessionStatusById]);

  React.useEffect(() => {
    const id = props.selectedWorkspaceId.trim();
    if (!id) return;
    expandWorkspace(id);
  }, [props.selectedWorkspaceId, expandWorkspace]);

  const previewCount = (workspaceId: string) =>
    previewCountByWorkspaceId[workspaceId] ?? MAX_SESSIONS_PREVIEW;

  const showMoreSessions = (workspaceId: string, totalRoots: number) => {
    expandWorkspace(workspaceId);
    setPreviewCountByWorkspaceId((current) => ({
      ...current,
      [workspaceId]: Math.min((current[workspaceId] ?? MAX_SESSIONS_PREVIEW) + MAX_SESSIONS_PREVIEW, totalRoots),
    }));
  };

  const pinnedIds = useSessionManagementStore((state) => state.pinnedIds);

  const { parentSideChatIndex, hiddenSessionIds, hiddenRuns, openSideChatPanes, onOpenSideChat, onOpenSideChatAsMain } = props;
  const parentSideChatKeys = parentSideChatIndex?.keys;
  const [sideChatExpansion, setSideChatExpansion] = React.useState<ReadonlyMap<string, boolean>>(() => new Map());
  const childrenOf = React.useCallback((workspaceId: string, parentId: string) => {
    const children = parentSideChatIndex?.byWorkspace.get(workspaceId)?.childrenOf(parentId) ?? [];
    const runs = hiddenRuns?.get(workspaceId);
    return hiddenSessionIds?.size || runs?.size ? children.filter(child => !hiddenSessionIds?.has(child.id) && !runs?.has(child.id)) : children;
  }, [hiddenRuns, hiddenSessionIds, parentSideChatIndex]);
  const selectedChildOf = (workspaceId: string, parentId: string) => props.selectedWorkspaceId === workspaceId
    ? childrenOf(workspaceId, parentId).find(child => child.id === props.selectedSessionId)?.id : undefined;
  const isExpandedByDefault = (workspaceId: string, parentId: string) =>
    Boolean(selectedChildOf(workspaceId, parentId))
      || (props.selectedWorkspaceId === workspaceId && props.selectedSessionId === parentId
        && (childrenOf(workspaceId, parentId).some(child => openSideChatPanes?.has(workbenchSessionKey({ workspaceId, sessionId: child.id })))
          || Array.from(openSideChatPanes?.values() ?? []).some(pane => isSameWorkbenchSession(pane.draftDestination?.parent, { workspaceId, sessionId: parentId }))));
  const expansionKey = (workspaceId: string, parentId: string) => JSON.stringify([workspaceId, parentId, selectedChildOf(workspaceId, parentId) ?? null]);
  const isSideChatExpanded = (workspaceId: string, parentId: string) =>
    sideChatExpansion.get(expansionKey(workspaceId, parentId)) ?? isExpandedByDefault(workspaceId, parentId);
  const returnToParentEligibilityFor = React.useCallback((workspaceId: string, sessionId: string) => {
    const owned = parentSideChatIndex?.byWorkspace.get(workspaceId);
    if (!owned) return null;
    const sessions = props.workspaceSessionGroups.find((group) => group.workspace.id === workspaceId)?.sessions ?? [];
    return returnToParentEligibility(sessions, sessionId, owned);
  }, [parentSideChatIndex, props.workspaceSessionGroups]);
  const sideChatDisclosure: SidebarContextValue["sideChatDisclosure"] = parentSideChatIndex && openSideChatPanes && onOpenSideChat && onOpenSideChatAsMain ? {
    childrenOf,
    isExpanded: isSideChatExpanded,
    toggle: (workspaceId, parentId) => {
      const key = expansionKey(workspaceId, parentId);
      const expandedByDefault = isExpandedByDefault(workspaceId, parentId);
      setSideChatExpansion((current) => new Map(current).set(key, !(current.get(key) ?? expandedByDefault)));
    },
    openPanes: openSideChatPanes,
    focusedPane: props.focusedSideChatPane,
    onOpen: onOpenSideChat,
    onOpenAsMain: onOpenSideChatAsMain,
  } : undefined;

  const visibleWorkspaceGroups = React.useMemo(() => {
    const keys = parentSideChatKeys;
    if (!keys?.size) return props.workspaceSessionGroups;
    return props.workspaceSessionGroups.map((group) => ({ ...group, sessions: group.sessions.filter((session) =>
      !hideParentSideChat(keys, group.workspace.id, session.id)) }));
  }, [parentSideChatKeys, props.workspaceSessionGroups]);

  const archivedSessionKeys = React.useMemo(() => new Set(props.workspaceSessionGroups.flatMap((group) =>
    group.sessions.filter(isSessionArchived).map((session) => sessionSelectionKey({ workspaceId: group.workspace.id, sessionId: session.id })))),
  [props.workspaceSessionGroups]);
  const isSelectedSessionArchived = React.useCallback(
    (workspaceId: string, sessionId: string) => archivedSessionKeys.has(sessionSelectionKey({ workspaceId, sessionId })),
    [archivedSessionKeys],
  );

  const prefetchIntent = React.useMemo(createSessionPrefetchIntent, []);
  const contextValue: SidebarContextValue = {
    prefetchIntent,
    projects: props.projects?.active,
    chatGroups: props.projects?.chatGroups,
    draftScope: props.draftScope,
    parentSideChats: parentSideChatIndex !== undefined,
    sideChatDisclosure,
    sideChatStatusById: props.sideChatStatusById,
    onPromoteSideChat: props.onPromoteSideChat,
    onReturnSideChatToParent: props.onReturnSideChatToParent,
    returnToParentEligibilityFor,
    onCloseSidePane: props.onCloseSidePane,
    selectedWorkspaceId: props.selectedWorkspaceId,
    selectedSessionId: props.selectedSessionId,
    developerMode: props.developerMode,
    showSessionActions: props.showSessionActions,
    sessionStatusById: props.sessionStatusById,
    sideChatCreateDisabledReason: props.sideChatCreateDisabledReason,
    sessionAttentionLabelById: props.sessionAttentionLabelById,
    sessionAttentionSourceById: props.sessionAttentionSourceById,
    sessionAttentionKindById: props.sessionAttentionKindById,
    newTaskDisabled: props.newTaskDisabled,
    connectingWorkspaceId: props.connectingWorkspaceId,
    workspaceConnectionStateById: props.workspaceConnectionStateById,
    onSelectWorkspace: props.onSelectWorkspace,
    onOpenSession: props.onOpenSession,
    onPrefetchSession: props.onPrefetchSession,
    onCreateTaskInWorkspace: props.onCreateTaskInWorkspace,
    onCreateSplitTaskInWorkspace: props.onCreateSplitTaskInWorkspace,
    onOpenRenameSession: props.onOpenRenameSession,
    onOpenDeleteSession: props.onOpenDeleteSession,
    onArchiveSession: props.onArchiveSession,
    onArchiveSessions: props.onArchiveSessions,
    isSessionArchived: isSelectedSessionArchived,
    archiveDisabledReason: props.archiveDisabledReason,
    onOpenCreateGroupModal: props.onOpenCreateGroupModal,
    onOpenRenameWorkspace: props.onOpenRenameWorkspace,
    onRevealWorkspace: props.onRevealWorkspace,
    onOpenProjectSettings: props.projects?.active ? props.onOpenProjectSettings : undefined,
    onForgetWorkspace: props.onForgetWorkspace,
    expandWorkspace,
    toggleWorkspaceExpanded,
    expandedWorkspaceIds,
    sessionNumberShortcutOs: props.sessionNumberShortcuts.os,
    sessionNumberShortcutByTarget,
  };

  const brandLogoUrl = useBrandLogoUrl();
  const brandAppName = useBrandAppName();
  const pinnedSessions = React.useMemo(
    () => buildGlobalPinnedSessions(visibleWorkspaceGroups, pinnedIds),
    [pinnedIds, visibleWorkspaceGroups],
  );
  const archivedSessions = React.useMemo(
    () => buildGlobalArchivedSessions(props.workspaceSessionGroups),
    [props.workspaceSessionGroups],
  );
  const sidebarView = useSessionManagementStore((state) => state.sidebarView);
  const projects = props.projects;
  const newChatLabel = projects?.active ? t("projects.new_chat") : t("session.new_task");
  const newChatDisabled = projects?.active ? !projects.homeId : props.newTaskDisabled;
  const groupStates = useSessionManagementStore((state) => state.groupsByWorkspace);
  const sections = useChatSections(projects?.active ? projects.chatGroups?.scope : undefined,
    projects?.active ? props.workspaceSessionGroups : NO_WORKSPACES, groupStates, projects?.homeId, parentSideChatIndex);
  const filedKeys = React.useMemo(() => sectionChatKeys(sections.sections), [sections.sections]);
  const feed = useSessionFeed(props.workspaceSessionGroups, {
    filedKeys: projects?.active ? filedKeys : undefined,
    enabled: projects?.active || sidebarView === "feed",
    recent: projects?.active,
    recentSort: projects?.recent?.sortBy,
    activityChildren: projects?.active && parentSideChatIndex ? childrenOf : undefined,
    groupedRuns: props.groupedRuns,
    hiddenRuns: projects?.active ? hiddenRuns : undefined,
    statusById: props.sessionStatusById,
    selectedSessionId: props.selectedSessionId,
    parentSideChatKeys,
    sideChatErrorParentIds: props.sideChatErrorParentIds,
  });
  const feedView = feed !== null && !projects?.active;
  const history: FeedHistory = {
    historyStatus: props.chatHistoryStatus,
    hasOtherChats: pinnedSessions.length > 0 || archivedSessions.length > 0 || filedKeys.size > 0,
    onRetryHistory: props.onRetryChatHistory,
  };

  return (
    <SidebarContext.Provider value={contextValue}>
      <Sidebar
        collapsible="offcanvas"
        className="border-e-0 group-data-[side=left]:border-e-0 mac:**:data-[sidebar=sidebar]:bg-transparent"
      >
        <SidebarTitlebar />
        <div className="flex shrink-0 items-center pr-2 titlebar-drag">
        {brandLogoUrl ? (
          <div
            data-testid="brand-logo"
            className="flex h-14 min-w-0 flex-1 items-center px-3 pb-3 pt-2 mac:pt-0"
          >
            <img
              src={brandLogoUrl}
              alt={t("session.organization_logo")}
              className="max-h-9 w-auto max-w-[min(140px,100%)] object-contain object-left"
            />
          </div>
        ) : (
          <SidebarBrand name={brandAppName} />
        )}
        {open || isMobile ? <SidebarActions onOpenSessionSearch={props.onOpenSessionSearch} /> : null}
        </div>
        <SidebarHeader className="mb-0 mt-2">
          <SidebarMenu>
            <SidebarNewSession label={newChatLabel} disabled={newChatDisabled} onCreate={() => projects?.active ? props.onNewChat?.() : props.onCreateTaskInWorkspace(props.selectedWorkspaceId)} />
            {props.onOpenDashboard ? (
              <SidebarDestination
                active={props.dashboardActive === true}
                icon={Blocks}
                label={props.dashboardLabel ?? t("common.dashboard")}
                onSelect={props.onOpenDashboard}
              />
            ) : null}
            {props.onOpenAutomations ? (
              <SidebarDestination
                active={props.automationsActive === true}
                icon={Clock3}
                label={t("common.automations")}
                description={props.automationNotice}
                labelContent={(
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="truncate">{t("common.automations")}</span>
                    {props.automationNotice ? (
                      <span
                        aria-hidden="true"
                        data-automations-attention-indicator
                        className="ml-auto size-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: OUTCOME_DOT_NEEDS_ACTION }}
                      />
                    ) : props.automationsNeedAttention ? (
                      <AlertTriangle
                        data-automations-attention-indicator
                        className="ml-auto size-3.5 shrink-0 text-warning"
                        aria-label={t("session.an_automation_needs_attention")}
                      />
                    ) : null}
                  </span>
                )}
                onSelect={props.onOpenAutomations}
              />
            ) : null}
            <SidebarDestination
              active={props.extensionsActive === true}
              icon={LayoutGrid}
              label={t("settings.tab_extensions")}
              onSelect={props.onOpenExtensions}
            />
            {props.mobileChatActions}
          </SidebarMenu>
        </SidebarHeader>
        <SidebarReorderScope>
          <m.div
            layoutScroll
            onScrollCapture={prefetchIntent.scroll}
            onWheelCapture={prefetchIntent.scroll}
            onDragStartCapture={() => prefetchIntent.cancel()}
            data-slot="sidebar-content"
            data-sidebar="content"
            data-session-number-modifier-held={props.sessionNumberShortcuts.modifierHeld ? "true" : undefined}
            className="no-scrollbar flex min-h-0 flex-1 flex-col gap-0 overflow-x-hidden overflow-y-auto [overflow-anchor:none] [--radius:var(--radius-md)] group-data-[collapsible=icon]:overflow-hidden"
          >
            <SidebarLayoutAnimationGate />
            {pinnedSessions.length > 0 ? (
              <GlobalPinnedSessions entries={pinnedSessions} />
            ) : null}
            <extensions.SidebarSection />
            {projects?.active && feed ? <ProjectsList key={projects.chatGroups?.scope} groups={props.workspaceSessionGroups} projects={projects}
              feed={feed} history={history} sections={sections} filedKeys={filedKeys} archived={archivedSessions} create={props.onOpenCreateWorkspace} connect={props.onConnectFolder} /> : (
            <div className={cn("group/workspaces-header flex h-6 shrink-0 items-center mt-4", SIDEBAR_SECTION_LANE)}>
              <SidebarViewSwitch
                view={feedView ? "feed" : "workspaces"}
                onChange={(view) => useSessionManagementStore.getState().setSidebarView(view)}
              />
              {feedView ? (
                <div className="ml-auto flex items-center gap-0.5">
                  <FeedOrderMenu />
                  <button
                    type="button"
                    data-sidebar-feed-new-task
                    className={SIDEBAR_HEADER_ICON_BUTTON}
                    disabled={props.newTaskDisabled}
                    onClick={() => props.onCreateTaskInWorkspace(props.selectedWorkspaceId)}
                    aria-label={t("session.new_task")}
                    title={t("session.new_task")}
                  >
                    <Plus className="size-3.5" />
                  </button>
                </div>
              ) : canCreateWorkspaces() ? (
                <button
                  type="button"
                  className={cn("ml-auto", SIDEBAR_HEADER_ICON_BUTTON)}
                  onClick={props.onOpenCreateWorkspace}
                  aria-label={t("workspace_list.add_workspace")}
                  title={t("workspace_list.add_workspace")}
                >
                  <Plus className="size-3.5" />
                </button>
              ) : null}
            </div>)}
            {projects?.active ? null : feed ? <SessionFeedList feed={feed} {...history} /> : <Reorder.Group
              as="div"
              axis="y"
              values={props.workspaceSessionGroups.map((group) => group.workspace.id)}
              onReorder={(workspaceIds) => props.onReorderWorkspaces?.(workspaceIds)}
              className="flex flex-col gap-0.5"
            >
              {visibleWorkspaceGroups.map((group, index) => (
                <WorkspaceReorderItem
                  key={group.workspace.id}
                  group={group}
                  className={cn(index === 0 && "mac:pt-0")}
                  previewCount={previewCount(group.workspace.id)}
                  showMoreSessions={showMoreSessions}
                />
              ))}
            </Reorder.Group>}
            {!feedView && !projects?.active && archivedSessions.length > 0 ? (
              <GlobalArchivedSessions entries={archivedSessions} />
            ) : null}
          </m.div>
          {projects?.offer && <ProjectsOffer projects={projects} groups={props.workspaceSessionGroups} />}
          {feed && feedView ? <FeedShelfDock feed={feed} archived={archivedSessions} groups={props.workspaceSessionGroups} /> : null}
          <SessionSelectionBar />
        </SidebarReorderScope>

        <SidebarFooter className="border-t border-sidebar-border/60 p-1.5 pe-0">
          <ActivationCard
            onOpenExtensions={props.onOpenExtensions}
            onOpenArtifacts={props.onOpenDashboard}
            onOpenAutomations={props.onOpenAutomations}
          />
          <AccountStatusMenu {...props.status} onOpenAccountSettings={props.onOpenAccountSettings} />
        </SidebarFooter>

        <SidebarRail
          style={{ cursor: "col-resize" }}
          aria-label={props.onStartResize ? t("session.resize_workspace_column") : undefined}
          title={props.onStartResize ? t("session.resize_workspace_column") : undefined}
          onClick={props.onStartResize ? (event) => {
            event.preventDefault();
          } : undefined}
          onPointerDown={props.onStartResize}
        />
      </Sidebar>
    </SidebarContext.Provider>
  );
}

function ProjectsOffer({ projects, groups }: { projects: ChatProjects; groups: WorkspaceSessionGroup[] }) {
  const folders = groups.filter(({ workspace }) => !workspace.chatHome);
  const states = useSessionManagementStore(state => state.groupsByWorkspace);
  const [preview, setPreview] = React.useState(false);
  return (
    <div className="mx-3 my-2 rounded-xl border border-sidebar-border p-3 text-xs">
      <p className="font-medium">{t("projects.try")}</p>
      <p className="mt-1 leading-4 text-muted-foreground">{t("projects.description")}</p>
      <div className="mt-2 flex flex-wrap gap-1">
        <Button size="xs" className="px-2" onClick={() => setPreview(true)}>{t("projects.preview")}</Button>
        <Button size="xs" className="px-1" variant="ghost" onClick={() => void projects.switchLayout(false)}>{t("projects.later")}</Button>
      </div>
      <Dialog open={preview} onOpenChange={setPreview}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{t("projects.confirm")}</DialogTitle></DialogHeader>
          <div className="grid gap-3 text-sm text-muted-foreground">
            <p>{t("projects.keep")}</p>
            {folders.length > 0 && <ul className="grid max-h-32 gap-1 overflow-y-auto">
              {folders.map(({ workspace }) => <li key={workspace.id} className="flex min-w-0 items-center gap-2">
                <Folder className="size-4 shrink-0" />
                <span className="truncate text-foreground">{workspaceLabel(workspace)}</span>
                <span className="max-w-[50%] truncate text-xs">{states[workspace.id]?.groups.map(group => group.label).join(", ")}</span>
              </li>)}
            </ul>}
            <p>{t("projects.location")}</p>
            <p>{t("projects.rollback")}</p>
          </div>
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" disabled={projects.busy} onClick={() => void projects.switchLayout(false)} />}>{t("projects.keep_classic")}</DialogClose>
            <Button disabled={projects.busy} onClick={() => void projects.switchLayout(true)}>{t("projects.switch")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const NO_WORKSPACES: WorkspaceSessionGroup[] = [];

function ProjectsList({ groups, projects, feed, history, sections, filedKeys, archived, create, connect }: {
  groups: WorkspaceSessionGroup[];
  projects: ChatProjects;
  feed: SessionFeed;
  history: FeedHistory;
  sections: ReturnType<typeof useChatSections>;
  filedKeys: ReadonlySet<string>;
  archived: GlobalArchivedSessionEntry[];
  create: () => void;
  connect?: () => void;
}) {
  const states = useSessionManagementStore(state => state.groupsByWorkspace);
  const [editor, setEditor] = React.useState<ChatSection | GroupEntry | null>(null);
  const [search, setSearch] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [showArchived, setShowArchived] = React.useState(false);
  const { home, rows } = projectList(groups, states, projects.homeId);
  const term = search ? query.trim().toLowerCase() : "";
  const items = rows.filter(row => row.label.toLowerCase().includes(term));
  return <>
    <SidebarGroup data-projects className="pb-0 pt-4">
      <div className="flex h-6 items-center gap-1 pe-2 ps-3">
        <button type="button" className={cn(SIDEBAR_SECTION_LABEL, "me-auto hover:text-foreground")} aria-expanded={search}
          onClick={() => { setSearch(!search); setQuery(""); }}>{t("projects.title")}</button>
        {connect && <button type="button" className={SIDEBAR_HEADER_ICON_BUTTON} onClick={connect}
          aria-label={t("projects.folder")} title={t("projects.folder")}><FolderPlus className="size-3.5" /></button>}
        <button type="button" className={SIDEBAR_HEADER_ICON_BUTTON} onClick={() => { setSearch(false); create(); }}
          disabled={!home} aria-label={t("projects.new_project")} title={t("projects.new_project")}><Plus className="size-3.5" /></button>
      </div>
      {search && <Input autoFocus className="my-1 h-8" value={query} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => { if (event.key === "Escape") setSearch(false); }}
        placeholder={t("projects.find")} aria-label={t("projects.find")} />}
      <SidebarMenu>
        {!rows.length && home && !term && <SidebarMenuItem>
          <SidebarMenuButton onClick={create} className="ps-3 text-muted-foreground"><Plus />{t("projects.new_project")}</SidebarMenuButton>
        </SidebarMenuItem>}
        {items.map(({ key, workspace, group, showChatsOnly }) => <ProjectItem key={key} workspace={workspace} group={group} showChatsOnly={showChatsOnly} />)}
      </SidebarMenu>
      {!items.length && term && <p role="status" className="px-3 py-1 text-xs text-muted-foreground">{t("session.palette_no_matches")}</p>}
      {!home && <p role="status" className="px-3 py-1 text-xs text-muted-foreground">{t("projects.missing_home")}</p>}
      {projects.chatGroups && <ChatGroupsSection controls={projects.chatGroups} index={sections}
        editor={editor} setEditor={setEditor} entries={feed.filed}
        renderChat={entry => <FeedSessionRow entry={entry} subtitle="" />}
        renderSideChat={chat => chat.parentId ? <SideChatSubRow session={chat.session} workspaceId={chat.workspaceId}
          parentId={chat.parentId} workspaceName={chat.project} /> : null}
        renderActions={(source, close) =>
          <SessionGroupActions workspaceId={source.workspaceId} group={source.group} projectName={source.name}
            groups={states[source.workspaceId]?.groups ?? []} onComplete={close} />} />}
    </SidebarGroup>
    {showArchived ? <ArchivedChats entries={archived} history={history} homeId={projects.homeId} close={() => setShowArchived(false)} />
      : <RecentChatsDropZone index={sections} filed={filedKeys}>
        <SidebarGroup className="pb-0 pt-4">
          <div className="flex h-6 items-center justify-between pe-2 ps-3">
            <h2 className={SIDEBAR_SECTION_LABEL}>{t("projects.recent")}</h2>
            {projects.recent && projects.chatGroups && <RecentChatMenu options={projects.recent} create={() => setEditor(newChatGroup())}
              openArchived={() => setShowArchived(true)} />}
          </div>
          <SidebarMenuSub className="pb-0.5 empty:hidden">
            {groups.map(({ workspace }) => <React.Fragment key={workspace.id}>
              <NewSessionDraftRow workspaceId={workspace.id} />
              {states[workspace.id]?.groups.map(group => <NewSessionDraftRow key={group.id} workspaceId={workspace.id} group={group} />)}
            </React.Fragment>)}
          </SidebarMenuSub>
        </SidebarGroup>
        <SessionFeedList feed={feed} {...history} />
      </RecentChatsDropZone>}
  </>;
}

function ArchivedChats({ entries, history: { historyStatus = "ready", onRetryHistory }, homeId, close }: {
  entries: GlobalArchivedSessionEntry[];
  history: FeedHistory;
  homeId?: string;
  close: () => void;
}) {
  const states = useSessionManagementStore(state => state.groupsByWorkspace);
  const [query, setQuery] = React.useState("");
  const term = query.trim().toLowerCase();
  const rows = React.useMemo(() => flattenVisibleFeedRows(entries.filter(({ group: { workspace }, session }) => {
    if (session.parentID?.trim()) return false;
    const state = states[workspace.id];
    const project = projectLabel(workspace.id, homeId, workspaceLabel(workspace), state, projectGroup(state, undefined, session.id));
    return (getDisplaySessionTitle(session.title) + " " + project).toLowerCase().includes(term);
  })), [entries, homeId, states, term]);
  return <SidebarGroup data-archived-chats className="pb-2 pt-4">
    <div className="flex h-6 items-center justify-between pe-2 ps-3">
      <h2 className={SIDEBAR_SECTION_LABEL}>{t("recent.archived")}</h2>
      <button type="button" className={SIDEBAR_HEADER_ICON_BUTTON} onClick={close}
        aria-label={t("recent.close_archived")} title={t("recent.close_archived")}><X className="size-3.5" /></button>
    </div>
    <Input type="search" autoFocus className="my-1 h-8" value={query} onChange={event => setQuery(event.target.value)}
      onKeyDown={event => { if (event.key === "Escape") close(); }}
      placeholder={t("recent.find_archived")} aria-label={t("recent.find_archived")} />
    {rows.length ? <SidebarMenu><SidebarMenuItem><FeedRows rows={rows} /></SidebarMenuItem></SidebarMenu>
      : historyStatus !== "ready" ? <EmptySessionFeed status={historyStatus} hasOtherChats onRetry={onRetryHistory} />
      : <p role="status" className="px-3 py-1.5 text-xs text-muted-foreground">{term ? t("session.palette_no_matches") : t("recent.no_archived")}</p>}
  </SidebarGroup>;
}

function ProjectItem({ workspace, group, showChatsOnly }: {
  workspace: WorkspaceSessionGroup["workspace"];
  group?: SessionGroupDefinition;
  showChatsOnly: boolean;
}) {
  const ctx = useSidebarContext();
  const groups = useSessionManagementStore(store => store.groupsByWorkspace[workspace.id]?.groups);
  const location = useLocation();
  const label = group?.label ?? workspaceLabel(workspace);
  const draft = useNewSessionDraft(workspace.id, group?.id);
  const selected = ctx.selectedWorkspaceId === workspace.id && !ctx.selectedSessionId
    && location.pathname.endsWith("/session")
    && (new URLSearchParams(location.search).get("draftGroup") || undefined) === group?.id;
  return <SidebarMenuItem className={cn("group/separator flex items-center rounded-md pe-2 hover:bg-sidebar-accent focus-within:bg-sidebar-accent has-data-popup-open:bg-sidebar-accent", selected && "bg-sidebar-accent")}>
    <SidebarMenuButton className="min-w-0 flex-1 ps-3 text-[13px] bg-transparent!" isActive={selected}
      title={group ? label : workspace.path} onClick={() => ctx.onCreateTaskInWorkspace(workspace.id, group?.id)}>
      <Layers className="size-4 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {showChatsOnly && <span className="truncate text-xs text-muted-foreground">{t("projects.chats_only")}</span>}
      {draft.hasDraft && <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60" aria-label={t("workspace_list.new_task_draft")} title={t("workspace_list.new_task_draft")} />}
    </SidebarMenuButton>
    {group ? <SessionGroupActions workspaceId={workspace.id} group={group} groups={groups ?? []} />
      : <WorkspaceActionsMenu workspace={workspace} className="bg-transparent! text-muted-foreground opacity-0 group-hover/separator:opacity-100 group-focus-within/separator:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100" />}
  </SidebarMenuItem>;
}

function GlobalPinnedSessions({ entries }: { entries: GlobalPinnedSessionEntry[] }) {
  const { projects } = useSidebarContext();
  const pinnedIds = useSessionManagementStore(state => state.pinnedIds);
  return (
    <SidebarGroup data-global-pinned-sessions className="pb-0 pt-4">
      <SidebarGroupContent>
        <div className={cn("flex h-6 items-center pe-2", projects ? "ps-3" : "ps-2.5")}>
          <span className={SIDEBAR_SECTION_LABEL}>{t("session_management.pinned")}</span>
        </div>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuSub>
              <SessionReorderList
                sessionIds={entries.map(entry => entry.session.id)}
                orderIds={pinnedIds}
                onReorder={ids => useSessionManagementStore.getState().reorderPins(ids)}
              >
                {entries.map((entry) => (
                  <SessionMenuItem
                    key={`${entry.group.workspace.id}:${entry.session.id}`}
                    session={entry.session}
                    workspaceId={entry.group.workspace.id}
                    isPinned
                    draggable
                    workspaceName={workspaceLabel(entry.group.workspace)}
                  />
                ))}
              </SessionReorderList>
            </SidebarMenuSub>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

const SIDEBAR_VIEWS: SidebarView[] = ["workspaces", "feed"];


function SidebarViewSwitch({ view, onChange }: { view: SidebarView; onChange: (view: SidebarView) => void }) {
  return (
    <div role="tablist" aria-label={t("workspace_list.sidebar_view")} className="-ms-1.5 flex items-center gap-0.5">
      {SIDEBAR_VIEWS.map((option) => (
        <button
          key={option}
          type="button"
          role="tab"
          aria-selected={view === option}
          data-sidebar-view={option}
          className={cn(
            "rounded-md px-1.5 py-0.5 text-[11px] transition-colors",
            view === option
              ? "bg-sidebar-accent font-medium text-sidebar-foreground"
              : "font-light text-muted-foreground hover:text-sidebar-foreground",
          )}
          onClick={() => onChange(option)}
        >
          {option === "feed" ? t("workspace_list.feed") : t("workspace_list.title")}
        </button>
      ))}
    </div>
  );
}

const FEED_SECTION_LABEL: Record<Exclude<FeedSection, "all">, () => string> = {
  scheduled: () => t("recent.scheduled"),
  today: () => t("workspace_list.feed_today"),
  yesterday: () => t("workspace_list.feed_yesterday"),
  earlier: () => t("workspace_list.feed_earlier"),
  active: () => t("workspace_list.feed_active"),
  inactive: () => t("workspace_list.feed_inactive"),
};

const FEED_GROUP_BY_LABEL: Record<FeedGroupBy, () => string> = {
  day: () => t("workspace_list.feed_group_day"),
  activity: () => t("workspace_list.feed_group_activity"),
  none: () => t("workspace_list.feed_group_none"),
};

const FEED_SORT_BY_LABEL: Record<FeedSortBy, () => string> = {
  activity: () => t("workspace_list.feed_sort_activity"),
  created: () => t("workspace_list.feed_sort_created"),
};

function RecentChatMenu({ options, create, openArchived }: { options: NonNullable<ChatProjects["recent"]>; create: () => void; openArchived: () => void }) {
  const trigger = React.useRef<HTMLButtonElement>(null);
  const choice = <T extends string,>(label: string, value: T, labels: Record<T, string>, change: (next: T) => void) => (
    <DropdownMenuGroup>
      <DropdownMenuLabel className="px-2 py-1 font-medium">{label}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={value} onValueChange={change} aria-label={label}>
        {Object.entries<string>(labels).map(([key, text]) => (
          <DropdownMenuRadioItem key={key} value={key} closeOnClick className="min-h-8 rounded-lg py-1 ps-2 text-sm font-normal">
            {text}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuGroup>
  );
  return <DropdownMenu modal={false} onOpenChange={(open, details) => {
    if (!open && details.reason === "escape-key") trigger.current?.focus({ preventScroll: true });
  }}>
    <DropdownMenuTrigger ref={trigger} render={<button type="button" className={SIDEBAR_HEADER_ICON_BUTTON} data-recent-chat-options
      aria-label={t("recent.options")} title={t("recent.options")}><ListFilter className="size-3.5" /></button>} />
    <DropdownMenuContent side="inline-end" align="start" sideOffset={24}
      className={cn(COMPACT_MENU_CONTENT_CLASS, "w-max max-w-(--available-width)")}>
      <DropdownMenuItem className="text-foreground!" onClick={create}><Plus />{t("chat_groups.new")}</DropdownMenuItem>
      <DropdownMenuItem className="text-foreground!" onClick={openArchived}><Archive />{t("recent.archived")}</DropdownMenuItem>
      <DropdownMenuSeparator />
      {choice(t("workspace_list.feed_sort_by"), options.sortBy, {
        activity: t("recent.activity"), created: t("recent.created"), name: t("recent.name"),
      }, sortBy => options.update({ sortBy }))}
      <DropdownMenuSeparator />
      {choice(t("recent.scheduled"), options.scheduled, {
        shown: t("recent.shown"), grouped: t("recent.grouped"), hidden: t("recent.hidden"),
      }, scheduled => options.update({ scheduled }))}
    </DropdownMenuContent>
  </DropdownMenu>;
}

function FeedOrderMenu() {
  const groupBy = useSessionManagementStore((state) => state.feedGroupBy);
  const sortBy = useSessionManagementStore((state) => state.feedSortBy);
  const isDefault = groupBy === DEFAULT_FEED_GROUP_BY && sortBy === DEFAULT_FEED_SORT_BY;
  const choice = (label: string, value: string) => (
    <>
      <span className="flex-1">{label}</span>
      <span className="font-normal text-muted-foreground">{value}</span>
    </>
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            data-sidebar-feed-order
            className={cn(SIDEBAR_HEADER_ICON_BUTTON, !isDefault && "text-foreground")}
            aria-label={t("workspace_list.feed_group_and_sort")}
            title={t("workspace_list.feed_group_and_sort")}
          >
            <ListFilter className="size-3.5" />
          </button>
        }
      />
      <DropdownMenuContent align="end" side="bottom" sideOffset={4} className="w-56">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{choice(t("workspace_list.feed_group_by"), FEED_GROUP_BY_LABEL[groupBy]())}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              value={groupBy}
              onValueChange={(value: FeedGroupBy) => useSessionManagementStore.getState().setFeedGroupBy(value)}
            >
              {FEED_GROUP_BY_OPTIONS.map((option) => (
                <DropdownMenuRadioItem key={option} value={option} data-feed-group-by={option}>
                  {FEED_GROUP_BY_LABEL[option]()}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{choice(t("workspace_list.feed_sort_by"), FEED_SORT_BY_LABEL[sortBy]())}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              value={sortBy}
              onValueChange={(value: FeedSortBy) => useSessionManagementStore.getState().setFeedSortBy(value)}
            >
              {FEED_SORT_BY_OPTIONS.map((option) => (
                <DropdownMenuRadioItem key={option} value={option} data-feed-sort-by={option}>
                  {FEED_SORT_BY_LABEL[option]()}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={isDefault}
          onClick={() => {
            const store = useSessionManagementStore.getState();
            store.setFeedGroupBy(DEFAULT_FEED_GROUP_BY);
            store.setFeedSortBy(DEFAULT_FEED_SORT_BY);
          }}
        >
          {t("workspace_list.feed_order_reset")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function useSessionFeed(groups: WorkspaceSessionGroup[], { enabled, filedKeys, recent, recentSort, activityChildren, groupedRuns, hiddenRuns, statusById, selectedSessionId, parentSideChatKeys, sideChatErrorParentIds }: {
  filedKeys?: ReadonlySet<string>;
  recent?: boolean;
  recentSort?: RecentChatOptions["sortBy"];
  activityChildren?: (workspaceId: string, parentId: string) => readonly SessionListItem[];
  groupedRuns?: ReadonlyMap<string, ReadonlySet<string>>;
  hiddenRuns?: ReadonlyMap<string, ReadonlySet<string>>;
  sideChatErrorParentIds?: ReadonlySet<string>;
  parentSideChatKeys?: ReadonlySet<string>;
  enabled: boolean;
  statusById: Record<string, string> | undefined;
  selectedSessionId: string | null;
}): SessionFeed | null {
  const sideChats = useWorkbenchStore((state) => state.sideChats);
  const attachedSideChatKeys = React.useMemo(() => new Set(Object.values(sideChats).flat().map(workbenchSessionKey)), [sideChats]);
  const pinnedIdList = useSessionManagementStore((state) => state.pinnedIds);
  const unreadIdList = useSessionManagementStore((state) => state.unreadIds);
  const workedAtById = useSessionManagementStore((state) => state.workedAtById);
  const placementById = useSessionManagementStore((state) => state.feedPlacementById);
  const groupsByWorkspace = useSessionManagementStore((state) => state.groupsByWorkspace);
  const feedFolders = useSessionManagementStore((state) => state.feedFolders);
  const groupBy = useSessionManagementStore((state) => state.feedGroupBy);
  const sortBy = useSessionManagementStore((state) => state.feedSortBy);
  const now = useActivityNow();
  return React.useMemo(() => !enabled ? null : buildSessionFeed(groups, {
    feedFolders: recent ? [] : feedFolders,
    groupsByWorkspace,
    groupBy: recent ? "none" : groupBy,
    sortBy: recent ? recentSort ?? "activity" : sortBy,
    activityChildren,
    groupedRuns,
    hiddenRuns,
    pinnedIds: new Set(pinnedIdList),
    filedKeys,
    attachedSideChatKeys,
    parentSideChatKeys,
    sideChatErrorParentIds,
    selectedSessionId,
    unreadIds: new Set(unreadIdList),
    workedAtById,
    placementById: recent ? {} : placementById,
    statusById,
    now,
  }), [activityChildren, attachedSideChatKeys, enabled, filedKeys, recent, recentSort, groupedRuns, hiddenRuns, feedFolders, groupBy, groups, groupsByWorkspace, now, parentSideChatKeys, pinnedIdList, placementById, selectedSessionId, sideChatErrorParentIds, sortBy, statusById, unreadIdList, workedAtById]);
}

function useFeedSubtitle() {
  const groupsByWorkspace = useSessionManagementStore((state) => state.groupsByWorkspace);
  return React.useCallback(({ group, session }: FeedEntry) => {
    const workspace = workspaceLabel(group.workspace);
    const state = groupsByWorkspace[group.workspace.id];
    const groupId = state?.assignments[session.id];
    const groupLabel = groupId ? state?.groups.find((candidate) => candidate.id === groupId)?.label : undefined;
    return groupLabel ? `${workspace} · ${groupLabel}` : workspace;
  }, [groupsByWorkspace]);
}

function FeedSessionRow({ entry, subtitle, draggable = false, virtualized = false }: {
  entry: FeedEntry;
  subtitle: string;
  draggable?: boolean;
  virtualized?: boolean;
}) {
  return (
    <SessionMenuItem
      session={entry.session}
      workspaceId={entry.group.workspace.id}
      workspaceName={workspaceLabel(entry.group.workspace)}
      feedRow={{ title: entry.rowTitle, subtitle, virtualized }}
      draggable={draggable}
    />
  );
}

function FeedRows({ rows, draggable }: { rows: readonly VisibleFeedRow[]; draggable?: boolean }) {
  const { projects } = useSidebarContext();
  const subtitleFor = useFeedSubtitle();
  return (
    <VirtualFeedRows key={projects ? "recent" : "feed"} rows={rows} measureRows={projects}>
      {(row) => row.kind === "session" ? (
        <FeedSessionRow entry={row.entry} subtitle={projects ? "" : subtitleFor(row.entry)} draggable={draggable} virtualized />
      ) : (
        <SideChatSubRow session={row.session} workspaceId={row.parent.group.workspace.id} parentId={row.parent.session.id}
          workspaceName={workspaceLabel(row.parent.group.workspace)} />
      )}
    </VirtualFeedRows>
  );
}

function EmptySessionFeed({ status, hasOtherChats, onRetry }: {
  status: ChatHistoryStatus;
  hasOtherChats: boolean;
  onRetry?: () => void;
}) {
  const { projects } = useSidebarContext();
  if (status === "loading") return (
    <div role="status" aria-label={t("workspace_list.loading_chats")} data-chat-history-loading className="px-3 py-1">
      <SidebarMenuSkeleton />
      <SidebarMenuSkeleton />
      <SidebarMenuSkeleton />
    </div>
  );
  if (status === "failed") return (
    <div role="alert" data-chat-history-failed className="flex flex-wrap items-center gap-x-2 px-5 py-3 text-xs text-muted-foreground">
      <span>{t("workspace_list.chats_load_failed")}</span>
      {onRetry ? <Button type="button" variant="link" size="xs" className="px-0" onClick={onRetry}>{t("common.retry")}</Button> : null}
    </div>
  );
  if (projects && hasOtherChats) return null;
  return <p className="px-5 py-3 text-xs text-muted-foreground">{projects ? t("projects.empty") : t("workspace_list.feed_empty")}</p>;
}

type FeedHistory = {
  historyStatus?: ChatHistoryStatus;
  hasOtherChats?: boolean;
  onRetryHistory?: () => void;
};

export function SessionFeedList({ feed, historyStatus = "ready", hasOtherChats = false, onRetryHistory }: FeedHistory & { feed: SessionFeed }) {
  const { sideChatDisclosure, projects } = useSidebarContext();
  const visibleSections = React.useMemo(() => feed.sections.map(({ section, entries }) => ({
    section,
    rows: flattenVisibleFeedRows(entries, sideChatDisclosure ? (workspaceId, parentId) =>
      sideChatDisclosure.isExpanded(workspaceId, parentId) ? sideChatDisclosure.childrenOf(workspaceId, parentId) : [] : undefined),
  })), [feed.sections, sideChatDisclosure]);
  const orderIds = React.useMemo(
    () => feed.sections.flatMap(({ entries }) => entries.map((entry) => entry.session.id)),
    [feed.sections],
  );
  const onReorder = React.useCallback((_ids: string[], move: SessionReorderMove) => {
    const section = feed.sections.find(({ entries }) => entries.some((entry) => entry.session.id === move.targetId));
    if (!section) return;
    const ids = section.entries.map((entry) => entry.session.id).filter((id) => id !== move.sourceId);
    const index = ids.indexOf(move.targetId) + (move.after ? 1 : 0);
    const keyOf = (id: string | undefined) => id === undefined ? undefined : feed.sortKeyById.get(id);
    useSessionManagementStore.getState().placeInFeed(move.sourceId, feedKeyBetween(keyOf(ids[index - 1]), keyOf(ids[index])));
  }, [feed.sections, feed.sortKeyById]);

  const section = (key: string, label: string | null, rows: ReturnType<typeof flattenVisibleFeedRows>) => {
    const list = <FeedRows rows={rows} draggable={!projects && feed.reorderable} />;
    if (key === "scheduled") return (
      <SidebarGroup key={key} data-sidebar-feed-section={key} className="pb-0 pt-2">
        <Collapsible defaultOpen className="group/scheduled">
          <CollapsibleTrigger className={cn(SIDEBAR_SECTION_LABEL, "flex h-6 items-center gap-1 ps-3 hover:text-foreground")}>
            {label}
            <ChevronRight className="size-3.5 transition-transform group-data-open/scheduled:rotate-90" />
          </CollapsibleTrigger>
          <CollapsibleContent><SidebarMenu><SidebarMenuItem>{list}</SidebarMenuItem></SidebarMenu></CollapsibleContent>
        </Collapsible>
      </SidebarGroup>
    );
    return (
      <SidebarGroup key={key} data-sidebar-feed-section={key} className={projects ? "py-0" : "pb-0 pt-2"}>
        <SidebarGroupContent>
          {label ? (
            <div className="flex h-6 items-center gap-1.5 pe-2 ps-3">
              <span className={SIDEBAR_SECTION_LABEL}>{label}</span>
            </div>
          ) : null}
          <SidebarMenu>
            <SidebarMenuItem>
              {!projects && feed.reorderable ? (
                <SessionReorderList sessionIds={orderIds} orderIds={orderIds} onReorder={onReorder}>
                  {list}
                </SessionReorderList>
              ) : list}
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>
    );
  };

  return (
    <div data-sidebar-feed className="flex flex-col pb-2">
      {visibleSections.map(({ section: key, rows }) => section(key, key === "all" ? null : FEED_SECTION_LABEL[key](), rows))}
      {feed.sections.length === 0 ? (
        <EmptySessionFeed status={historyStatus} hasOtherChats={hasOtherChats} onRetry={onRetryHistory} />
      ) : null}
    </div>
  );
}

function FeedShelfDock({ feed, archived, groups }: {
  feed: SessionFeed;
  archived: GlobalArchivedSessionEntry[];
  groups: WorkspaceSessionGroup[];
}) {
  const subtitleFor = useFeedSubtitle();
  const [openShelf, setOpenShelf] = React.useState<string | null>(null);
  if (feed.folders.length === 0 && archived.length === 0) return null;
  const workspaceNames = new Map(groups.map((group) => [group.workspace.id, workspaceLabel(group.workspace)]));
  const shelfProps = (shelf: string) => ({
    shelf,
    subtitleFor,
    expanded: openShelf === shelf,
    onExpandedChange: (open: boolean) => setOpenShelf(open ? shelf : null),
  });

  return (
    <div data-feed-shelves className="flex shrink-0 flex-col gap-1 border-t border-sidebar-border/60 py-2">
      {feed.folders.map((folder) => (
        <GroupDropZone key={`${folder.workspaceId}:${folder.groupId}`} groupId={folder.groupId} workspaceId={folder.workspaceId}>
          <FeedShelf
            {...shelfProps(`folder:${folder.workspaceId}:${folder.groupId}`)}
            icon={<Folder className="size-3.5 text-muted-foreground" />}
            label={folder.label}
            detail={workspaceNames.get(folder.workspaceId)}
            attention={folder.attention}
            entries={folder.entries}
            action={(
              <button
                type="button"
                className="hidden size-5 items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-foreground group-hover/separator:flex"
                aria-label={t("session_management.unpin_from_feed")}
                title={t("session_management.unpin_from_feed")}
                onClick={(event) => {
                  event.stopPropagation();
                  useSessionManagementStore.getState().toggleFeedFolder(folder.workspaceId, folder.groupId);
                }}
              >
                <PinOff className="size-3.5" />
              </button>
            )}
          />
        </GroupDropZone>
      ))}
      {archived.length > 0 ? (
        <FeedShelf
          {...shelfProps("archived")}
          icon={<Archive className="size-3.5 text-muted-foreground" />}
          label={t("session_management.archived_label")}
          entries={archived}
        />
      ) : null}
    </div>
  );
}

function FeedShelf({ shelf, icon, label, detail, attention = null, action, entries, subtitleFor, expanded, onExpandedChange }: {
  shelf: string;
  icon: React.ReactNode;
  label: string;
  detail?: string;
  attention?: "needs-you" | "unread" | null;
  action?: React.ReactNode;
  entries: FeedEntry[];
  subtitleFor: (entry: FeedEntry) => string;
  expanded: boolean;
  onExpandedChange: (open: boolean) => void;
}) {
  return (
    <SidebarGroup data-feed-shelf={shelf} className="py-0">
      <SidebarGroupContent>
        <Collapsible open={expanded} onOpenChange={onExpandedChange} className="group/shelf">
          <CollapsibleTrigger
            render={
              <button
                type="button"
                className={cn("group/separator flex h-6 w-full cursor-pointer items-center gap-2 pe-2 rounded-md transition-colors hover:bg-sidebar-accent/50", SIDEBAR_ROW_LANE)}
              >
                <SidebarGlyphSlot>{icon}</SidebarGlyphSlot>
                <span className={cn("min-w-0 truncate", SIDEBAR_SECTION_LABEL)}>{label}</span>
                {detail ? <span className="min-w-0 shrink truncate text-[11px] text-muted-foreground/60">{detail}</span> : null}
                <span className="text-[11px] tabular-nums text-muted-foreground/70">{entries.length}</span>
                {attention ? (
                  <span
                    className="size-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: attention === "needs-you" ? OUTCOME_DOT_NEEDS_ACTION : OUTCOME_DOT_UNREAD }}
                    aria-label={attention === "needs-you" ? t("workspace_list.session_needs_attention") : t("workspace_list.session_unread")}
                  />
                ) : null}
                <span className="ml-auto flex items-center">
                  {action}
                  <ChevronRight className="size-3.5 text-muted-foreground transition-transform duration-200 group-data-open/shelf:rotate-90" />
                </span>
              </button>
            }
          />
          <CollapsibleContent>
            <div data-feed-shelf-rows className="no-scrollbar max-h-37 overflow-x-hidden overflow-y-auto overscroll-contain">
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuSub>
                    {entries.map((entry) => (
                      <FeedSessionRow key={`${entry.group.workspace.id}:${entry.session.id}`} entry={entry} subtitle={subtitleFor(entry)} />
                    ))}
                  </SidebarMenuSub>
                </SidebarMenuItem>
              </SidebarMenu>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

function GlobalArchivedSessions({ entries }: { entries: GlobalArchivedSessionEntry[] }) {
  const [expanded, setExpanded] = React.useState(false);

  return (
    <SidebarGroup data-global-archived-sessions className="mt-4 pb-1 pt-0">
      <SidebarGroupContent>
        <Collapsible open={expanded} onOpenChange={setExpanded} className="group/archived">
          <CollapsibleTrigger
            render={
              <button
                type="button"
                className={cn("group/separator flex h-6 w-full cursor-pointer items-center gap-2 pe-2 rounded-md transition-colors hover:bg-sidebar-accent/50", SIDEBAR_ROW_LANE)}
              >
                <SidebarGlyphSlot>
                  <Archive className="size-3.5 text-muted-foreground" />
                </SidebarGlyphSlot>
                <span className={SIDEBAR_SECTION_LABEL}>
                  {t("session_management.archived_label")}
                </span>
                <span className="text-[11px] tabular-nums text-muted-foreground/70">{entries.length}</span>
                <ChevronRight className="ml-auto size-3.5 text-muted-foreground transition-transform duration-200 group-data-open/archived:rotate-90" />
              </button>
            }
          />
          <CollapsibleContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuSub>
                  {entries.map((entry) => (
                    <GlobalArchivedSessionItem
                      key={`${entry.group.workspace.id}:${entry.session.id}`}
                      group={entry.group}
                      session={entry.session}
                    />
                  ))}
                </SidebarMenuSub>
              </SidebarMenuItem>
            </SidebarMenu>
          </CollapsibleContent>
        </Collapsible>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

function GlobalArchivedSessionItem({ group, session }: GlobalArchivedSessionEntry) {
  const pinnedIds = usePinnedSessionIds();

  return (
    <SessionMenuItem
      session={session}
      workspaceId={group.workspace.id}
      isPinned={pinnedIds.has(session.id)}
      workspaceName={workspaceLabel(group.workspace)}
    />
  );
}

type WorkspaceReorderItemProps = {
  className: string;
  group: WorkspaceSessionGroup;
  previewCount: number;
  showMoreSessions: (workspaceId: string, totalRoots: number) => void;
};

function WorkspaceReorderItem({
  className,
  group,
  previewCount,
  showMoreSessions,
}: WorkspaceReorderItemProps) {
  const dragControls = useDragControls();

  return (
    <SidebarReorderItem
      as="div"
      value={group.workspace.id}
      id={group.workspace.id}
      data-sidebar-workspace-id={group.workspace.id}
      dragListener={false}
      dragControls={dragControls}
      className="relative"
    >
      <WorkspaceSidebarGroup
        className={className}
        group={group}
        previewCount={previewCount}
        showMoreSessions={showMoreSessions}
        onWorkspaceTitlePointerDown={(event) => dragControls.start(event)}
      />
    </SidebarReorderItem>
  );
}

type WorkspaceHeaderProps = {
  workspace: WorkspaceInfo;
  statusLabel: string;
  isError: boolean;
  isLoading: boolean;
  onTitlePointerDown: React.PointerEventHandler<HTMLButtonElement>;
};

function WorkspaceHeader({
  workspace,
  statusLabel,
  isError,
  isLoading,
  onTitlePointerDown,
}: WorkspaceHeaderProps) {
  const ctx = useSidebarContext();
  const label = workspaceLabel(workspace);
  const [isTitleHovered, setIsTitleHovered] = React.useState(false);
  const [isTitleFocused, setIsTitleFocused] = React.useState(false);
  const titleIntent = isTitleFocused ? "focus" : isTitleHovered ? "hover" : null;

  const handleSelectWorkspace = () => {
    void Promise.resolve(ctx.onSelectWorkspace(workspace.id));
  };

  return (
    <SidebarMenuButton
      render={<div />}
      className={cn(
        "gap-2 group-hover/workspace-header:bg-sidebar-accent group-hover/workspace-header:text-sidebar-accent-foreground mac:group-hover/workspace-header:bg-black/5 dark:mac:group-hover/workspace-header:bg-white/10",
        statusLabel && "h-10",
      )}
    >
      <SidebarGlyphSlot>
        {isLoading ? (
          <SessionDotMatrixLoader label={t("workspace.loading_tasks")} />
        ) : (
          <WorkspaceAvatarPicker workspaceId={workspace.id} label={label} />
        )}
      </SidebarGlyphSlot>
      <button
        type="button"
        data-sidebar-workspace-drag-handle
        data-sidebar-workspace-title
        className="min-w-0 flex h-full flex-1 cursor-grab touch-none flex-col items-stretch justify-center border-0 bg-transparent p-0 text-left text-inherit active:cursor-grabbing pr-8 group-hover/workspace-header:pr-20 group-has-[[data-workspace-actions]:focus-within]/workspace-header:pr-20 group-has-data-popup-open/workspace-header:pr-20"
        aria-label={statusLabel ? `${label}, ${statusLabel}` : label}
        onPointerDown={onTitlePointerDown}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") setIsTitleHovered(true);
        }}
        onPointerLeave={() => setIsTitleHovered(false)}
        onFocus={(event) => setIsTitleFocused(isKeyboardFocus(event.currentTarget))}
        onBlur={() => setIsTitleFocused(false)}
        onClick={handleSelectWorkspace}
      >
        <span className="flex min-w-0 items-center">
          <SessionTitle intent={titleIntent} title={label} tooltip={label} />
        </span>
        {statusLabel ? (
          <span className={cn("block text-xs", isError ? "text-destructive" : "text-muted-foreground")}>
            {statusLabel}
          </span>
        ) : null}
      </button>
    </SidebarMenuButton>
  );
}

type WorkspaceSidebarGroupProps = {
  className: string;
  group: WorkspaceSessionGroup;
  previewCount: number;
  showMoreSessions: (workspaceId: string, totalRoots: number) => void;
  onWorkspaceTitlePointerDown: React.PointerEventHandler<HTMLButtonElement>;
};

function WorkspaceSidebarGroup({
  className,
  group,
  previewCount,
  showMoreSessions,
  onWorkspaceTitlePointerDown,
}: WorkspaceSidebarGroupProps) {
  const ctx = useSidebarContext();
  const workspace = group.workspace;
  const workspaceDraft = useNewSessionDraft(workspace.id);

  const isConnecting = ctx.connectingWorkspaceId === workspace.id;
  const connectionState: WorkspaceConnectionState = ctx.workspaceConnectionStateById[workspace.id] ?? {
    status: "idle",
    message: null,
  };
  const isConnectionActionBusy = isConnecting || connectionState.status === "connecting";
  const taskLoadError = getWorkspaceTaskLoadErrorDisplay(group.error);
  const isExpanded = ctx.expandedWorkspaceIds.has(workspace.id);
  const isSelected = ctx.selectedWorkspaceId === workspace.id;

  const statusLabel = (() => {
    if (connectionState.status === "error") return connectionState.message?.trim() || taskLoadError.message;
    if (group.status === "error") return taskLoadError.label;
    if (isConnectionActionBusy) return t("workspace_list.connecting");
    if (!ctx.developerMode) return "";
    if (isSelected) return t("workspace.selected");
    return workspaceKindLabel();
  })();

  const pinnedIdList = useSessionManagementStore((state) => state.pinnedIds);
  const pinnedIds = React.useMemo(() => new Set(pinnedIdList), [pinnedIdList]);
  const unreadIdList = useSessionManagementStore((state) => state.unreadIds);
  const unreadIds = React.useMemo(() => new Set(unreadIdList), [unreadIdList]);
  const orderIds = useSessionOrder(workspace.id);
  const fullOrderIds = React.useMemo(() => getSessionOrder(getRootSessions(group.sessions), orderIds), [group.sessions, orderIds]);
  const { groups: wsGroups, assignments } = useWorkspaceGroups(workspace.id);
  const pendingConversations = usePendingConversationStore((state) => state.conversations);
  const wsAssignments = React.useMemo(() => withPendingGroupAssignments(assignments, pendingConversations, ctx.draftScope, workspace.id),
    [assignments, pendingConversations, ctx.draftScope, workspace.id]);
  const store = useSessionManagementStore;

  const { active: activeSessions } = React.useMemo(
    () => partitionArchivedSessions(group.sessions),
    [group.sessions],
  );
  const sessionRows = React.useMemo(() => flattenSessionRows(
    group.sessions,
    wsGroups.length > 0 ? Number.MAX_SAFE_INTEGER : previewCount,
    EMPTY_PINNED_IDS,
    orderIds,
    { exclude: pinnedIds },
  ), [group.sessions, pinnedIds, orderIds, previewCount, wsGroups.length]);
  const visibleRootIds = React.useMemo(
    () => sessionRows.map((row) => row.session.id),
    [sessionRows],
  );
  const activeRootCount = React.useMemo(
    () => getRootSessions(activeSessions).filter((session) => !pinnedIds.has(session.id)).length,
    [activeSessions, pinnedIds],
  );
  const remainingRootSessions = Math.max(0, activeRootCount - previewCount);
  const showMoreLabel = remainingRootSessions > 0
    ? t("workspace_list.show_more", {
      count: Math.min(MAX_SESSIONS_PREVIEW, remainingRootSessions),
    })
    : t("workspace_list.show_more_fallback");

  return (
    <SidebarGroup className={className}>
      <SidebarGroupContent>
        <SidebarMenu>
          <Collapsible
            render={<SidebarMenuItem />}
            open={isExpanded}
            onOpenChange={() => ctx.toggleWorkspaceExpanded(workspace.id)}
            className="group/collapsible"
          >
            <div className="group/workspace-header relative max-md:hidden">
              <WorkspaceHeader
                workspace={workspace}
                statusLabel={statusLabel}
                isError={group.status === "error"}
                isLoading={isConnecting}
                onTitlePointerDown={onWorkspaceTitlePointerDown}
              />
              <div
                data-workspace-actions
                className="group/workspace-actions absolute right-8 top-1/2 z-10 flex -translate-y-1/2 items-center gap-0.5 opacity-0 pointer-events-none transition-opacity group-hover/workspace-header:opacity-100 group-hover/workspace-header:pointer-events-auto group-focus-within/workspace-actions:opacity-100 group-focus-within/workspace-actions:pointer-events-auto group-has-data-popup-open/workspace-header:opacity-100 group-has-data-popup-open/workspace-header:pointer-events-auto"
              >
                <Button
                  variant="ghost"
                  size="icon"
                  data-workspace-new-task
                  className="size-5 text-muted-foreground"
                  onClick={(e) => {
                    e.stopPropagation();
                    ctx.onCreateTaskInWorkspace(workspace.id);
                  }}
                  aria-label={`${t("session.new_task")} · ${workspaceLabel(workspace)}`}
                  title={t("session.new_task")}
                >
                  <Plus className="size-4" />
                </Button>
                <WorkspaceActionsMenu
                  workspace={workspace}
                  className="size-5 text-muted-foreground"
                />
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="absolute right-2 top-1/2 z-10 size-5 -translate-y-1/2 text-muted-foreground flex items-center justify-center group/expand-collapse-button"
                aria-label={isExpanded ? t("sidebar.collapse") : t("sidebar.expand")}
                aria-expanded={isExpanded}
                onClick={(e) => {
                  e.stopPropagation();
                  ctx.toggleWorkspaceExpanded(workspace.id);
                }}
              >
                <ChevronRight className={cn("size-4 transition-transform duration-200 text-muted-foreground group-hover/expand-collapse-button:text-foreground", isExpanded && "rotate-90")} />
              </Button>
            </div>

            <CollapsibleContent className="pt-px">
              <SidebarMenuSub>
                {group.status === "loading" && group.sessions.length === 0 ? null : activeSessions.length > 0 || ((wsGroups.length > 0 || workspaceDraft.hasDraft) && group.status !== "error") ? (
                  <>
                    {wsGroups.length > 0 ? (
                      <GroupedSessionList
                        sessionRows={sessionRows}
                        groups={wsGroups}
                        assignments={wsAssignments}
                        pinnedIds={pinnedIds}
                        workspaceId={workspace.id}
                        store={store}
                        orderIds={fullOrderIds}
                      />
                    ) : (
                      <SessionReorderList
                        sessionIds={visibleRootIds}
                        orderIds={fullOrderIds}
                        onReorder={(ids) => store.getState().reorderSessions(workspace.id, ids)}
                      >
                        <NewSessionDraftRow workspaceId={workspace.id} />
                        {sessionRows.map((row) => (
                          <SessionMenuItem
                            key={row.session.id}
                            session={row.session}
                            workspaceId={workspace.id}
                            isPinned={pinnedIds.has(row.session.id)}
                            draggable
                          />
                        ))}
                      </SessionReorderList>
                    )}
                    {wsGroups.length === 0 && activeRootCount > previewCount ? (
                      <ShowMoreSessionsButton
                        label={showMoreLabel}
                        onClick={() => showMoreSessions(workspace.id, activeRootCount)}
                      />
                    ) : null}
                  </>
                ) : group.status === "error" ? (
                  <SidebarMenuSubItem>
                    <SidebarMenuSubButton
                      aria-disabled
                      className="text-xs text-destructive"
                    >
                      <span className="truncate">{taskLoadError.message}</span>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                ) : (
                  <SidebarMenuSubItem>
                    <SidebarMenuSubButton
                      className="text-muted-foreground text-xs"
                      onClick={() => ctx.onCreateTaskInWorkspace(workspace.id)}
                      aria-disabled={ctx.newTaskDisabled}
                    >
                      <span className="truncate">
                        {t("workspace.no_tasks")}
                      </span>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                )}
                {(group.status === "loading" && group.sessions.length === 0) || (activeSessions.length === 0 && ((wsGroups.length === 0 && !workspaceDraft.hasDraft) || group.status === "error")) ? (
                  wsGroups.length > 0 ? <GroupedSessionList
                    sessionRows={[]}
                    groups={wsGroups}
                    assignments={wsAssignments}
                    pinnedIds={pinnedIds}
                    workspaceId={workspace.id}
                    store={store}
                  /> : <NewSessionDraftRow workspaceId={workspace.id} />
                ) : null}
              </SidebarMenuSub>
            </CollapsibleContent>
          </Collapsible>
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

function useNewSessionDraft(workspaceId: string, groupId?: string) {
  const ctx = useSidebarContext();
  const destination = { workspaceId, groupId };
  const persisted = useNewTaskDraftState(ctx.draftScope, workspaceId, newSessionDraftSlot(destination));
  const key = newSessionDraftOwnerKey(ctx.draftScope, destination);
  const composer = useComposerStateStore((state) => state.sessions[key]);
  const conversations = usePendingConversationStore((state) => state.conversations);
  const pending = Object.values(conversations).filter((entry) => entry.scope === ctx.draftScope && entry.destination.workspaceId === workspaceId
    && entry.destination.groupId === groupId && !entry.destination.parent && !entry.sessionId);
  const preview = persistableComposerDraftText(composer?.draft ?? persisted.snapshot?.text ?? "").trim();
  const hasSourceDraft = Boolean(composer?.draft || composer?.attachments.length || persisted.snapshot?.text);
  return { hasDraft: hasSourceDraft || pending.length > 0, hasSourceDraft, pending, preview };
}

export function NewSessionDraftRow({ workspaceId, group }: { workspaceId: string; group?: SessionGroupDefinition }) {
  const draft = useNewSessionDraft(workspaceId, group?.id);
  return <>
    {draft.pending.map((entry) => <DraftSessionRow key={entry.id} workspaceId={workspaceId} groupId={group?.id}
      title={persistableComposerDraftText(entry.submitted.draft).trim() || t("session.cmd_new_session_title")} pending={entry} />)}
    {draft.hasSourceDraft ? <DraftSessionRow workspaceId={workspaceId} groupId={group?.id} title={draft.preview || t("session.cmd_new_session_title")} /> : null}
  </>;
}

function DraftSessionRow({ workspaceId, groupId, title, pending }: { workspaceId: string; groupId?: string; title: string; pending?: PendingConversation }) {
  const ctx = useSidebarContext();
  const location = useLocation();
  const navigate = useNavigate();
  const [hovered, setHovered] = React.useState(false);
  const [focused, setFocused] = React.useState(false);
  const selected = ctx.selectedWorkspaceId === workspaceId && !ctx.selectedSessionId
    && location.pathname.endsWith("/session")
    && (new URLSearchParams(location.search).get("pendingConversation") || undefined) === pending?.id
    && (new URLSearchParams(location.search).get("draftGroup") || undefined) === groupId;
  const metadata = pending ? pending.phase === "creation-failed" ? t("session.not_sent") : "" : t("workspace_list.new_task_draft");
  return <SidebarMenuSubItem className="flex items-center" data-sidebar-draft-workspace-id={workspaceId} data-sidebar-draft-group-id={groupId ?? ""} data-sidebar-pending-conversation={pending?.id}>
    <div className="relative min-w-0 flex-1 select-none">
      <SidebarMenuSubButton
        render={<button type="button" />}
        isActive={selected}
        aria-label={metadata ? `${title}, ${metadata}` : title}
        className={cn(SESSION_ROW_BUTTON_CLASS, "w-full text-start", ctx.projects && PROJECT_CHAT_LANE)}
        style={ctx.projects ? undefined : { paddingInlineStart: sidebarRowPaddingInlineStart(0) }}
        onClick={() => {
          if (!pending) { ctx.onCreateTaskInWorkspace(workspaceId, groupId); return; }
          const query = new URLSearchParams({ pendingConversation: pending.id });
          if (groupId) query.set("draftGroup", groupId);
          navigate(`${workspaceSessionRoute(workspaceId)}?${query}`);
        }}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onFocus={(event) => setFocused(isKeyboardFocus(event.currentTarget))}
        onBlur={() => setFocused(false)}
      >
        <SidebarGlyphSlot />
        <SessionTitle intent={focused ? "focus" : hovered ? "hover" : null} title={title} tooltip={title} />
        <span className={cn("shrink-0", SESSION_ROW_METADATA_CLASS)}>{metadata}</span>
      </SidebarMenuSubButton>
    </div>
  </SidebarMenuSubItem>;
}
const EMPTY_PINNED_IDS = new Set<string>();
const UNGROUPED_GROUP_ID = "__openwork_ungrouped";

function SessionGroupActions({ group, groups, workspaceId, count, projectName, onComplete }: {
  projectName?: string;
  onComplete?: () => void;
  group: SessionGroupDefinition;
  groups: SessionGroupDefinition[];
  workspaceId: string;
  count?: number;
}) {
  const ctx = useSidebarContext();
  const actionsTrigger = React.useRef<HTMLButtonElement>(null);
  const [renameOpen, setRenameOpen] = React.useState(false);
  const [renameLabel, setRenameLabel] = React.useState(group.label);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [deleteDestination, setDeleteDestination] = React.useState(UNGROUPED_GROUP_ID);
  const pinnedToFeed = useSessionManagementStore((state) => state.feedFolders.some((folder) => folder.workspaceId === workspaceId && folder.groupId === group.id));
  const otherGroups = groups.filter((candidate) => candidate.id !== group.id);
  const trimmedRenameLabel = renameLabel.trim();
  const section = projectName !== undefined;
  const ungroupedLabel = section ? t("chat_groups.none") : ctx.projects ? t("projects.none") : t("session_management.ungrouped");
  const renameTitle = section ? t("chat_groups.rename") : ctx.projects ? t("projects.rename") : t("session_management.rename_group");
  const deleteTitle = section ? t("chat_groups.delete") : ctx.projects ? t("projects.delete") : t("session_management.delete_group");
  const deleteDestinationLabel = deleteDestination === UNGROUPED_GROUP_ID
    ? ungroupedLabel
    : otherGroups.find((candidate) => candidate.id === deleteDestination)?.label;

  React.useEffect(() => {
    if (!renameOpen) setRenameLabel(group.label);
  }, [group.label, renameOpen]);

  const saveRename = () => {
    if (!trimmedRenameLabel) return;
    useSessionManagementStore.getState().renameGroup(workspaceId, group.id, trimmedRenameLabel);
    setRenameOpen(false);
    onComplete?.();
  };

  return (
    <>
      <span data-session-group-actions={group.id} className="relative flex h-5 w-5 shrink-0 items-center justify-center">
        {!ctx.projects && <span
          data-session-group-count
          className="text-[10px] tabular-nums text-muted-foreground/70 group-hover/separator:opacity-0 group-focus-within/separator:opacity-0 group-has-data-popup-open/separator:opacity-0 pointer-coarse:opacity-0"
        >
          {count}
        </span>}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger openOnHover render={
            <Button
              ref={actionsTrigger}
              variant="ghost"
              size="icon-xs"
              className={cn("absolute inset-0 size-5 rounded text-muted-foreground opacity-0 hover:bg-sidebar-accent focus-visible:opacity-100 data-popup-open:opacity-100 group-hover/separator:opacity-100 group-focus-within/separator:opacity-100 pointer-coarse:opacity-100", ctx.projects && "bg-transparent!", section && "opacity-100")}
              aria-label={(section ? t("chat_groups.actions") : ctx.projects ? t("projects.actions") : t("session_management.group_actions")) + ": " + (section ? projectName + " / " + group.label : group.label)}
            >
              <MoreHorizontal aria-hidden="true" className="size-3.5" />
            </Button>
          } />
          <DropdownMenuContent align="end" finalFocus={() => renameOpen || deleteOpen ? false : actionsTrigger.current}>
            {!ctx.projects && <DropdownMenuItem onClick={() => useSessionManagementStore.getState().toggleFeedFolder(workspaceId, group.id)}>
              {pinnedToFeed ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
              {pinnedToFeed ? t("session_management.unpin_from_feed") : t("session_management.pin_to_feed")}
            </DropdownMenuItem>}
            <DropdownMenuItem onClick={() => { onComplete?.(); ctx.onCreateTaskInWorkspace(workspaceId, group.id); }}>
              <Plus aria-hidden="true" />
              {ctx.projects ? t("projects.new_chat") : t("session_management.new_session_in_group")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => {
              setRenameLabel(group.label);
              setRenameOpen(true);
            }}>
              <Pencil aria-hidden="true" />
              {renameTitle}
            </DropdownMenuItem>
            {ctx.onOpenProjectSettings && !section ? <DropdownMenuItem onClick={() => ctx.onOpenProjectSettings?.(workspaceId, group.id)}>
              <FolderCog aria-hidden="true" />
              {t("project_settings.title")}
            </DropdownMenuItem> : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => {
              setDeleteDestination(UNGROUPED_GROUP_ID);
              setDeleteOpen(true);
            }}>
              <Trash2 aria-hidden="true" />
              {deleteTitle}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </span>

      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent className="sm:max-w-sm" finalFocus={actionsTrigger}>
          <DialogHeader>
            <DialogTitle>{renameTitle}{section && " · " + projectName}</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            value={renameLabel}
            onChange={(event) => setRenameLabel(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
              event.preventDefault();
              saveRename();
            }}
            aria-label={section ? t("chat_groups.name") : ctx.projects ? t("projects.name") : t("session_management.group_name")}
          />
          <DialogFooter>
            <DialogClose render={<Button variant="outline" type="button" />}>
              {t("common.cancel")}
            </DialogClose>
            <Button type="button" disabled={!trimmedRenameLabel} onClick={saveRename}>
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent className="sm:max-w-sm" finalFocus={actionsTrigger}>
          <DialogHeader>
            <DialogTitle>{deleteTitle}{section && " · " + projectName}</DialogTitle>
          </DialogHeader>
          <label className="grid gap-2 text-sm font-medium">
            {t("session_management.move_sessions_to")}
            <Select
              value={deleteDestination}
              onValueChange={(value) => setDeleteDestination(value ?? UNGROUPED_GROUP_ID)}
            >
              <SelectTrigger className="w-full rounded-xl" data-destination-group-id={deleteDestination}>
                <SelectValue>{deleteDestinationLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent align="start">
                <SelectItem value={UNGROUPED_GROUP_ID}>{ungroupedLabel}</SelectItem>
                {otherGroups.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>{candidate.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" type="button" />}>
              {t("common.cancel")}
            </DialogClose>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                useSessionManagementStore.getState().removeGroup(
                  workspaceId,
                  group.id,
                  deleteDestination === UNGROUPED_GROUP_ID ? null : deleteDestination,
                );
                setDeleteOpen(false);
                onComplete?.();
              }}
            >
              {t("common.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function SessionGroupSeparator({ label, count, expanded, onToggle, group, groups, workspaceId, onTitlePointerDown }: {
  label: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
  group?: SessionGroupDefinition;
  groups?: SessionGroupDefinition[];
  workspaceId?: string;
  onTitlePointerDown?: React.PointerEventHandler<HTMLSpanElement>;
}) {
  const pressedAt = React.useRef<{ x: number; y: number } | null>(null);

  return (
    <div
      data-session-group={group?.id}
      className="group/separator flex h-8 w-full items-center gap-2 rounded-md pe-2 transition-colors hover:bg-sidebar-accent/50"
      style={{ paddingInlineStart: sidebarRowPaddingInlineStart(0) }}
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-full min-w-0 flex-1 justify-start gap-2 rounded-md border-0 p-0 text-left"
        aria-expanded={expanded}
        onPointerDown={(event) => {
          pressedAt.current = { x: event.clientX, y: event.clientY };
        }}
        onPointerCancel={() => {
          pressedAt.current = null;
        }}
        onClick={(event) => {
          const pressed = pressedAt.current;
          pressedAt.current = null;
          if (event.detail > 0 && pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 3) return;
          onToggle();
        }}
      >
        <SidebarGlyphSlot>
          <ChevronRight aria-hidden="true" className={cn("size-3.5 text-muted-foreground transition-transform duration-200", expanded && "rotate-90")} />
        </SidebarGlyphSlot>
        <span
          className={cn("min-w-0 flex-1 cursor-grab touch-none ow-fade-truncate active:cursor-grabbing", SIDEBAR_SECTION_LABEL)}
          onPointerDown={onTitlePointerDown}
        >
          {label}
        </span>
      </Button>
      {group && groups && workspaceId ? (
        <SessionGroupActions group={group} groups={groups} workspaceId={workspaceId} count={count} />
      ) : (
        <span className="ml-auto text-[10px] tabular-nums text-muted-foreground/70">{count}</span>
      )}
    </div>
  );
}

function GroupDropZone({ groupId, workspaceId, children }: {
  groupId: string | null;
  workspaceId: string;
  children: React.ReactNode;
}) {
  return (
    <SessionDropZone accepts={(session) => session.workspaceId === workspaceId}
      onDropSession={(session) => useSessionManagementStore.getState().assignGroup(workspaceId, session.id, groupId)}>
      {children}
    </SessionDropZone>
  );
}

export function GroupedSessionList({ sessionRows, groups, assignments, pinnedIds, workspaceId, store, orderIds }: {
  sessionRows: FlattenedSessionRow[];
  groups: SessionGroupDefinition[];
  assignments: Record<string, string>;
  pinnedIds: Set<string>;
  workspaceId: string;
  store: typeof useSessionManagementStore;
  orderIds?: string[];
}) {
  const [previewCountByGroup, setPreviewCountByGroup] = React.useState<Record<string, number>>({});
  const ungroupedDraft = useNewSessionDraft(workspaceId);
  const fullOrderIds = orderIds ?? sessionRows.map(row => row.session.id);
  const reorderSessions = (ids: string[]) => store.getState().reorderSessions(workspaceId, ids);

  const groupPreviewCount = (groupId: string) =>
    previewCountByGroup[groupId] ?? MAX_SESSIONS_PREVIEW;

  const showMoreInGroup = React.useCallback((groupId: string, totalCount: number) => {
    setPreviewCountByGroup((current) => ({
      ...current,
      [groupId]: Math.min(
        (current[groupId] ?? MAX_SESSIONS_PREVIEW) + MAX_SESSIONS_PREVIEW,
        totalCount,
      ),
    }));
  }, []);

  const { groupIds, rootRowsByGroup, ungroupedRows } = React.useMemo(
    () => groupSessionRows(sessionRows, groups, assignments),
    [sessionRows, groups, assignments],
  );

  const renderRow = (row: FlattenedSessionRow) => (
    <SessionMenuItem
      key={row.session.id}
      session={row.session}
      workspaceId={workspaceId}
      isPinned={pinnedIds.has(row.session.id)}
      draggable
    />
  );

  const renderGroup = (group: SessionGroupDefinition) => {
    const rows = rootRowsByGroup.get(group.id) ?? [];
    const expanded = !(store.getState().groupsByWorkspace[workspaceId]?.collapsedGroupIds ?? []).includes(group.id);
    const limit = groupPreviewCount(group.id);

    return (
      <SessionGroupSection
        key={group.id}
        group={group}
        rows={rows}
        expanded={expanded}
        workspaceId={workspaceId}
        store={store}
        renderRow={renderRow}
        previewCount={limit}
        onShowMore={() => showMoreInGroup(group.id, rows.length)}
        orderIds={fullOrderIds}
        onReorder={reorderSessions}
      />
    );
  };

  const ungroupedExpanded = !(store.getState().groupsByWorkspace[workspaceId]?.collapsedGroupIds ?? []).includes(UNGROUPED_GROUP_ID);
  const ungroupedLimit = groupPreviewCount(UNGROUPED_GROUP_ID);
  const visibleUngroupedRows = ungroupedRows.slice(0, ungroupedLimit);
  const ungroupedRemaining = Math.max(0, ungroupedRows.length - ungroupedLimit);
  const visibleUngroupedRootIds = visibleUngroupedRows.map((r) => r.session.id);

  return (
    <>
      <Reorder.Group
        as="div"
        axis="y"
        values={groupIds}
        onReorder={(ids) => store.getState().reorderGroups(workspaceId, ids)}
        className="flex flex-col gap-0.5"
      >
        {groups.map(renderGroup)}
      </Reorder.Group>
      {ungroupedRows.length > 0 || ungroupedDraft.hasDraft ? (
        <GroupDropZone groupId={null} workspaceId={workspaceId}>
          <Collapsible
            open={ungroupedExpanded}
            onOpenChange={() => store.getState().toggleGroupExpanded(workspaceId, UNGROUPED_GROUP_ID)}
          >
            <SessionGroupSeparator
              label={t("session_management.ungrouped")}
              count={ungroupedRows.length}
              expanded={ungroupedExpanded}
              onToggle={() => store.getState().toggleGroupExpanded(workspaceId, UNGROUPED_GROUP_ID)}
            />
            <CollapsibleContent>
              <SessionReorderList
                sessionIds={visibleUngroupedRootIds}
                orderIds={fullOrderIds}
                onReorder={reorderSessions}
              >
                <NewSessionDraftRow workspaceId={workspaceId} />
                {visibleUngroupedRows.map((row) => (
                  <SessionMenuItem
                    key={row.session.id}
                    session={row.session}
                    workspaceId={workspaceId}
                    isPinned={pinnedIds.has(row.session.id)}
                    draggable
                  />
                ))}
              </SessionReorderList>
              {ungroupedRemaining > 0 ? (
                <ShowMoreSessionsButton
                  label={t("workspace_list.show_more", { count: Math.min(MAX_SESSIONS_PREVIEW, ungroupedRemaining) })}
                  onClick={() => showMoreInGroup(UNGROUPED_GROUP_ID, ungroupedRows.length)}
                />
              ) : null}
            </CollapsibleContent>
          </Collapsible>
        </GroupDropZone>
      ) : null}
    </>
  );
}

function SessionGroupSection({ group, rows, expanded, workspaceId, store, renderRow, previewCount, onShowMore, orderIds, onReorder }: {
  group: SessionGroupDefinition;
  rows: FlattenedSessionRow[];
  expanded: boolean;
  workspaceId: string;
  store: typeof useSessionManagementStore;
  renderRow: (row: FlattenedSessionRow) => React.ReactNode;
  previewCount: number;
  onShowMore: () => void;
  orderIds: string[];
  onReorder: (ids: string[]) => void;
}) {
  const dragControls = useDragControls();
  const draft = useNewSessionDraft(workspaceId, group.id);
  const visibleRows = rows.slice(0, previewCount);
  const remaining = Math.max(0, rows.length - previewCount);

  return (
    <SidebarReorderItem
      as="div"
      value={group.id}
      id={group.id}
      dragListener={false}
      dragControls={dragControls}
    >
      <GroupDropZone groupId={group.id} workspaceId={workspaceId}>
        <Collapsible
          open={expanded}
          onOpenChange={() => store.getState().toggleGroupExpanded(workspaceId, group.id)}
          className="group/session-group"
        >
          <SessionGroupSeparator
            label={group.label}
            count={rows.length}
            expanded={expanded}
            onToggle={() => store.getState().toggleGroupExpanded(workspaceId, group.id)}
            group={group}
            groups={store.getState().groupsByWorkspace[workspaceId]?.groups ?? []}
            workspaceId={workspaceId}
            onTitlePointerDown={(event) => dragControls.start(event)}
          />
          <CollapsibleContent className="flex flex-col gap-0.5">
            {visibleRows.length > 0 || draft.hasDraft
              ? (
                <>
                  <SessionReorderList sessionIds={visibleRows.map(row => row.session.id)} orderIds={orderIds} onReorder={onReorder}>
                    <NewSessionDraftRow workspaceId={workspaceId} group={group} />
                    {visibleRows.map(renderRow)}
                  </SessionReorderList>
                  {remaining > 0 ? (
                    <ShowMoreSessionsButton
                      label={t("workspace_list.show_more", { count: Math.min(MAX_SESSIONS_PREVIEW, remaining) })}
                      onClick={onShowMore}
                    />
                  ) : null}
                </>
              )
              : (
                <SidebarMenuSubItem>
                  <SidebarMenuSubButton aria-disabled className="text-muted-foreground text-xs italic">
                    <span className="truncate">{t("session_management.empty_group")}</span>
                  </SidebarMenuSubButton>
                </SidebarMenuSubItem>
              )}
          </CollapsibleContent>
        </Collapsible>
      </GroupDropZone>
    </SidebarReorderItem>
  );
}

type SessionMenuItemProps = {
  session: SessionListItem;
  workspaceId: string;
  isPinned?: boolean;
  draggable?: boolean;
  workspaceName?: string;
  feedRow?: { title?: string; subtitle: string; virtualized?: boolean };
};

const PROJECT_CHAT_LANE = "ps-1.5 gap-1.5";
const PROJECT_ACTION_SPACE = "group-hover/menu-sub-item:pe-12 group-focus-within/menu-sub-item:pe-12 group-has-data-popup-open/menu-sub-item:pe-12 pointer-coarse:pe-12";

function SideChatDisclosureButton({ sessionId, count, expanded, feed, compact, onToggle }: {
  sessionId: string;
  count: number;
  expanded: boolean;
  feed: boolean;
  compact?: boolean;
  onToggle: () => void;
}) {
  const chats = count === 1 ? t("session_management.one_side_chat") : t("session_management.side_chat_count", { count });
  const label = t(expanded ? "session_management.hide_sidebar_side_chats" : "session_management.show_sidebar_side_chats", { chats });
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn(
        "absolute z-10 size-6 rounded-full transition-colors [position-anchor:--side-chat] supports-[anchor-scope:--side-chat]:end-[anchor(end)]",
        "before:pointer-events-none before:absolute before:size-4.5 before:rounded-full before:transition-colors before:duration-150 before:ease-out hover:before:bg-sidebar-foreground/5 motion-reduce:before:transition-none",
        feed && !compact ? "top-1" : "top-1/2 -translate-y-1/2",
        compact ? "end-[60px]" : feed ? "end-3" : "end-[calc(var(--session-metadata-width)+1.125rem)]",
      )}
      aria-expanded={expanded}
      aria-label={label}
      title={label}
      data-parent-side-chats-toggle={sessionId}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
    >
      <SidebarDisclosureChevron expanded={expanded} />
    </Button>
  );
}

function SideChatSubRow({ session, workspaceId, parentId, workspaceName }: {
  session: SessionListItem;
  workspaceId: string;
  parentId: string;
  workspaceName?: string;
}) {
  const ctx = useSidebarContext();
  const disclosure = ctx.sideChatDisclosure;
  const isFeed = useSessionManagementStore((state) => ctx.projects || state.sidebarView === "feed");
  const section = useSessionSection(session.id, workspaceId);
  const { dragProps, isDragging } = useSessionReorderTarget(session.id, workspaceId, false);
  if (!disclosure) return null;
  const title = getDisplaySessionTitle(session.title);
  const identity = { workspaceId, sessionId: session.id };
  const pane = ctx.selectedWorkspaceId === workspaceId && ctx.selectedSessionId === parentId
    ? disclosure.openPanes.get(workbenchSessionKey(identity)) : undefined;
  const status = sideChatStatus((ctx.sideChatStatusById ?? ctx.sessionStatusById)?.[session.id]);
  const statusLabel = status === "waiting" ? t("session_management.side_chat_status_waiting")
    : status === "working" ? t("session_management.side_chat_status_working")
    : status === "error" ? t("session_management.side_chat_status_error") : null;
  const open = () => {
    useSessionSelectionStore.getState().clear();
    useSessionManagementStore.getState().clearUnread(session.id);
    disclosure.onOpen(workspaceId, parentId, session);
  };
  const canArchive = Boolean(ctx.onArchiveSession) && !ctx.archiveDisabledReason;
  const isSelectedFullScreen = ctx.selectedWorkspaceId === workspaceId && ctx.selectedSessionId === session.id;
  const isActive = isSelectedFullScreen || isSameWorkbenchSession(disclosure.focusedPane, identity);
  const actions = buildOwnedSideChatMenuActions({
    ...chatGroupMenu(ctx.chatGroups, [identity]),
    onRemoveFromSection: section ? () => section.remove({ id: session.id, workspaceId }) : undefined,
    onCloseSidePane: pane && ctx.onCloseSidePane ? () => ctx.onCloseSidePane?.(pane) : undefined,
    onOpenAsMain: () => disclosure.onOpenAsMain({ ...identity, title, workspaceTitle: workspaceName }),
    onMoveToSidebar: ctx.onPromoteSideChat ? () => ctx.onPromoteSideChat?.(workspaceId, session.id) : undefined,
    onRename: ctx.onOpenRenameSession ? () => ctx.onOpenRenameSession?.(session.id, workspaceId) : undefined,
    onArchive: canArchive ? () => ctx.onArchiveSession?.(session.id, true, workspaceId) : undefined,
    onDelete: ctx.onOpenDeleteSession ? () => ctx.onOpenDeleteSession?.(session.id, workspaceId) : undefined,
  });
  return (
    <SidebarMenuSubItem
      {...(ctx.projects ? dragProps : {})}
      data-sidebar-side-chat-id={session.id}
      data-sidebar-side-chat-parent={parentId}
      data-open-in-split={pane ? "true" : undefined}
      className={cn("min-w-0", isDragging && "opacity-40")}
    >
      <ActionContextMenu actions={actions} contentClassName={cn("w-56", COMPACT_MENU_CONTENT_CLASS)} render={<div className="relative min-w-0" />}>
        <SidebarMenuSubButton
          render={<button type="button" />}
          size="sm"
          className={cn(
            "h-7 w-full pe-10 text-start",
            isFeed && canArchive && "pe-14",
            ctx.projects && PROJECT_CHAT_LANE,
            isFeed && "translate-x-0 rtl:translate-x-0",
            ctx.projects && "h-8 pe-3",
            isActive && "bg-black/[0.06] dark:bg-white/[0.10]",
            isActive || status === "working" || status === "waiting" ? "font-medium text-sidebar-foreground" : "text-sidebar-foreground/75",
          )}
          aria-current={isActive ? true : undefined}
          aria-label={[title, statusLabel].filter(Boolean).join(", ")}
          onClick={open}
        >
          <span aria-hidden="true" className="ms-5 flex w-4 shrink-0 items-center justify-center">
            {status === "waiting" ? <span className="size-2 rounded-full bg-warning" /> :
              status === "working" && statusLabel ? <SessionDotMatrixLoader className="size-3" label={statusLabel} /> :
              status === "error" ? <span className="size-2 rounded-full bg-destructive" /> : null}
          </span>
          <span title={title} className={cn("min-w-0 flex-1 truncate text-[12px]", ctx.projects && PROJECT_ACTION_SPACE)}>{title}</span>
        </SidebarMenuSubButton>
        {isFeed ? <FeedArchiveButton sessionId={session.id} workspaceId={workspaceId} isArchived={false} hidden={false}
          className={ctx.projects ? "bottom-1.5" : undefined} /> : null}
        <SessionActionsDropdown actions={actions} sessionId={session.id} compact
          className={cn("absolute z-10", ctx.projects ? "bottom-1.5" : "bottom-1", isFeed ? "end-3" : "end-2.5")} />
      </ActionContextMenu>
    </SidebarMenuSubItem>
  );
}

function FeedArchiveButton({ sessionId, workspaceId, isArchived, hidden, className }: { sessionId: string; workspaceId: string; isArchived: boolean; hidden: boolean; className?: string }) {
  const ctx = useSidebarContext();
  if (!ctx.onArchiveSession || ctx.archiveDisabledReason) return null;
  const label = isArchived ? t("session_management.unarchive_session") : t("session_management.archive_session");
  return (
    <Button
      variant="ghost"
      size="icon"
      data-session-row-archive
      data-testid={`session-archive-${sessionId}`}
      aria-label={label}
      title={label}
      className={cn(
        "absolute bottom-1 end-[34px] z-10 size-5 rounded text-muted-foreground opacity-0 hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 group-hover/menu-sub-item:opacity-100 group-focus-within/menu-sub-item:opacity-100 group-has-data-popup-open/menu-sub-item:opacity-100 pointer-coarse:opacity-100",
        hidden && "invisible focus-visible:visible",
        className,
      )}
      onClick={(event) => {
        event.stopPropagation();
        ctx.onArchiveSession?.(sessionId, !isArchived, workspaceId);
      }}
    >
      {isArchived ? <ArchiveRestore className="size-3.5" /> : <Archive className="size-3.5" />}
    </Button>
  );
}

function SessionNumberShortcutSlot({ digit, children, sharedWithMenu = false, className }: { digit: number | undefined; children?: React.ReactNode; sharedWithMenu?: boolean; className?: string }) {
  const ctx = useSidebarContext();
  const label = digit === undefined ? null : sessionNumberShortcutLabel(ctx.sessionNumberShortcutOs, digit);

  return (
    <span
      data-session-action-slot="number-shortcut"
      className={cn(
        "grid h-[18px] shrink-0 items-center justify-items-end",
        ctx.sessionNumberShortcutOs === "macos" ? "w-8" : "w-11",
        className,
      )}
    >
      {label === null ? children : (
        <kbd
          aria-hidden="true"
          data-session-shortcut-badge={digit}
          className={cn(
            "col-start-1 row-start-1 inline-flex h-[18px] items-center justify-center rounded-[4px] border border-sidebar-border/70 bg-sidebar-accent/80 px-1.5 font-sans text-[11px] font-medium leading-4 tracking-tight text-sidebar-foreground/60 animate-in fade-in duration-1000 ease-out motion-reduce:animate-none",
            sharedWithMenu && "group-has-data-popup-open/menu-sub-item:invisible group-has-[[data-session-row-menu]:focus-visible]/menu-sub-item:invisible group-has-[[data-session-row-archive]:focus-visible]/menu-sub-item:invisible",
          )}
        >
          {label}
        </kbd>
      )}
    </span>
  );
}


function hasModifier(event: React.PointerEvent) {
  return event.shiftKey || event.metaKey || event.ctrlKey || event.altKey;
}

export function SessionMenuItem({
  session,
  workspaceId,
  isPinned = false,
  draggable = false,
  workspaceName,
  feedRow,
}: SessionMenuItemProps) {
  const ctx = useSidebarContext();
  const attachedAsSideChat = useWorkbenchStore((state) => !ctx.parentSideChats && Object.values(state.sideChats).flat().some((chat) =>
    isSameWorkbenchSession(chat, { workspaceId, sessionId: session.id })));
  const [isTitleHovered, setIsTitleHovered] = React.useState(false);
  const [isTitleFocused, setIsTitleFocused] = React.useState(false);
  const unread = useSessionManagementStore((state) => state.unreadIds.includes(session.id));
  const isSelected = ctx.selectedSessionId === session.id;
  const displayTitle = getDisplaySessionTitle(session.title);
  const itemTitle = workspaceName ? `${displayTitle} — ${workspaceName}` : displayTitle;
  const sessionActivityStatus = ctx.sessionStatusById?.[session.id];
  const sessionAttentionLabel = ctx.sessionAttentionLabelById?.[session.id];
  const resolvedActiveWork = isActiveWorkSessionStatus(sessionActivityStatus);
  const isStarting = useSessionStarting(workspaceId, session.id, sessionActivityStatus);
  const isUnread = unread && !isSelected;
  const isArchived = isSessionArchived(session);
  const workedAt = useSessionManagementStore((state) => state.workedAtById[session.id]);
  const relativeTime = formatSessionRelativeTime(sessionLastActivityAt(session, workedAt));
  const shortcutDigit = ctx.sessionNumberShortcutByTarget.get(
    sessionNumberShortcutTargetKey(workspaceId, session.id),
  );
  const ariaKeyShortcuts = shortcutDigit === undefined
    ? undefined
    : sessionNumberAriaKeyShortcut(ctx.sessionNumberShortcutOs, shortcutDigit);

  const rowRef = { workspaceId, sessionId: session.id };
  const isMultiSelected = useSessionSelectionStore((state) => state.selected.length > 1
    && state.selected.some((ref) => ref.workspaceId === workspaceId && ref.sessionId === session.id));
  const openSession = (event: React.MouseEvent<HTMLElement>) => {
    const selection = useSessionSelectionStore.getState();
    const mode = event.shiftKey ? "range" : event.metaKey || event.ctrlKey ? "toggle" : null;
    if (mode) {
      ctx.prefetchIntent?.cancel();
      event.preventDefault();
      const root = event.currentTarget.closest("[data-sidebar=content]") ?? event.currentTarget.ownerDocument;
      const open = ctx.selectedSessionId ? { workspaceId: ctx.selectedWorkspaceId, sessionId: ctx.selectedSessionId } : null;
      selection.click({ target: rowRef, mode, order: visibleSessionRowOrder(root), open });
      return;
    }
    selection.clear();
    commitPrefetch();
    useSessionManagementStore.getState().clearUnread(session.id);
    ctx.onOpenSession(workspaceId, session.id);
  };

  const intent = ctx.prefetchIntent;
  const dragging = useDraggedSession().session !== null;
  const eligible = !isSelected && workspaceId === ctx.selectedWorkspaceId && !dragging;
  const prefetchSession = React.useCallback(() => {
    if (!eligible || useSessionSelectionStore.getState().selected.length) return;
    return ctx.onPrefetchSession?.(workspaceId, session.id);
  }, [ctx.onPrefetchSession, workspaceId, session.id, eligible]);
  const commitPrefetch = useSessionPrefetchIntent(prefetchSession, intent);

  const handlePointerEnter = (event: React.PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    setIsTitleHovered(true);
    if (eligible && !event.buttons && !hasModifier(event)) intent?.request(prefetchSession);
  };
  const handlePointerDown = (event: React.PointerEvent) => {
    if (!intent) return;
    if (!eligible || !event.isPrimary || event.button !== 0 || event.pointerType !== "mouse" || hasModifier(event)) {
      intent.cancel();
      return;
    }
    intent.request(prefetchSession, true);
  };

  const titleIntent = isTitleFocused ? "focus" : isTitleHovered ? "hover" : null;

  const { dragProps, dropPosition, isDragging } = useSessionReorderTarget(session.id, workspaceId, draggable);

  const ownState = isStarting
    ? `${displayTitle}, ${t("workspace_list.session_starting")}`
    : resolvedActiveWork && isSessionActivityStatus(sessionActivityStatus)
      ? `${displayTitle}, ${getSessionActivityStatusLabel(sessionActivityStatus)}`
      : isNeedsAttentionSessionStatus(sessionActivityStatus)
        ? `${displayTitle}, ${sessionAttentionLabel ?? t("workspace_list.session_needs_attention")}`
        : isUnread
          ? `${displayTitle}, ${t("workspace_list.session_unread")}`
          : itemTitle;
  const statusLabel = sessionActivityStatus === "error"
    ? `${displayTitle}, ${getSessionActivityStatusLabel("error")}` : ownState;
  const accessibleState = isMultiSelected ? `${statusLabel}, ${t("session_management.selected_chat")}` : statusLabel;

  const rowButtonStyle = { paddingInlineStart: sidebarRowPaddingInlineStart(0) };
  const disclosure = ctx.sideChatDisclosure;
  const children = disclosure?.childrenOf(workspaceId, session.id) ?? [];
  const hasSideChats = children.length > 0;
  const sideChatsExpanded = hasSideChats && Boolean(disclosure?.isExpanded(workspaceId, session.id));
  const sideChatFocused = sideChatsExpanded
    && children.some((child) => isSameWorkbenchSession(disclosure?.focusedPane, { workspaceId, sessionId: child.id }));
  const disclosureStyle: (React.CSSProperties & { "--session-metadata-width": string }) | undefined = hasSideChats ? {
    "--session-metadata-width": ctx.sessionNumberShortcutOs === "macos" ? "2rem" : "2.75rem",
  } : undefined;
  const waitingKind = isNeedsAttentionSessionStatus(sessionActivityStatus) ? ctx.sessionAttentionKindById?.[session.id] : undefined;
  const decisionLabel = !feedRow || !isNeedsAttentionSessionStatus(sessionActivityStatus) ? null
    : waitingKind === "permission" ? t("common.permission")
    : waitingKind === "question" ? t("common.question")
    : null;
  const compact = Boolean(ctx.projects && feedRow && !feedRow.subtitle && !decisionLabel);
  const shortcutOverlay = Boolean(ctx.projects && feedRow && shortcutDigit !== undefined);
  const projectActionSpace = ctx.projects && (shortcutOverlay ? "pe-14" : PROJECT_ACTION_SPACE);
  const feedActionPosition = cn("absolute end-3", compact ? "bottom-1.5" : "bottom-1");
  const title = <SessionTitle intent={titleIntent} title={feedRow?.title ?? displayTitle} tooltip={itemTitle} />;
  const titleLine = hasSideChats ? (
    <span className="flex min-w-0 flex-1 items-center supports-[anchor-scope:--side-chat]:[&>[data-session-title-slot]]:flex-initial">
      {title}
      <span aria-hidden="true" className="w-6 shrink-0 [anchor-name:--side-chat]" />
    </span>
  ) : title;

  const leading = (
    <SessionStatusIndicator
      status={sessionActivityStatus}
      isActiveWork={resolvedActiveWork}
      isStarting={isStarting}
      isUnread={isUnread}
      attentionLabel={sessionAttentionLabel}
      attentionSource={ctx.sessionAttentionSourceById?.[session.id]}
    />
  );

  const menu = (
    <SessionRowMenu
      sessionId={session.id}
      workspaceId={workspaceId}
      sessionTitle={displayTitle}
      workspaceTitle={workspaceName}
      isPinned={isPinned}
      isArchived={isArchived}
      className={feedRow
        ? cn(feedActionPosition, "z-10", shortcutDigit !== undefined && "invisible data-popup-open:visible focus-visible:visible")
        : cn("absolute end-2.5 top-1/2 z-10 -translate-y-1/2", shortcutDigit !== undefined && "invisible data-popup-open:visible focus-visible:visible")}
    />
  );

  const item = (
    <SidebarMenuSubItem
      {...dragProps}
      className={cn("relative flex items-center",
        dropPosition && "before:pointer-events-none before:absolute before:inset-x-0 before:h-px before:bg-primary",
        dropPosition === "before" && "before:top-0",
        dropPosition === "after" && "before:bottom-0",
        isDragging && "opacity-40",
      )}
      data-session-drop-position={dropPosition ?? undefined}
      data-session-dragging={isDragging ? "true" : undefined}
      data-sidebar-session-id={session.id}
      data-sidebar-session-workspace-id={workspaceId}
    >
      <SessionContextMenu
        sessionId={session.id}
        workspaceId={workspaceId}
        sessionTitle={displayTitle}
        workspaceTitle={workspaceName}
        isPinned={isPinned}
        isArchived={isArchived}
      >
        <div className="relative min-w-0 flex-1 [anchor-scope:--side-chat]" style={disclosureStyle}>
          <SidebarMenuSubButton
            render={<button type="button" />}
            isActive={isSelected && !sideChatFocused}
            data-session-tab-id={session.id}
            data-testid={`sidebar-session-${session.id}`}
            data-session-tab-active={isSelected ? "true" : undefined}
            data-session-row-layout={feedRow ? "feed" : "list"}
            data-session-multi-selected={isMultiSelected ? "true" : undefined}
            onClick={openSession}
            onPointerEnter={handlePointerEnter}
            onPointerDown={handlePointerDown}
            onPointerCancel={() => intent?.cancel(prefetchSession)}
            onPointerLeave={() => {
              if (!isTitleFocused) intent?.cancel(prefetchSession);
              setIsTitleHovered(false);
            }}
            onFocus={(event) => {
              const keyboard = isKeyboardFocus(event.currentTarget);
              setIsTitleFocused(keyboard);
              if (eligible && keyboard) intent?.request(prefetchSession);
            }}
            onBlur={() => {
              if (!isTitleHovered) intent?.cancel(prefetchSession);
              setIsTitleFocused(false);
            }}
            aria-label={accessibleState}
            aria-description={shortcutDigit === undefined ? undefined : sessionNumberShortcutDescription(ctx.sessionNumberShortcutOs, shortcutDigit)}
            aria-keyshortcuts={ariaKeyShortcuts}
            className={cn(
              SESSION_ROW_BUTTON_CLASS,
              "w-full text-start",
              isMultiSelected && "bg-sidebar-accent text-sidebar-accent-foreground hover:bg-sidebar-accent",
              feedRow && "h-12 translate-x-0 items-start gap-2 rounded-md px-3 pe-3 py-1.5 rtl:translate-x-0",
              ctx.projects && PROJECT_CHAT_LANE,
              compact && "h-8 items-center py-0",
            )}
            style={feedRow || ctx.projects ? undefined : rowButtonStyle}
          >
            {feedRow ? (
              <>
                <span className="flex h-[18px] w-4 shrink-0 items-center justify-center">{leading}</span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className={cn("flex h-[18px] min-w-0 items-center leading-[18px]", compact && (hasSideChats ? "pe-12" : projectActionSpace))}>
                    {titleLine}
                  </span>
                  {!compact && <span className={cn("flex h-4 min-w-0 items-center gap-2 text-[11px] leading-4 text-muted-foreground", projectActionSpace)} data-session-feed-subtitle>
                    {decisionLabel ? (
                      <span className="me-1 min-w-0 flex-1 truncate" data-session-decision={waitingKind} title={feedRow.subtitle}>{decisionLabel}</span>
                    ) : (
                      <span className="me-1 min-w-0 flex-1 truncate">{feedRow.subtitle}</span>
                    )}
                    {!ctx.projects && <SessionNumberShortcutSlot digit={shortcutDigit} sharedWithMenu />}
                  </span>}
                </span>
                <span aria-hidden="true" className={cn(feedActionPosition, "size-5")} data-session-action-slot="menu" />
              </>
            ) : (
              <>
                {leading}
                {titleLine}
                <SessionNumberShortcutSlot digit={shortcutDigit} sharedWithMenu>
                  {relativeTime ? (
                    <span className={cn(SESSION_ROW_METADATA_CLASS, "col-start-1 row-start-1 transition-opacity duration-75 group-hover/menu-sub-item:opacity-0 group-focus-within/menu-sub-item:opacity-0 group-has-data-popup-open/menu-sub-item:opacity-0 pointer-coarse:opacity-0")}>
                      {relativeTime}
                    </span>
                  ) : null}
                </SessionNumberShortcutSlot>
              </>
            )}
          </SidebarMenuSubButton>
          {hasSideChats && disclosure ? (
            <SideChatDisclosureButton sessionId={session.id} count={children.length} expanded={sideChatsExpanded}
              feed={Boolean(feedRow)} compact={compact} onToggle={() => disclosure.toggle(workspaceId, session.id)} />
          ) : null}
          {feedRow ? <FeedArchiveButton sessionId={session.id} workspaceId={workspaceId} isArchived={isArchived} hidden={shortcutDigit !== undefined}
            className={compact ? "bottom-1.5" : undefined} /> : null}
          {menu}
          {shortcutOverlay && (
            <SessionNumberShortcutSlot digit={shortcutDigit} sharedWithMenu
              className={cn("pointer-events-none absolute end-3 z-20 h-5 w-[42px] justify-items-center",
                compact ? "bottom-1.5" : "bottom-1")} />
          )}
        </div>
      </SessionContextMenu>
    </SidebarMenuSubItem>
  );

  if (shouldHideAttachedSideChat(attachedAsSideChat, isSelected, sessionActivityStatus)) return null;
  const renderSideChats = sideChatsExpanded && !feedRow?.virtualized;
  if (!renderSideChats && (feedRow || workspaceName)) return item;
  return (
    <>
      {item}
      {renderSideChats ? children.map(child => (
        <SideChatSubRow key={child.id} session={child} workspaceId={workspaceId} parentId={session.id}
          workspaceName={workspaceName} />
      )) : null}
      {!feedRow && !workspaceName ? (
        <RemoteTaskSidebarRows sessionId={session.id} sessionTitle={displayTitle} onOpen={(routeId) => ctx.onOpenSession(workspaceId, routeId)} />
      ) : null}
    </>
  );
}
