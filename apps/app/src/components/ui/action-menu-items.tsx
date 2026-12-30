/** @jsxImportSource react */
import { Fragment } from "react";
import {
  ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger,
} from "./context-menu";
import {
  DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
} from "./dropdown-menu";
import { dispatchMenuAction, menuActionLabel, type MenuAction } from "./action-menu-model";

export function ActionMenuItems({ actions, variant }: { actions: readonly MenuAction[]; variant: "context" | "dropdown" }) {
  const Item = variant === "context" ? ContextMenuItem : DropdownMenuItem;
  const Separator = variant === "context" ? ContextMenuSeparator : DropdownMenuSeparator;
  const Shortcut = variant === "context" ? ContextMenuShortcut : DropdownMenuShortcut;
  const Sub = variant === "context" ? ContextMenuSub : DropdownMenuSub;
  const SubTrigger = variant === "context" ? ContextMenuSubTrigger : DropdownMenuSubTrigger;
  const SubContent = variant === "context" ? ContextMenuSubContent : DropdownMenuSubContent;

  return actions.map((action, index) => {
    if (action.type === "separator") return <Separator key={`separator-${index}`} />;
    const content = variant === "context" && action.disabledReason ? menuActionLabel(action)
      : action.webContent ?? <>{variant === "dropdown" ? action.icon : null}{action.label}</>;
    return (
      <Fragment key={action.id}>
        {action.submenu ? (
          <Sub>
            <SubTrigger disabled={action.disabled} {...action.dataAttributes}>{content}</SubTrigger>
            <SubContent className={action.submenuClassName?.[variant]}>
              <ActionMenuItems actions={action.submenu} variant={variant} />
            </SubContent>
          </Sub>
        ) : (
          <Item
            disabled={action.disabled}
            variant={action.variant}
            {...action.dataAttributes}
            onClick={() => void dispatchMenuAction(actions, action.id).catch((error: unknown) => console.error("Menu action failed", error))}
          >
            {content}
            {action.shortcutHint ? <Shortcut>{action.shortcutHint}</Shortcut> : null}
          </Item>
        )}
        {variant === "dropdown" && action.disabledReason ? <p className="px-2 py-1 text-xs text-muted-foreground">{action.disabledReason}</p> : null}
      </Fragment>
    );
  });
}
