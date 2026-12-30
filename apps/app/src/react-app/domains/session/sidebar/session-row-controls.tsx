import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { MoreHorizontal } from "lucide-react";
import { ActionMenuItems } from "@/components/ui/action-menu-items";
import type { MenuAction } from "@/components/ui/action-menu-model";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { getSessionActivityStatusLabel, type SessionActivityStatus } from "../status/session-activity-store";
import { COMPACT_MENU_CONTENT_CLASS } from "./compact-menu-style";
import { SessionDotMatrixLoader } from "./session-dot-matrix-loader";
import { SidebarGlyphSlot } from "./sidebar-lanes";
import { isNeedsAttentionSessionStatus } from "./utils";

export const OUTCOME_DOT_UNREAD = "#2FBE54";
export const OUTCOME_DOT_NEEDS_ACTION = "#E8933A";
export const SESSION_ROW_BUTTON_CLASS = "relative h-8 rounded-md transition-[background-color] duration-75 pe-2.5 group-hover/menu-sub-item:bg-black/[0.05] dark:group-hover/menu-sub-item:bg-white/[0.09] data-active:bg-black/[0.07] dark:data-active:bg-white/[0.12] text-[13px] text-sidebar-foreground/80 data-active:text-sidebar-foreground";

export function isSessionActivityStatus(status: string | undefined): status is SessionActivityStatus {
  return status === "idle" || status === "thinking" || status === "responding" || status === "error" || status === "compacting" || status === "waiting";
}

type IndicatorProps = {
  status?: string;
  isActiveWork: boolean;
  isStarting?: boolean;
  isUnread: boolean;
  attentionLabel?: string;
  attentionSource?: "child" | "descendant";
};

export function SessionStatusIndicator({ status, isActiveWork, isStarting, isUnread, attentionLabel, attentionSource }: IndicatorProps) {
  const needsAttention = isNeedsAttentionSessionStatus(status);
  const title = needsAttention ? attentionLabel ?? (isSessionActivityStatus(status)
    ? getSessionActivityStatusLabel(status) : t("workspace_list.session_needs_attention")) : t("workspace_list.session_unread");
  return (
    <PublicPart path="sidebar.chats.row.status" value={{
      status: status === "error" ? "error" : isStarting ? "starting" : isActiveWork ? "working"
        : needsAttention ? "waiting" : isUnread ? "unread" : "idle",
      unread: isUnread,
    }}>
      <SidebarGlyphSlot>
        {status === "error" ? (
          <span aria-hidden="true" data-session-error-indicator title={getSessionActivityStatusLabel(status)} className="size-2 shrink-0 rounded-full bg-destructive" />
        ) : isActiveWork || isStarting ? (
          <SessionDotMatrixLoader label={isStarting ? t("workspace_list.session_starting") : isSessionActivityStatus(status) && status !== "idle"
            ? getSessionActivityStatusLabel(status) : t("workspace_list.session_streaming")} />
        ) : needsAttention || isUnread ? (
          <span data-session-attention-indicator data-session-attention-source={needsAttention ? attentionSource ?? "self" : undefined}
            className="size-2 shrink-0 rounded-full" style={{ backgroundColor: needsAttention ? OUTCOME_DOT_NEEDS_ACTION : OUTCOME_DOT_UNREAD }}
            title={title} aria-label={title} />
        ) : null}
      </SidebarGlyphSlot>
    </PublicPart>
  );
}

export function SessionActionsDropdown({ actions, sessionId, className, compact }: {
  actions: MenuAction[];
  sessionId: string;
  className?: string;
  compact?: boolean;
}) {
  return (
    <PublicPart path="sidebar.chats.row.menu" value={{ label: t("workspace_list.session_actions"), Icon: MoreHorizontal }}>
      {({ label, Icon }) => (
        <DropdownMenu>
          <DropdownMenuTrigger render={
            <Button variant="ghost" size="icon" data-session-row-menu data-testid={`session-actions-${sessionId}`}
              aria-label={label} title={label}
              className={cn("size-5 rounded text-muted-foreground opacity-0 hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 data-popup-open:opacity-100 group-hover/menu-sub-item:opacity-100 group-focus-within/menu-sub-item:opacity-100 pointer-coarse:opacity-100", className)}
              onClick={(event) => event.stopPropagation()} />
          }>
            <Icon className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="bottom" sideOffset={4} className={cn("w-56", compact && COMPACT_MENU_CONTENT_CLASS)}>
            <ActionMenuItems actions={actions} variant="dropdown" />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </PublicPart>
  );
}
