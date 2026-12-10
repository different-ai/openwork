import { THIS_COMPUTER_ID, type PickerComputer, type PickerComputerKind } from "@openwork/types/computer-picker";
import { useId, useState } from "react";
import { Box, ChevronRight, Cloud, Laptop, LoaderCircle, Lock, Monitor } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { COMPACT_MENU_CONTENT_CLASS } from "../../sidebar/compact-menu-style";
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
  onSwitchFromSandbox?: (computerId: string) => void;
  onAllowAccess?: (computerId: string) => void;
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

const headingClass = "flex min-h-7 shrink-0 items-center px-2 py-1.5 text-xs font-medium text-gray-11";
const noticeClass = "flex min-h-8 shrink-0 items-center gap-2.5 px-2 py-1.5 text-xs text-gray-11";
const rowClass = "min-h-9 gap-2.5 rounded-lg px-2 py-1.5 text-sm font-normal text-gray-11";
const actionClass = cn(rowClass, "min-h-9!");
const metaClass = "shrink-0 max-w-[45%] truncate text-xs text-gray-11!";
const triggerIconClass = "size-4 shrink-0";

type OptionAction = NonNullable<ComputerPickerRow["action"]>;

function ComputerOption({ row, action, reason, lockId, pending, onActivate, onFocus }: {
  row: ComputerPickerRow;
  action: OptionAction | null;
  reason: string | null | undefined;
  lockId?: string;
  pending: boolean;
  onActivate?: () => void;
  onFocus: () => void;
}) {
  const id = useId();
  const reasonId = `${id}-reason`;
  const unavailable = row.status !== null;
  const differentiator = row.differentiator;
  const inlineDifferentiator = unavailable && differentiator ? row.differentiatorKey ?? differentiator : null;
  const disabled = Boolean(lockId) || (pending && !row.selected);
  const caption = action === "allow_access" ? t("composer.computer_picker_allow_access")
    : action === "devices_settings" ? t("composer.computer_picker_open_settings") : row.status ?? row.meta;
  const labelIds = [`${id}-name`, inlineDifferentiator && `${id}-type`, caption !== row.name && `${id}-caption`].filter(Boolean);
  const attributes = {
    "aria-describedby": lockId ?? (reason ? reasonId : undefined),
    "aria-labelledby": labelIds.join(" "),
    "data-computer-id": row.id,
    "data-computer-group": row.section,
    label: row.name,
    onFocus,
  };
  const contents = (
    <>
      <ComputerKindIcon kind={row.kind} className={cn("size-4 shrink-0", unavailable && "text-gray-10!")} />
      <span id={`${id}-name`} className={cn(
        inlineDifferentiator ? "min-w-0 shrink truncate" : "min-w-0 flex-1 truncate",
        row.selected && "font-medium", unavailable ? "text-gray-11!" : "text-gray-12!",
      )} title={row.name}>
        {row.name}
      </span>
      {inlineDifferentiator ? (
        <span className="shrink-0 whitespace-nowrap text-xs text-gray-11!" title={differentiator ?? undefined} aria-hidden="true" data-testid="composer-computer-differentiator">
          {inlineDifferentiator}
        </span>
      ) : null}
      <span
        id={`${id}-caption`}
        className={cn(metaClass, inlineDifferentiator && "ms-auto", action && "font-medium text-gray-12!", !unavailable && differentiator && "max-w-[60%]")}
        data-testid={action ? undefined : unavailable ? "composer-computer-reason" : differentiator ? "composer-computer-differentiator" : undefined}
        title={caption}
      >
        {caption}
      </span>
      <span className="size-4 shrink-0" aria-hidden="true" />
    </>
  );
  return (
    <>
      {action ? (
        <DropdownMenuItem
          {...attributes}
          data-testid="composer-computer-action"
          data-computer-action={action}
          className={cn(actionClass, "data-disabled:opacity-100")}
          disabled={disabled}
          onClick={onActivate}
        >
          {contents}
        </DropdownMenuItem>
      ) : (
        <DropdownMenuRadioItem
          {...attributes}
          data-testid="composer-computer-option"
          value={row.id}
          aria-disabled={disabled || row.disabled || undefined}
          disabled={disabled}
          closeOnClick={Boolean(onActivate)}
          onClick={onActivate ?? onFocus}
          className={cn(
            rowClass,
            "ps-2 pe-2 [&_[data-slot=dropdown-menu-radio-item-indicator]_svg]:stroke-[1.5]",
            lockId && "data-disabled:pointer-events-auto",
            unavailable ? "data-disabled:opacity-100" : "data-disabled:opacity-55",
          )}
        >
          {contents}
        </DropdownMenuRadioItem>
      )}
      {inlineDifferentiator ? <span id={`${id}-type`} className="sr-only" aria-hidden="true">{differentiator}</span> : null}
      {reason && !lockId ? <span id={reasonId} className="sr-only" aria-hidden="true">{reason}</span> : null}
    </>
  );
}

function ComputerDisclosure({ label, expanded, disabled, onToggle, onFocus, testId }: {
  label: string;
  expanded: boolean;
  disabled: boolean;
  onToggle: () => void;
  onFocus: () => void;
  testId: string;
}) {
  return (
    <DropdownMenuItem className={actionClass} aria-expanded={expanded} closeOnClick={false} disabled={disabled} onClick={onToggle} onFocus={onFocus} data-testid={testId}>
      <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" className={cn("size-4 shrink-0 transition-transform motion-reduce:transition-none", expanded && "rotate-90")} />
      <span className="truncate">{label}</span>
    </DropdownMenuItem>
  );
}

function ComputerLockNotice({ reason, code, pending, onOpenSettings, onFocus }: {
  reason: string;
  code: ComputerPickerProps["lockedCode"];
  pending: boolean;
  onOpenSettings?: () => void;
  onFocus: () => void;
}) {
  const sandbox = code === "local_sandbox";
  const required = code === "local_sandbox_required";
  const label = sandbox ? t("composer.computer_picker_lock_sandbox")
    : required ? t("composer.computer_picker_lock_sandbox_required") : reason;
  const attributes = {
    "data-testid": "composer-computer-lock",
    "aria-description": sandbox || required ? reason : undefined,
    title: sandbox || required ? reason : undefined,
  };
  const icon = <Lock size={16} strokeWidth={1.5} className="size-4 shrink-0" aria-hidden="true" />;
  if (sandbox && onOpenSettings) {
    return (
      <div role="presentation" data-testid="composer-computer-lock" className="shrink-0">
        <DropdownMenuItem
          data-testid="composer-computer-open-sandbox-settings"
          className={noticeClass}
          aria-description={reason}
          title={reason}
          disabled={pending}
          onClick={onOpenSettings}
          onFocus={onFocus}
        >
          {icon}
          <span className="min-w-0 flex-1 truncate text-xs text-gray-11!">{label}</span>
          <span className={metaClass}>{t("composer.computer_picker_sandbox_settings")}</span>
        </DropdownMenuItem>
      </div>
    );
  }
  return <div {...attributes} role="status" className={cn(noticeClass, "items-start")}>
    {icon}<span className="min-w-0 wrap-anywhere">{label}</span>
  </div>;
}

export function ComputerPicker(props: ComputerPickerProps) {
  const { sections, selected } = computerPickerRows({
    computers: props.computers,
    selectedId: props.selectedId,
    now: props.now ?? Date.now(),
    lockedReason: props.lockedReason,
    lockedCode: props.lockedCode,
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const [showUnsupported, setShowUnsupported] = useState(false);
  const [highlight, setHighlight] = useState<{ rowId: string } | "sandbox_notice" | null>(null);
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
  const { lockedReason, lockedCode, onAllowAccess, onOpenDevicesSettings } = props;
  const lockId = lockedReason != null ? lockNoticeId : undefined;
  const sandboxLock = lockedCode === "local_sandbox";
  const pending = Boolean(props.pending);
  const onlyThisComputer = props.computers.length === 1 && props.computers[0]?.kind === "this_computer";
  const select = sandboxLock ? props.onSwitchFromSandbox : lockedReason == null ? props.onSelect : undefined;
  const clearHighlight = () => setHighlight(null);
  const blockingLockId = (row: ComputerPickerRow) => !sandboxLock && !row.selected ? lockId : undefined;
  const reasonFor = (row: ComputerPickerRow) => {
    if (blockingLockId(row)) return lockedReason;
    if (row.action === "allow_access" && !onAllowAccess) {
      return t("composer.computer_picker_hint_vm_not_allowed", { setting: t("settings.devices.run_work") });
    }
    return row.reason;
  };
  const visibleRows = [
    ...sections.available, ...sections.needsSetup,
    ...(showInactive ? sections.inactive : []),
    ...(showUnsupported ? sections.unsupported : []),
  ];
  const highlightedRow = highlight && highlight !== "sandbox_notice" ? visibleRows.find((row) => row.id === highlight.rowId) : undefined;
  const reason = highlightedRow ? reasonFor(highlightedRow)
    : highlight === "sandbox_notice" && sandboxLock && props.onOpenSandboxSettings ? lockedReason : null;
  const renderRows = (rows: readonly ComputerPickerRow[]) => (
    <DropdownMenuRadioGroup value={props.selectedId ?? ""}>
      {rows.map((row) => {
        const lockId = blockingLockId(row);
        const access = row.action === "allow_access" && onAllowAccess;
        const settings = row.action && onOpenDevicesSettings;
        const action = lockId || row.selected ? null : access ? "allow_access" : settings ? "devices_settings" : null;
        const optionReason = reasonFor(row);
        const onActivate = pending || lockId || row.selected ? undefined
          : action === "allow_access" ? () => onAllowAccess?.(row.id)
            : action === "devices_settings" ? onOpenDevicesSettings
              : !row.disabled && select ? () => select(row.id) : undefined;
        return <ComputerOption key={row.id} row={row} action={action} lockId={lockId} pending={pending} reason={optionReason}
          onActivate={onActivate} onFocus={() => setHighlight(optionReason ? { rowId: row.id } : null)} />;
      })}
    </DropdownMenuRadioGroup>
  );

  return (
    <DropdownMenu onOpenChange={(open) => {
      setMenuOpen(open);
      clearHighlight();
      if (open) {
        setShowInactive(false);
        setShowUnsupported(false);
      }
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
        className={cn(COMPACT_MENU_CONTENT_CLASS, "flex w-80 min-w-0 max-w-(--available-width) max-h-[min(30rem,var(--available-height))] flex-col overflow-hidden")}
      >
        <div className={headingClass}>{t("composer.computer_picker_heading")}</div>
        {lockedReason != null ? (
          <ComputerLockNotice reason={lockedReason} code={lockedCode} pending={pending} onOpenSettings={props.onOpenSandboxSettings} onFocus={() => setHighlight("sandbox_notice")} />
        ) : null}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [scrollbar-width:thin]">
          {props.error ? (
            <>
              <p role="alert" className="px-2 py-1.5 text-xs text-gray-11">{t("composer.computer_picker_error")}</p>
              {props.onRetry ? (
                <DropdownMenuItem
                  nativeButton
                  render={<button type="button" />}
                  closeOnClick={false}
                  className={actionClass}
                  disabled={pending}
                  onClick={props.onRetry}
                  onFocus={clearHighlight}
                >
                  {t("composer.computer_picker_retry")}
                </DropdownMenuItem>
              ) : null}
            </>
          ) : props.loading && props.computers.length === 0 ? (
            <div role="status">
              <span className="sr-only">{t("composer.computer_picker_loading")}</span>
              {[0, 1, 2].map((row) => (
                <div key={row} className="flex h-9 items-center gap-2.5 px-2" aria-hidden="true">
                  <Skeleton className="size-4 shrink-0 rounded-sm motion-reduce:animate-none" />
                  <div className="min-w-0 flex-1"><Skeleton className="h-2.5 w-24 max-w-full rounded-sm motion-reduce:animate-none" /></div>
                  <Skeleton className="h-2 w-16 shrink-0 rounded-sm motion-reduce:animate-none" />
                  <span className="size-4 shrink-0" />
                </div>
              ))}
            </div>
          ) : null}
          {sections.available.length > 0 ? renderRows(sections.available) : null}
          {sections.needsSetup.length > 0 ? (
            <DropdownMenuGroup className={sections.available.length > 0 ? "mt-1" : undefined}>
              <DropdownMenuLabel className={headingClass} data-computer-group="needs_setup" data-testid="composer-computer-group-needs-setup">
                {t("composer.computer_picker_needs_setup")}
              </DropdownMenuLabel>
              {renderRows(sections.needsSetup)}
            </DropdownMenuGroup>
          ) : null}
          {sections.inactive.length > 0 ? (
            <div className={sections.available.length + sections.needsSetup.length > 0 ? "mt-1" : undefined}>
              <ComputerDisclosure
                label={t("composer.computer_picker_show_more", { count: sections.inactive.length })}
                expanded={showInactive}
                onToggle={() => { clearHighlight(); setShowInactive((open) => !open); }}
                onFocus={clearHighlight}
                disabled={pending}
                testId="composer-computer-show-more"
              />
              {showInactive ? (
                <DropdownMenuGroup>
                  <DropdownMenuLabel className={headingClass} data-testid="composer-computer-group-inactive">
                    {t("composer.computer_picker_inactive")}
                  </DropdownMenuLabel>
                  {renderRows(sections.inactive)}
                </DropdownMenuGroup>
              ) : null}
            </div>
          ) : null}
          {sections.unsupported.length > 0 ? (
            <div className={sections.available.length + sections.needsSetup.length + sections.inactive.length > 0 ? "mt-1" : undefined}>
              <ComputerDisclosure
                label={t("composer.computer_picker_unsupported", { count: sections.unsupported.length })}
                expanded={showUnsupported}
                onToggle={() => { clearHighlight(); setShowUnsupported((open) => !open); }}
                onFocus={clearHighlight}
                disabled={pending}
                testId="composer-computer-show-unsupported"
              />
              {showUnsupported ? renderRows(sections.unsupported) : null}
            </div>
          ) : null}
          {onlyThisComputer && !props.error ? (
            <p className="px-2 py-1.5 text-xs text-gray-11">{t("composer.computer_picker_empty")}</p>
          ) : null}
        </div>
        {lockId ? <span id={lockId} className="sr-only" aria-hidden="true">{lockedReason}</span> : null}
        {reason ? (
          <div data-testid="composer-computer-detail" aria-hidden="true" className="-mx-1.5 -mb-1.5 shrink-0 border-t border-border px-3.5 py-2 text-xs text-gray-11">
            {reason}
          </div>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
