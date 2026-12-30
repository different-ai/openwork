/** @jsxImportSource react */
import { useState } from "react";
import { Loader2, Plus } from "lucide-react";

import { PublicPart, type Glyph } from "@openwork/ui/modules";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { t } from "../../../../i18n";
import type { LibraryAddKind } from "../library";
import type { LibraryConnectorCue } from "../library-connector-cues";
import { LibraryAddKindPicker } from "./library-add-kind-picker";

export function libraryAddKindLabel(kind: LibraryAddKind) {
  switch (kind) {
    case "skill":
      return t("extensions.add_skill");
    case "command":
      return t("extensions.add_command");
    case "agent":
      return t("extensions.add_agent");
    case "mcp":
      return t("extensions.add_mcp");
    case "workspace-mcp":
      return t("extensions.add_workspace_mcp");
    case "plugin":
      return t("extensions.add_plugin");
    case "connection":
      return t("extensions.add_connector");
  }
}

const unavailableClassName = "data-disabled:cursor-not-allowed data-disabled:opacity-50 data-disabled:active:translate-y-0";

export function LibraryAddControl(props: {
  kinds: LibraryAddKind[];
  onSelect: (kind: LibraryAddKind) => void;
  pending?: boolean;
  size?: "xs" | "sm" | "default";
  variant?: "default" | "outline" | "ghost";
  iconOnly?: boolean;
  disabledReason?: string;
  label?: string;
  connectorCues?: LibraryConnectorCue[];
}) {
  const kinds = props.kinds;
  const [pickerOpen, setPickerOpen] = useState(false);
  const disabled = Boolean(props.pending || props.disabledReason);
  const canPick = !disabled && kinds.length > 1;
  if (pickerOpen && !canPick) setPickerOpen(false);
  if (kinds.length === 0) return null;
  const size = props.size ?? "default";
  const variant = props.variant ?? "default";
  const pendingLabel = t("den.checking_session");

  const onlyKind = kinds.length === 1 ? kinds[0] : undefined;
  const trigger = (label: string, Icon: Glyph) => (
    <Tooltip>
      <TooltipTrigger render={
        <Button
          type="button"
          variant={variant}
          size={props.iconOnly ? "icon-sm" : size}
          className={cn("shrink-0 rounded-lg", !onlyKind && "gap-1",
            onlyKind && props.iconOnly && "text-dls-secondary hover:bg-dls-hover hover:text-foreground", unavailableClassName)}
          disabled={disabled}
          focusableWhenDisabled
          aria-busy={props.pending}
          aria-label={label}
          onClick={() => {
            if (disabled) return;
            if (onlyKind) props.onSelect(onlyKind);
            else setPickerOpen(true);
          }}
        >
          {props.pending ? <Loader2 size={16} className="animate-spin" /> : <Icon size={props.iconOnly ? 20 : 16} className={props.iconOnly ? "size-5" : undefined} />}
          {props.iconOnly ? null : label}
        </Button>
      } />
      <TooltipContent>{props.disabledReason ?? (props.pending ? pendingLabel : label)}</TooltipContent>
    </Tooltip>
  );
  if (onlyKind) {
    return (
      <PublicPart path="library.add.direct" value={{
        label: props.label ?? libraryAddKindLabel(onlyKind), Icon: Plus, kind: onlyKind, disabled, pending: Boolean(props.pending),
      }}>
        {({ label, Icon }) => trigger(label, Icon)}
      </PublicPart>
    );
  }
  return (
    <PublicPart path="library.add.picker.trigger" value={{ Icon: Plus, disabled, pending: Boolean(props.pending) }}>
      {({ Icon }) => (
        <>
          {trigger(props.label ?? t("common.add"), Icon)}
          <LibraryAddKindPicker
            open={canPick && pickerOpen}
            kinds={kinds}
            connectorCues={props.connectorCues}
            onClose={() => setPickerOpen(false)}
            onSelect={(kind) => {
              if (canPick && kinds.includes(kind)) props.onSelect(kind);
            }}
          />
        </>
      )}
    </PublicPart>
  );
}
