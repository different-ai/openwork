import { THIS_COMPUTER_ID, type PickerComputer, type PickerComputerKind } from "@openwork/types/computer-picker";
import { useId, useState } from "react";
import { Box, Cloud, Laptop, LoaderCircle, Lock, Monitor } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { computerPickerRows, type ComputerPickerRow } from "./computer-picker-model";
import type { SessionComputerTarget } from "./use-session-computer";

export type ComputerPickerProps = {
  computers: readonly PickerComputer[];
  selectedId: string | null;
  onSelect: (computerId: string) => void;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  pending?: boolean;
  lockedReason?: string | null;
  lockedCode?: SessionComputerTarget["lockedCode"];
  connection?: "connected" | "disconnected";
  onOpenSandboxSettings?: () => void;
  onOpenDevicesSettings?: () => void;
  onOpenChange?: (open: boolean) => void;
  now?: number;
};

const kindIcons = {
  this_computer: Laptop,
  desktop: Laptop,
  cloud_sandbox: Cloud,
  local_sandbox: Box,
} satisfies Record<PickerComputerKind, typeof Laptop>;

export function ComputerKindIcon({ kind, className }: { kind: PickerComputerKind; className?: string }) {
  const Icon = kindIcons[kind];
  return <Icon size={16} strokeWidth={1.5} className={className} aria-hidden="true" />;
}

const headingClass = "px-2 pb-1 pt-1.5 text-xs font-medium text-muted-foreground";
const actionClass = "min-h-10 w-full rounded-lg px-2 py-1.5 text-sm";
const triggerIconClass = "size-4 shrink-0";

function ComputerOption({ row, onSelect, lockId }: {
  row: ComputerPickerRow;
  onSelect: ComputerPickerProps["onSelect"];
  lockId?: string;
}) {
  const reasonId = useId();
  const descriptionId = row.reason ? reasonId : lockId ?? reasonId;
  return (
    <DropdownMenuRadioItem
      value={row.id}
      label={row.name}
      disabled={row.disabled}
      aria-labelledby={row.disabled ? `${reasonId}-name${row.differentiator ? ` ${reasonId}-type` : ""}` : undefined}
      aria-describedby={row.disabled ? descriptionId : undefined}
      closeOnClick
      onClick={() => { if (!row.disabled && !row.selected) onSelect(row.id); }}
      data-testid="composer-computer-option"
      data-computer-id={row.id}
      data-computer-group={row.group}
      className="min-h-10 gap-2 rounded-lg py-1.5 ps-2 text-sm font-normal data-disabled:opacity-100"
    >
      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
        <ComputerKindIcon kind={row.kind} />
      </span>
      <span className="min-w-0 flex-1">
        <span id={`${reasonId}-name`} className={row.group === "recent" ? "block truncate font-medium text-popover-foreground" : "block truncate text-muted-foreground"} title={row.name}>
          {row.name}
        </span>
        <span className="block whitespace-normal break-words text-xs text-muted-foreground">
          {row.differentiator ? (
            <>
              <span id={`${reasonId}-type`} data-testid="composer-computer-differentiator">{row.differentiator}</span>
              {" · "}
            </>
          ) : null}
          <span id={reasonId}>{row.reason ?? row.description}</span>
        </span>
      </span>
    </DropdownMenuRadioItem>
  );
}

export function ComputerPicker(props: ComputerPickerProps) {
  const { recent, inactive, selected } = computerPickerRows({
    computers: props.computers,
    selectedId: props.selectedId,
    now: props.now ?? Date.now(),
    lockedReason: props.lockedReason,
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const thisComputer = props.selectedId === null || props.selectedId === THIS_COMPUTER_ID;
  const name = selected?.name
    ?? t(thisComputer ? "composer.computer_type_this_computer" : "composer.computer_picker_other_computer");
  const where = thisComputer ? t("composer.computer_picker_tooltip_this") : t("composer.computer_picker_tooltip_other", { computer: name });
  const connection = props.connection
    ? props.connection === "connected" ? t("composer.computer_picker_app_connected") : t("composer.computer_picker_app_not_connected")
    : undefined;
  const triggerLabel = connection
    ? t("composer.computer_picker_trigger_connection", { computer: name, connection })
    : t("composer.computer_picker_trigger", { computer: name });
  const lockNoticeId = useId();
  const lockId = props.lockedReason ? lockNoticeId : undefined;
  const hasBothGroups = recent.length > 0 && inactive.length > 0;
  const onlyThisComputer = props.computers.length === 1 && props.computers[0]?.kind === "this_computer";
  const hasDevicesAction = recent.some((row) => row.action === "devices_settings")
    || inactive.some((row) => row.action === "devices_settings");

  return (
    <DropdownMenu onOpenChange={(open) => {
      setMenuOpen(open);
      props.onOpenChange?.(open);
    }}>
      <Tooltip disabled={menuOpen}>
        <DropdownMenuTrigger render={
          <TooltipTrigger render={
            <Button
              variant="ghost"
              size="icon-sm"
              data-testid="composer-computer-picker"
              data-computer-selected={props.selectedId ?? ""}
              aria-label={triggerLabel}
              aria-busy={props.pending ? true : undefined}
              className="titlebar-no-drag rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-expanded:bg-muted motion-reduce:transition-none"
            >
              {props.pending ? (
                <LoaderCircle size={16} strokeWidth={1.5} className={`${triggerIconClass} motion-safe:animate-spin`} aria-hidden="true" />
              ) : selected || thisComputer ? (
                <ComputerKindIcon kind={selected?.kind ?? "this_computer"} className={triggerIconClass} />
              ) : (
                <Monitor size={16} strokeWidth={1.5} className={triggerIconClass} aria-hidden="true" />
              )}
              {props.connection ? (
                <span
                  aria-hidden="true"
                  className={cn("absolute end-1 top-1 size-1.5 rounded-full ring-2 ring-background", props.connection === "connected" ? "bg-green-9" : "bg-amber-9")}
                />
              ) : null}
            </Button>
          } />
        } />
        <TooltipContent>
          {connection ? t("composer.computer_picker_tooltip_status", { where, connection }) : where}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="bottom"
        align="start"
        sideOffset={8}
        data-composer-computer-menu=""
        aria-describedby={lockId}
        className="max-h-[min(24rem,var(--available-height))] w-80 min-w-0 max-w-(--available-width)"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className={headingClass}>{t("composer.computer_picker_heading")}</DropdownMenuLabel>
          {props.lockedReason ? (
            <div id={lockId} role="status" className="flex items-start gap-2 px-2 py-1.5 text-xs text-muted-foreground">
              <Lock size={16} strokeWidth={1.5} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 wrap-anywhere">{props.lockedReason}</span>
            </div>
          ) : null}
          {props.lockedCode === "local_sandbox" && props.onOpenSandboxSettings ? (
            <DropdownMenuItem
              data-testid="composer-computer-open-sandbox-settings"
              className={actionClass}
              onClick={props.onOpenSandboxSettings}
            >
              {t("composer.computer_picker_open_sandbox_settings")}
            </DropdownMenuItem>
          ) : null}
          {props.error ? (
            <>
              <p role="alert" className="px-2 py-1.5 text-xs text-muted-foreground">{t("composer.computer_picker_error")}</p>
              {props.onRetry ? (
                <DropdownMenuItem
                  nativeButton
                  render={<button type="button" />}
                  closeOnClick={false}
                  className={actionClass}
                  onClick={props.onRetry}
                >
                  {t("composer.computer_picker_retry")}
                </DropdownMenuItem>
              ) : null}
            </>
          ) : props.loading && props.computers.length === 0 ? (
            <div role="status" className="flex min-h-10 items-center gap-2 px-2 py-1.5">
              <span className="sr-only">{t("composer.computer_picker_loading")}</span>
              <Skeleton className="size-4 shrink-0 rounded-sm motion-reduce:animate-none" aria-hidden="true" />
              <div className="flex flex-1 flex-col gap-1.5" aria-hidden="true">
                <Skeleton className="h-2.5 w-24 rounded-sm motion-reduce:animate-none" />
                <Skeleton className="h-2 w-32 rounded-sm motion-reduce:animate-none" />
              </div>
            </div>
          ) : null}
          {props.computers.length > 0 ? (
            <DropdownMenuRadioGroup value={props.selectedId ?? ""}>
              {recent.length > 0 ? (
                <DropdownMenuGroup>
                  {hasBothGroups ? (
                    <DropdownMenuLabel className={headingClass} data-testid="composer-computer-group-recent">
                      {t("composer.computer_picker_recent")}
                    </DropdownMenuLabel>
                  ) : null}
                  {recent.map((row) => <ComputerOption key={row.id} row={row} onSelect={props.onSelect} lockId={lockId} />)}
                </DropdownMenuGroup>
              ) : null}
              {hasBothGroups ? <DropdownMenuSeparator className="mx-2 my-1" /> : null}
              {inactive.length > 0 ? (
                <DropdownMenuGroup>
                  <DropdownMenuLabel className={headingClass} data-testid="composer-computer-group-inactive">
                    {t("composer.computer_picker_inactive")}
                  </DropdownMenuLabel>
                  {inactive.map((row) => <ComputerOption key={row.id} row={row} onSelect={props.onSelect} lockId={lockId} />)}
                </DropdownMenuGroup>
              ) : null}
            </DropdownMenuRadioGroup>
          ) : null}
          {hasDevicesAction && props.onOpenDevicesSettings ? (
            <DropdownMenuItem
              data-testid="composer-computer-open-devices-settings"
              className={actionClass}
              onClick={props.onOpenDevicesSettings}
            >
              {t("composer.computer_picker_open_devices_settings")}
            </DropdownMenuItem>
          ) : null}
          {onlyThisComputer && !props.error ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">{t("composer.computer_picker_empty")}</p>
          ) : null}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
