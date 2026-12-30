import { Archive, Maximize2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { MenuAction } from "@/components/ui/action-menu-model";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { SessionHeaderComputerSlot } from "../surface/composer/session-computer-header";
import { SessionTitleMenu } from "./session-title-menu";
import { WorkbenchPaneStatus } from "./workbench-pane-status";

export function WorkbenchPaneHeader(props: {
  pane: "primary" | "secondary";
  layoutActive?: boolean;
  computerSlot?: string;
  session: { sessionId: string; title?: string };
  workspaceTitle: string;
  showWorkspace: boolean;
  focused: boolean;
  onFocus: () => void;
  onClose: () => void;
  onExpand?: () => void;
  status?: string;
  attentionLabel?: string;
  actions?: MenuAction[];
  canFind?: boolean;
  onOpenMenu?: () => void;
  onArchive?: () => void;
  closeDisabled?: boolean;
  parentSideChats?: boolean;
}) {
  const title = props.session.title?.trim() || t("session.default_title");
  const expandLabel = t(props.parentSideChats ? "session_management.open_side_chat_full_screen" : "session_management.expand_side_chat");
  const closeLabel = props.parentSideChats ? t("session_management.close_side_pane") : t("session_management.close_split_view");
  return (
    <div
      className={cn("flex h-10 shrink-0 items-center gap-1 border-b px-3", props.parentSideChats ? "border-border/70" : "border-border", props.focused && (props.parentSideChats ? "bg-muted/20" : "bg-muted/40"))}
      data-workbench-pane-header={props.pane}
      data-workbench-pane-workspace-name={props.workspaceTitle}
    >
      <PublicPart path="session.pane.heading" active={props.layoutActive} value={{ pane: props.pane, focused: props.focused }}>
        {props.actions ? <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
          <SessionTitleMenu title={title} sessionId={props.canFind ? props.session.sessionId : null} actions={props.actions}
            leading={<WorkbenchPaneStatus status={props.status} attentionLabel={props.attentionLabel} showError />}
            focused={props.focused} onFocus={props.onFocus} onOpen={props.onOpenMenu} layoutActive={props.layoutActive} />
          {props.showWorkspace ? <span className="shrink-0 max-w-[35%] truncate text-xs text-muted-foreground">{props.workspaceTitle}</span> : null}
        </div> : <button type="button" className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-left text-xs" onClick={props.onFocus}>
          {props.pane === "secondary" ? <WorkbenchPaneStatus status={props.status} attentionLabel={props.attentionLabel} /> : null}
          <span className={cn("min-w-0 truncate", props.parentSideChats && (props.focused ? "font-medium text-foreground" : "font-normal text-muted-foreground"))} title={title}>{title}</span>
          {props.showWorkspace ? <span className="shrink-0 max-w-[35%] truncate text-muted-foreground">{props.workspaceTitle}</span> : null}
        </button>}
      </PublicPart>
      {props.computerSlot ? <SessionHeaderComputerSlot slot={props.computerSlot} /> : null}
      {props.pane === "secondary" ? <div className="flex shrink-0 items-center gap-0.5">
        {props.onArchive ? (
          <PublicPart path="session.pane.archive" active={props.layoutActive} value={{ label: t("session_management.archive_session"), Icon: Archive }}>
            {({ Icon, label }) => <Button variant="ghost" size="icon-xs" aria-label={label} title={label} onClick={props.onArchive}>
              <Icon className={props.parentSideChats ? "size-3.5" : undefined} strokeWidth={props.parentSideChats ? 1.5 : undefined} />
            </Button>}
          </PublicPart>
        ) : null}
        <PublicPart path="session.pane.expand" active={props.layoutActive} value={{ label: expandLabel, Icon: Maximize2, disabled: !props.onExpand }}>
          {({ Icon, label, disabled }) => <Button variant="ghost" size="icon-xs" disabled={disabled} aria-label={label} title={label} onClick={props.onExpand}>
            <Icon className={props.parentSideChats ? "size-3.5" : undefined} strokeWidth={props.parentSideChats ? 1.5 : undefined} />
          </Button>}
        </PublicPart>
        <PublicPart path="session.pane.close" active={props.layoutActive} value={{ label: closeLabel, Icon: X, disabled: Boolean(props.closeDisabled) }}>
          {({ Icon, label }) => <Button variant="ghost" size="icon-xs" disabled={props.closeDisabled} aria-label={label} title={label} onClick={props.onClose}>
            <Icon className={props.parentSideChats ? "size-3.5" : undefined} strokeWidth={props.parentSideChats ? 1.5 : undefined} />
          </Button>}
        </PublicPart>
      </div> : null}
    </div>
  );
}
