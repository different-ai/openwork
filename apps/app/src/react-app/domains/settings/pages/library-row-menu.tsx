/** @jsxImportSource react */
import { ArrowUpRight, MoreHorizontal } from "lucide-react";

import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { t } from "../../../../i18n";

export type LibraryRowMenuAction = "open" | "edit" | "share" | "duplicate" | "stop_sharing" | "delete";

export function LibraryRowMenu(props: {
  name: string;
  canEdit: boolean;
  canDuplicate: boolean;
  shared: boolean;
  readOnly?: boolean;
  onShare?: () => void;
  onCopyLink?: () => void;
  onCheck?: () => void;
  onOpenInDen?: () => void;
  detail?: boolean;
  onAction?: (action: LibraryRowMenuAction) => void;
}) {
  return (
    <PublicPart path="library.inventory.entry.menu" value={{ canEdit: props.canEdit, canDuplicate: props.canDuplicate, shared: props.shared }}>
      <DropdownMenu>
        <PublicPart path="library.inventory.entry.menu.trigger" value={{ Icon: MoreHorizontal }}>
          {({ Icon }) => (
            <DropdownMenuTrigger
              render={(
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-7 text-dls-secondary"
                  aria-label={t("extensions.row_menu_label", { name: props.name })}
                />
              )}
            >
              <Icon className="size-4" />
            </DropdownMenuTrigger>
          )}
        </PublicPart>
        <DropdownMenuContent align="end" className="min-w-40">
          <DropdownMenuGroup>
            {!props.detail && (
              <PublicPart path="library.inventory.entry.menu.open" value={{ label: t("extensions.row_menu_open") }}>
                {({ label }) => <DropdownMenuItem onClick={() => props.onAction?.("open")}>{label}</DropdownMenuItem>}
              </PublicPart>
            )}
            {props.canEdit ? (
              <PublicPart path="library.inventory.entry.menu.edit" value={{ label: t("extensions.row_menu_edit") }}>
                {({ label }) => <DropdownMenuItem onClick={() => props.onAction?.("edit")}>{label}</DropdownMenuItem>}
              </PublicPart>
            ) : null}
            {(!props.readOnly || props.onShare) && (
              <PublicPart path="library.inventory.entry.menu.share" value={{ label: t("extensions.row_menu_share") }}>
                {({ label }) => <DropdownMenuItem onClick={() => props.onShare ? props.onShare() : props.onAction?.("share")}>{label}</DropdownMenuItem>}
              </PublicPart>
            )}
            {props.onCopyLink && (
              <PublicPart path="library.inventory.entry.menu.copyLink" value={{ label: t("file_actions.copy_link") }}>
                {({ label }) => <DropdownMenuItem onClick={props.onCopyLink}>{label}</DropdownMenuItem>}
              </PublicPart>
            )}
            {props.onCheck && (
              <PublicPart path="library.setup.verify" value={{ location: "detail", busy: false, disabled: false }}>
                <DropdownMenuItem onClick={props.onCheck}>Check again</DropdownMenuItem>
              </PublicPart>
            )}
            {props.onOpenInDen && (
              <PublicPart path="library.detail.openInDen" value={{ label: t("extensions.open_in_den"), Icon: ArrowUpRight }}>
                {({ label, Icon }) => <DropdownMenuItem onClick={props.onOpenInDen}>{label}<Icon size={13} /></DropdownMenuItem>}
              </PublicPart>
            )}
            {props.canDuplicate ? (
              <PublicPart path="library.inventory.entry.menu.duplicate" value={{}}>
                <DropdownMenuItem onClick={() => props.onAction?.("duplicate")}>{t("extensions.row_menu_duplicate")}</DropdownMenuItem>
              </PublicPart>
            ) : null}
          </DropdownMenuGroup>
          {!props.readOnly && <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              {props.shared ? (
                <PublicPart path="library.inventory.entry.menu.stopSharing" value={{}}>
                  <DropdownMenuItem onClick={() => props.onAction?.("stop_sharing")}>{t("extensions.row_menu_stop_sharing")}</DropdownMenuItem>
                </PublicPart>
              ) : null}
              <PublicPart path="library.inventory.entry.menu.delete" value={{}}>
                <DropdownMenuItem variant="destructive" onClick={() => props.onAction?.("delete")}>
                  {t("extensions.row_menu_delete")}
                </DropdownMenuItem>
              </PublicPart>
            </DropdownMenuGroup>
          </>}
        </DropdownMenuContent>
      </DropdownMenu>
    </PublicPart>
  );
}
