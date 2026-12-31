import { Archive, ArchiveRestore, Columns2, CornerLeftUp, FolderPlus, Maximize2, PanelLeft, Pencil, Plus, Pin, PinOff, Tag, Trash2, X } from "lucide-react";

import type { MenuAction } from "@/components/ui/action-menu-model";
import { getDisplaySessionTitle } from "@/app/lib/session-title";
import { t } from "@/i18n";
import type { ProjectMoveTarget } from "./chat-projects";
import type { ChatGroupControls } from "./chat-groups";
import type { SessionSelectionRef } from "./session-selection-store";

export type SessionActionTarget = { workspaceId: string; sessionId: string; title: string };

export function captureSessionActionTarget(
  groups: readonly { workspace: { id: string }; sessions: readonly { id: string; title?: string }[] }[],
  sessionId: string,
  workspaceId: string,
): SessionActionTarget | null {
  const session = groups.find((group) => group.workspace.id === workspaceId)?.sessions.find((entry) => entry.id === sessionId);
  return session ? { sessionId, workspaceId, title: getDisplaySessionTitle(session.title) } : null;
}

export type AssignmentKind = "project" | "folder";

export function assignmentLabel(kind?: AssignmentKind) {
  return kind === "project" ? t("chat_groups.move_project") : kind === "folder" ? t("chat_groups.move_folder") : t("session_management.move_to_group");
}

export function newAssignmentLabel(kind?: AssignmentKind) {
  if (kind === "project") return t("projects.new_project");
  if (kind === "folder") return t("chat_groups.new_folder");
  return t("session_management.new_group");
}

export function chatGroupMenu(controls: ChatGroupControls | undefined, targets: readonly SessionSelectionRef[]) {
  if (!controls) return {};
  const assignmentKind: AssignmentKind = targets[0]?.workspaceId === controls.homeId ? "project" : "folder";
  return { assignmentKind, onAddToGroup: () => controls.select(targets) };
}

function addToGroup(onSelect: () => void): MenuAction {
  return { type: "item", id: "add-to-group", label: t("chat_groups.add"), icon: <Tag className="size-4" />, onSelect };
}

function removeFromSection(onSelect: () => void): MenuAction {
  return { type: "item", id: "remove-from-section", label: t("chat_groups.remove_chat"), icon: <X className="size-4" />, onSelect };
}

type GroupActionsOptions = {
  assignmentKind?: AssignmentKind;
  groups: readonly { id: string; label: string }[];
  assignedGroupId: string | null;
  onAssignGroup: (groupId: string | null) => void;
  onCreateGroup?: () => void;
};

export function buildSessionGroupActions(options: GroupActionsOptions): MenuAction[] {
  return [
    { type: "item", id: "ungroup", label: options.assignmentKind === "project" ? t("projects.none") : options.assignmentKind === "folder" ? t("chat_groups.none") : t("session_management.no_group"), disabled: !options.assignedGroupId,
      onSelect: () => options.onAssignGroup(null) },
    ...options.groups.map((group): MenuAction => ({
      type: "item", id: `group:${group.id}`, label: group.label, disabled: options.assignedGroupId === group.id,
      onSelect: () => options.onAssignGroup(group.id),
    })),
    ...(options.onCreateGroup ? [{ type: "separator" }, {
      type: "item", id: "new-group", label: newAssignmentLabel(options.assignmentKind), icon: <FolderPlus className="size-4" />,
      onSelect: options.onCreateGroup,
    }] satisfies MenuAction[] : []),
  ];
}

export function buildMoveToSidebarAction(onSelect: () => void): MenuAction {
  return { type: "item", id: "move-to-sidebar", label: t("session_management.move_to_sidebar"), icon: <PanelLeft className="size-4" />, onSelect };
}

export type ProjectMoveMenu = {
  targets: readonly (ProjectMoveTarget & { disabled?: boolean })[];
  showNone: boolean;
  noneDisabled: boolean;
  onMove: (target: ProjectMoveTarget | null) => void;
  onCreate?: () => void;
};

export function createProjectMoveMenu(options: {
  enabled: boolean;
  allTargets: readonly ProjectMoveTarget[];
  homeId?: string;
  workspaceId: string;
  assignedGroupId: string | null;
  canMoveAcrossWorkspaces: boolean;
  onAssignGroup: (groupId: string | null) => void;
  onMoveSessionToProject?: (target: ProjectMoveTarget) => void | Promise<void>;
  onError?: (error: unknown) => void;
  onCreateProject?: () => void;
}): ProjectMoveMenu | undefined {
  if (!options.enabled || !options.homeId) return undefined;
  const isHome = options.workspaceId === options.homeId;
  const targets = options.allTargets.flatMap((target): (ProjectMoveTarget & { disabled?: boolean })[] => {
    if (isHome) {
      if (target.workspaceId === options.workspaceId) {
        return [{ ...target, disabled: target.groupId === options.assignedGroupId }];
      }
      return options.canMoveAcrossWorkspaces ? [target] : [];
    }
    if (target.workspaceId === options.workspaceId || !options.canMoveAcrossWorkspaces) return [];
    return [target];
  });
  if (!isHome && !targets.length) return undefined;
  return {
    targets,
    showNone: isHome,
    noneDisabled: !options.assignedGroupId,
    onMove: (target) => {
      if (!target) {
        options.onAssignGroup(null);
        return;
      }
      if (target.workspaceId === options.workspaceId) {
        options.onAssignGroup(target.groupId);
        return;
      }
      try {
        const result = options.onMoveSessionToProject?.(target);
        if (result instanceof Promise) void result.catch((error) => options.onError?.(error));
      } catch (error) {
        options.onError?.(error);
      }
    },
    onCreate: isHome ? options.onCreateProject : undefined,
  };
}

function buildProjectMoveActions(menu: ProjectMoveMenu): MenuAction[] {
  return [
    ...(menu.showNone ? [{
      type: "item", id: "project:none", label: t("projects.none"), disabled: menu.noneDisabled,
      onSelect: () => menu.onMove(null),
    } satisfies MenuAction] : []),
    ...menu.targets.map((target): MenuAction => ({
      type: "item", id: `project:${target.workspaceId}:${target.groupId ?? ""}`, label: target.label,
      disabled: target.disabled, onSelect: () => menu.onMove(target),
    })),
    ...(menu.onCreate ? [{ type: "separator" }, {
      type: "item", id: "new-project", label: t("projects.new_project"), icon: <FolderPlus className="size-4" />,
      onSelect: menu.onCreate,
    }] satisfies MenuAction[] : []),
  ];
}

export function buildSessionMenuActions(options: {
  assignmentKind?: AssignmentKind;
  groups?: readonly { id: string; label: string }[] | null;
  assignedGroupId?: string | null;
  onAssignGroup?: (groupId: string | null) => void;
  onCreateGroup?: () => void;
  projectMenu?: ProjectMoveMenu;
  isPinned: boolean;
  isArchived: boolean;
  onTogglePin: () => void;
  onAddToGroup?: () => void;
  onRemoveFromSection?: () => void;
  onStartSideChat?: () => void;
  startSideChatDisabledReason?: string;
  onOpenSplit?: () => void;
  onCloseSplit?: () => void;
  onMoveToSidebar?: () => void;
  onReturnToParent?: () => void;
  returnToParentLabel?: string;
  returnToParentDisabledReason?: string;
  onOpenAsMain?: () => void;
  openAsMainLabel?: string;
  onRename?: () => void;
  onArchive?: () => void;
  onDelete?: () => void;
}): MenuAction[] {
  const actions: MenuAction[] = [{
    type: "item", id: "pin", label: options.isPinned ? t("session_management.unpin_session") : t("session_management.pin_session"),
    icon: options.isPinned ? <PinOff className="size-4" /> : <Pin className="size-4" />, onSelect: options.onTogglePin,
  }];
  if (options.onStartSideChat) actions.push({
    type: "item", id: "new-side-chat", label: t("session_management.new_side_chat"),
    disabled: Boolean(options.startSideChatDisabledReason), disabledReason: options.startSideChatDisabledReason, icon: <Plus className="size-4" />,
    onSelect: options.onStartSideChat,
  });
  if (options.onOpenSplit) actions.push({
    type: "item", id: "open-split", label: t("session_management.open_in_split_view"), icon: <Columns2 className="size-4" />,
    dataAttributes: { "data-session-menu-open-split": true }, onSelect: options.onOpenSplit,
  });
  if (options.onCloseSplit) actions.push({
    type: "item", id: "close-split", label: t("session_management.close_split_view"), icon: <Columns2 className="size-4" />,
    dataAttributes: { "data-session-menu-close-split": true }, onSelect: options.onCloseSplit,
  });
  if (options.onRename) actions.push({
    type: "item", id: "rename", label: t("workspace_list.rename_session"), icon: <Pencil className="size-4" />, onSelect: options.onRename,
  });
  if (options.onAddToGroup && !options.isArchived) actions.push(addToGroup(options.onAddToGroup));
  if (options.onRemoveFromSection) actions.push(removeFromSection(options.onRemoveFromSection));
  if (options.projectMenu) actions.push({
    type: "item", id: "move-to-project", label: t("chat_groups.move_project"), icon: <FolderPlus className="size-4" />,
    submenu: buildProjectMoveActions(options.projectMenu), submenuClassName: { dropdown: "w-52" },
  });
  if (options.groups && options.onAssignGroup) actions.push({
    type: "item", id: "move-to-group", label: assignmentLabel(options.assignmentKind),
    icon: options.assignmentKind ? <FolderPlus className="size-4" /> : <Tag className="size-4" />,
    submenu: buildSessionGroupActions({
      assignmentKind: options.assignmentKind,
      groups: options.groups,
      assignedGroupId: options.assignedGroupId ?? null,
      onAssignGroup: options.onAssignGroup,
      onCreateGroup: options.onCreateGroup,
    }), submenuClassName: { dropdown: "w-52" },
  });
  if (options.onMoveToSidebar) actions.push(buildMoveToSidebarAction(options.onMoveToSidebar));
  if (options.onReturnToParent && options.returnToParentLabel) actions.push({
    type: "item", id: "return-to-parent", label: options.returnToParentLabel, icon: <CornerLeftUp className="size-4" />,
    disabled: Boolean(options.returnToParentDisabledReason), disabledReason: options.returnToParentDisabledReason,
    onSelect: options.onReturnToParent,
  });
  if (options.onOpenAsMain) actions.push({
    type: "item", id: "open-as-main", label: options.openAsMainLabel ?? t("session_management.expand_side_chat"), icon: <Maximize2 className="size-4" />,
    onSelect: options.onOpenAsMain,
  });
  if (options.onArchive) actions.push({
    type: "item", id: "archive", label: options.isArchived ? t("session_management.unarchive_session") : t("session_management.archive_session"),
    icon: options.isArchived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />, onSelect: options.onArchive,
  });
  if (options.onDelete) actions.push({ type: "separator" }, {
    type: "item", id: "delete", label: t("workspace_list.delete_session"), icon: <Trash2 className="size-4" />,
    variant: "destructive", onSelect: options.onDelete,
  });
  return actions;
}

export function buildOwnedSideChatMenuActions(options: {
  onAddToGroup?: () => void;
  onRemoveFromSection?: () => void;
  onCloseSidePane?: () => void;
  onOpenAsMain: () => void;
  onMoveToSidebar?: () => void;
  onRename?: () => void;
  onArchive?: () => void;
  onDelete?: () => void;
}): MenuAction[] {
  const actions: MenuAction[] = [];
  if (options.onCloseSidePane) actions.push({
    type: "item", id: "close-split", label: t("session_management.close_owned_side_pane"),
    icon: <X className="size-4" />, onSelect: options.onCloseSidePane,
  });
  actions.push({
    type: "item", id: "open-as-main", label: t("session_management.open_side_chat_full_screen"),
    icon: <Maximize2 className="size-4" />, onSelect: options.onOpenAsMain,
  });
  if (options.onAddToGroup) actions.push(addToGroup(options.onAddToGroup));
  if (options.onRemoveFromSection) actions.push(removeFromSection(options.onRemoveFromSection));
  if (options.onMoveToSidebar) actions.push(buildMoveToSidebarAction(options.onMoveToSidebar));
  if (options.onRename || options.onArchive) actions.push({ type: "separator" });
  if (options.onRename) actions.push({
    type: "item", id: "rename", label: t("session_management.rename_side_chat"),
    icon: <Pencil className="size-4" />, onSelect: options.onRename,
  });
  if (options.onArchive) actions.push({
    type: "item", id: "archive", label: t("session_management.archive_side_chat"),
    icon: <Archive className="size-4" />, onSelect: options.onArchive,
  });
  if (options.onDelete) actions.push({ type: "separator" }, {
    type: "item", id: "delete", label: t("session.delete"), icon: <Trash2 className="size-4" />,
    variant: "destructive", onSelect: options.onDelete,
  });
  return actions;
}

export function buildSelectedSessionsMenuActions(options: {
  onAddToGroup?: () => void;
  assignmentKind?: AssignmentKind;
  count: number;
  archivedCount: number;
  pinnedCount: number;
  onArchive?: (archived: boolean) => void;
  onPin: (pinned: boolean) => void;
  group?: Omit<GroupActionsOptions, "assignedGroupId" | "onCreateGroup">;
  onClear: () => void;
}): MenuAction[] {
  const { count } = options;
  const allArchived = options.archivedCount === count;
  const allPinned = options.pinnedCount === count;
  const actions: MenuAction[] = [{
    type: "item", id: "selection-pin",
    label: allPinned ? t("session_management.unpin_sessions", { count }) : t("session_management.pin_sessions", { count: count - options.pinnedCount }),
    icon: allPinned ? <PinOff className="size-4" /> : <Pin className="size-4" />,
    onSelect: () => options.onPin(!allPinned),
  }];
  if (options.onAddToGroup && !options.archivedCount) actions.push(addToGroup(options.onAddToGroup));
  if (options.group) actions.push({
    type: "item", id: "selection-move-to-group", label: assignmentLabel(options.assignmentKind), icon: <Tag className="size-4" />,
    submenu: buildSessionGroupActions({ ...options.group, assignmentKind: options.assignmentKind, assignedGroupId: null }), submenuClassName: { dropdown: "w-52" },
  });
  const onArchive = options.onArchive;
  if (onArchive) actions.push({
    type: "item", id: "selection-archive",
    label: allArchived ? t("session_management.unarchive_sessions", { count }) : t("session_management.archive_sessions", { count: count - options.archivedCount }),
    icon: allArchived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />,
    dataAttributes: { "data-session-selection-archive": true },
    onSelect: () => onArchive(!allArchived),
  });
  actions.push({ type: "separator" }, {
    type: "item", id: "selection-clear", label: t("session_management.clear_selection"), icon: <X className="size-4" />,
    onSelect: options.onClear,
  });
  return actions;
}
