import { THIS_COMPUTER_ID, type PickerComputer, type PickerComputerKind } from "@openwork/types/computer-picker";
import { useId, useRef, useState } from "react";
import { Box, ChevronRight, Cloud, Laptop, LoaderCircle, Lock, Monitor, Plus, Terminal } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { NativeCommandAccess, approvalName } from "./native-command-access";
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
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { COMPACT_MENU_CONTENT_CLASS } from "../../sidebar/compact-menu-style";
import { computerPickerRows, isNativePickerComputer, type ComputerPickerRow } from "./computer-picker-model";
import type { SessionComputerTarget } from "./use-session-computer";

export type ComputerPickerProps = {
  computers: readonly PickerComputer[];
  remoteSessions?: readonly PickerComputer[];
  selectedId: string | null;
  onSelect: (computerId: string) => void;
  onAccess?: SessionComputerTarget["setAccess"];
  onAddComputer: () => void;
  unbound?: { label: string; status?: string | null; onClear?: () => void; reselect?: boolean; empty?: string };
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  pending?: boolean;
  lockedReason?: string | null;
  lockedCode?: SessionComputerTarget["lockedCode"];
  connection?: "connected" | "disconnected";
  onOpenSandboxSettings?: () => void;
  onSwitchFromSandbox?: (computerId: string) => void;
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

function ComputerOption({ row, lockId, pending, showSandboxMode, onSelect }: {
  row: ComputerPickerRow;
  lockId?: string;
  pending: boolean;
  showSandboxMode: boolean;
  onSelect?: (id: string) => void;
}) {
  const id = useId();
  const offline = row.code === "offline";
  const checked = row.selected && !row.requiresReselection;
  const disabled = Boolean(lockId) || (pending && !checked);
  const canSelect = !disabled && !row.disabled && !offline && !checked && Boolean(onSelect);
  const caption = row.status ?? row.meta;
  const differentiator = !offline && row.differentiator;
  const offlineKey = offline && row.differentiatorKey;
  const offlineLabel = row.differentiator ?? row.differentiatorKey ?? undefined;
  const mode = row.native ? t("composer.computer_picker_mode_native")
    : showSandboxMode && row.kind === "desktop" ? t("composer.computer_picker_mode_sandbox") : null;
  const labelIds = [`${id}-name`, mode && `${id}-mode`, offlineKey && `${id}-type`, caption !== row.name && `${id}-caption`].filter(Boolean);
  const iconClass = cn("size-4 shrink-0", offline && "text-gray-10!");
  const nameClass = cn("truncate", checked && "font-medium", offline ? "text-gray-11!" : "text-gray-12!");
  return (
    <PublicPart path="computers.picker.option" value={{ kind: row.kind, selected: checked, disabled: disabled || row.disabled || offline, shell: !!row.native }}>
      <DropdownMenuRadioItem
        aria-describedby={lockId}
        aria-description={row.native || row.section === "setup" ? row.reason ?? undefined : undefined}
        aria-labelledby={labelIds.join(" ")}
        data-testid="composer-computer-option"
        data-computer-id={row.id}
        data-computer-group={row.section}
        label={mode ? `${row.name} ${mode}` : row.name}
        value={row.id}
        aria-disabled={disabled || row.disabled || offline || undefined}
        disabled={disabled}
        closeOnClick={canSelect}
        onClick={() => { if (canSelect) onSelect?.(row.id); }}
        className={cn(
          rowClass,
          "ps-2 pe-2 [&_[data-slot=dropdown-menu-radio-item-indicator]_svg]:stroke-[1.5]",
          offline ? "data-disabled:opacity-100" : "data-disabled:opacity-55",
        )}
      >
        {row.native ? <Terminal size={16} strokeWidth={1.5} className={iconClass} aria-hidden="true" />
          : <ComputerKindIcon kind={row.kind} className={iconClass} />}
        {mode ? <span className="min-w-0 flex-1">
          <span id={`${id}-name`} className={cn("block", nameClass)} title={row.name}>{row.name}</span>
          <span id={`${id}-mode`} className="block text-xs text-gray-11!">{mode}</span>
        </span> : <span id={`${id}-name`} className={cn(
          nameClass, offlineKey ? "min-w-0 shrink" : "min-w-0 flex-1",
        )} title={row.name}>{row.name}</span>}
        {offlineKey ? (
          <span className="shrink-0 whitespace-nowrap text-xs text-gray-11!" title={offlineLabel} aria-hidden="true" data-testid="composer-computer-differentiator">
            {offlineKey}
          </span>
        ) : null}
        <span
          id={`${id}-caption`}
          className={cn(metaClass, offlineKey && "ms-auto", differentiator && "max-w-[60%]")}
          data-testid={offline ? "composer-computer-reason" : differentiator ? "composer-computer-differentiator" : undefined}
          title={row.reason ?? caption}
        >
          {caption}
        </span>
        <span className="size-4 shrink-0" aria-hidden="true" />
      </DropdownMenuRadioItem>
      {offlineKey ? <span id={`${id}-type`} className="sr-only" aria-hidden="true">{offlineLabel}</span> : null}
    </PublicPart>
  );
}

function ComputerLockNotice({ reason, code, pending, onOpenSettings }: {
  reason: string;
  code: ComputerPickerProps["lockedCode"];
  pending: boolean;
  onOpenSettings?: () => void;
}) {
  const sandbox = code === "local_sandbox";
  const required = code === "local_sandbox_required";
  const label = sandbox ? t("composer.computer_picker_lock_sandbox")
    : required ? t("composer.computer_picker_lock_sandbox_required") : reason;
  const attributes = {
    "data-testid": "composer-computer-lock",
    "aria-description": sandbox || required ? reason : undefined,
    title: reason,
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
        >
          {icon}
          <span className="min-w-0 flex-1 truncate text-xs text-gray-11!">{label}</span>
          <span className={metaClass}>{t("composer.computer_picker_sandbox_settings")}</span>
        </DropdownMenuItem>
      </div>
    );
  }
  return <div {...attributes} role="status" className={noticeClass}>
    {icon}<span className="min-w-0 truncate">{label}</span>
  </div>;
}

export function ComputerPicker(props: ComputerPickerProps) {
  const remote = props.remoteSessions?.length ? computerPickerRows({
    computers: props.remoteSessions, selectedId: props.selectedId, now: props.now ?? Date.now(), includeUndated: true,
    lockedReason: props.lockedReason, lockedCode: props.lockedCode,
  }) : null;
  const { sections, selected: bound } = computerPickerRows({
    computers: props.computers,
    includeUndated: Boolean(props.unbound),
    selectedId: props.selectedId,
    now: props.now ?? Date.now(),
    lockedReason: props.lockedReason,
    lockedCode: props.lockedCode,
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const [nativeChoice, setNativeChoice] = useState<ComputerPickerRow | null>(null);
  const [accessChoice, setAccessChoice] = useState<PickerComputer | null>(null);
  const configurable = props.computers.filter(c => c.native && c.accessVersion && c.selectable)
    .sort((a, b) => a.name.localeCompare(b.name));
  const elevated = configurable.filter(c => c.accessMode && c.accessMode !== "ask");
  const full = elevated.filter(c => c.accessMode === "full");
  const accessName = (computer: PickerComputer) => {
    const name = computer.name.replace(/ · Native shell$/, "");
    return configurable.some(c => c.id !== computer.id && c.name === computer.name) ? `${name} (…${computer.id.slice(-6)})` : name;
  };
  const trigger = useRef<HTMLButtonElement>(null);
  const accessLabel = full.length > 1 ? t("composer.native_multiple_full", { count: full.length })
    : full[0] ? t("composer.native_remote_full", { computer: accessName(full[0]) })
    : elevated.length ? t("composer.native_custom") : undefined;
  const cancelNative = useRef<HTMLButtonElement>(null);
  const { unbound } = props;
  const selected = remote?.selected ?? bound;
  const thisComputer = !unbound && (props.selectedId === null || props.selectedId === THIS_COMPUTER_ID);
  const name = unbound?.label ?? selected?.name
    ?? t(thisComputer ? "composer.computer_type_this_computer" : "composer.computer_picker_other_computer");
  const nativeSelected = !unbound && props.selectedId !== null && (selected?.native ?? isNativePickerComputer({ id: props.selectedId }));
  const nativeMode = t("composer.computer_picker_mode_native");
  const nativeStatus = nativeSelected ? (selected ? selected.status : t("composer.computer_picker_status_unavailable")) : null;
  const nativeReason = nativeSelected ? selected?.reason : null;
  const where = nativeSelected ? t("composer.computer_picker_native_tooltip", { computer: name })
    : thisComputer ? t("composer.computer_picker_tooltip_this") : t("composer.computer_picker_tooltip_other", { computer: name });
  const connection = props.connection
    ? props.connection === "connected" ? t("composer.computer_picker_app_connected") : t("composer.computer_picker_app_not_connected")
    : undefined;
  const status = unbound?.status || nativeStatus || connection;
  const targetName = nativeSelected ? `${name} (${nativeMode})` : name;
  const triggerLabel = connection
    ? t("composer.computer_picker_trigger_connection", { computer: targetName, connection })
    : t("composer.computer_picker_trigger", { computer: targetName });
  const lockNoticeId = useId();
  const { lockedReason, lockedCode } = props;
  const lockId = lockedReason != null ? lockNoticeId : undefined;
  const sandboxLock = lockedCode === "local_sandbox";
  const pending = Boolean(props.pending);
  const select = sandboxLock ? props.onSwitchFromSandbox : lockedReason == null ? props.onSelect : undefined;
  const nativeRows = sections.available.filter(row => row.native);
  const showSandboxMode = !unbound && nativeRows.length > 0;
  const canChooseNative = !unbound && !pending && !props.error && lockedReason == null;
  const currentNative = nativeRows.find(row => row.id === nativeChoice?.id);
  const canConfirmNative = canChooseNative && currentNative && !currentNative.disabled
    && (!currentNative.selected || currentNative.requiresReselection);

  const renderRows = (rows: readonly ComputerPickerRow[]) => (
    <DropdownMenuRadioGroup value={unbound?.reselect || selected?.requiresReselection ? "" : props.selectedId ?? ""}>
      {rows.map((row) => <ComputerOption
        key={row.id}
        row={unbound?.reselect && row.selected ? { ...row, selected: false } : row}
        lockId={(!sandboxLock || row.native) && (!row.selected || row.requiresReselection) ? lockId : undefined}
        pending={pending || (row.native === true && !canChooseNative)}
        showSandboxMode={showSandboxMode}
        onSelect={row.native ? () => setNativeChoice(row) : select}
      />)}
    </DropdownMenuRadioGroup>
  );

  return (
    <><PublicPart path="computers.picker" value={{ open: menuOpen, pending, locked: lockedReason != null }}>
    <DropdownMenu onOpenChange={(open) => {
      setMenuOpen(open);
      if (open) setShowInactive(false);
      props.onOpenChange?.(open);
    }}>
      <Tooltip disabled={menuOpen}>
        <DropdownMenuTrigger render={
          <TooltipTrigger render={
            <Button
              ref={trigger}
              variant="ghost"
              size="sm"
              data-testid="composer-computer-picker"
              data-computer-selected={props.selectedId ?? ""}
              aria-label={unbound ? "Choose computer" : triggerLabel}
              aria-description={unbound ? [name, status, lockedReason].filter(Boolean).join(". ")
                : [nativeStatus, nativeReason, lockedReason, accessLabel].filter(Boolean).join(". ") || undefined}
              aria-busy={props.pending ? true : undefined}
              className="titlebar-no-drag min-w-0 max-w-full shrink justify-start rounded-lg px-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-expanded:bg-muted motion-reduce:transition-none"
            >
              <span className="relative flex shrink-0">
                {props.pending ? (
                  <LoaderCircle size={16} strokeWidth={1.5} className={`${triggerIconClass} motion-safe:animate-spin`} aria-hidden="true" />
                ) : nativeSelected ? (
                  <Terminal size={16} strokeWidth={1.5} className={triggerIconClass} aria-hidden="true" />
                ) : selected || thisComputer ? (
                  <ComputerKindIcon kind={selected?.kind ?? "this_computer"} className={triggerIconClass} />
                ) : (
                  <Monitor size={16} strokeWidth={1.5} className={triggerIconClass} aria-hidden="true" />
                )}
                {status ? (
                  <span
                    aria-hidden="true"
                    className={cn("absolute -end-0.5 -top-0.5 size-1.5 rounded-full ring-1 ring-background", !unbound?.status && !nativeStatus && props.connection === "connected" ? "bg-green-9" : "bg-amber-9")}
                  />
                ) : null}
              </span>
              <span className="min-w-0 max-w-[clamp(4rem,18vw,9rem)] truncate">{name}</span>
              {nativeSelected ? <span className="shrink-0 text-xs">{nativeMode}</span> : null}
              {elevated.length ? <span className="truncate text-xs text-amber-11" title={elevated.map(c => c.name).join(", ")}>
                {accessLabel}
              </span> : null}
              {selected?.requiresReselection ? <span className="hidden shrink-0 text-xs sm:inline">{nativeStatus}</span> : null}
              {unbound?.status && <span className="hidden max-w-28 truncate text-xs md:inline" aria-hidden="true">{unbound.status}</span>}
            </Button>
          } />
        } />
        <TooltipContent>
          {nativeReason ?? (status ? t("composer.computer_picker_tooltip_status", { where, connection: status }) : where)}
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
        <PublicPart path="computers.picker.heading" value={{ label: remote ? "Use a shared folder in Cloud" : t("composer.computer_picker_heading") }}>
          {({ label }) => <div className={headingClass}>{label}</div>}
        </PublicPart>
        {lockedReason != null ? (
          <PublicPart path="computers.picker.lock" value={{ required: lockedCode === "local_sandbox_required" }}>
            <ComputerLockNotice reason={lockedReason} code={lockedCode} pending={pending} onOpenSettings={props.onOpenSandboxSettings} />
          </PublicPart>
        ) : null}
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain [scrollbar-width:thin]">
          {unbound?.onClear ? (
            <PublicPart path="computers.picker.clear" value={{ disabled: Boolean(lockedReason || pending) }}>
              <DropdownMenuRadioGroup value={props.selectedId ?? ""}>
                <DropdownMenuRadioItem className={rowClass} value="" disabled={Boolean(lockedReason || pending)} onClick={() => unbound.onClear?.()} closeOnClick>
                  <Cloud aria-hidden="true" size={16} strokeWidth={1.5} />No computer
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </PublicPart>
          ) : null}
          {unbound?.empty && !props.loading && !props.error && !props.computers.length ? <PublicPart path="computers.picker.empty" value={{}}>
            <p className="px-2 py-2 text-sm text-muted-foreground">{unbound.empty}</p>
          </PublicPart> : null}
          {props.error ? (
            <>
              <PublicPart path="computers.picker.error" value={{}}>
                <p role="alert" className="px-2 py-1.5 text-xs text-gray-11">{unbound ? props.error : t("composer.computer_picker_error")}</p>
              </PublicPart>
              {props.onRetry ? (
                <PublicPart path="computers.picker.retry" value={{ label: unbound ? "Refresh computers" : t("composer.computer_picker_retry"), disabled: pending }}>
                {({ label }) => <DropdownMenuItem
                  nativeButton
                  render={<button type="button" />}
                  closeOnClick={false}
                  className={actionClass}
                  disabled={pending}
                  onClick={props.onRetry}
                >
                  {label}
                </DropdownMenuItem>}
                </PublicPart>
              ) : null}
            </>
          ) : props.loading && props.computers.length === 0 ? (
            <PublicPart path="computers.picker.loading" value={{}}><div role="status">
              <span className="sr-only">{t("composer.computer_picker_loading")}</span>
              {[0, 1, 2].map((row) => (
                <div key={row} className="flex h-9 items-center gap-2.5 px-2" aria-hidden="true">
                  <Skeleton className="size-4 shrink-0 rounded-sm motion-reduce:animate-none" />
                  <div className="min-w-0 flex-1"><Skeleton className="h-2.5 w-24 max-w-full rounded-sm motion-reduce:animate-none" /></div>
                  <Skeleton className="h-2 w-16 shrink-0 rounded-sm motion-reduce:animate-none" />
                  <span className="size-4 shrink-0" />
                </div>
              ))}
            </div></PublicPart>
          ) : null}
          {sections.available.length > 0 ? renderRows(sections.available) : null}
          {unbound ? renderRows(sections.setup.filter(row => row.section === "setup")) : null}
          {remote ? <DropdownMenuGroup>
            <DropdownMenuSeparator />
            <PublicPart path="computers.picker.sessions" value={{ label: "Start a session on a computer" }}>
              {({ label }) => <DropdownMenuLabel className={headingClass}>{label}</DropdownMenuLabel>}
            </PublicPart>
            {renderRows([...remote.recent, ...remote.inactive])}
          </DropdownMenuGroup> : null}
          {props.onAccess && configurable.length > 0 ? <DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className={headingClass}>{t("composer.native_approvals")}</DropdownMenuLabel>
            {configurable.map(c => (
              <PublicPart key={c.id} path="computers.picker.approvals" value={{ disabled: pending }}>
                <DropdownMenuItem className={actionClass} data-testid="native-command-approvals"
                  disabled={pending} onClick={() => setAccessChoice(c)}>
                  <span className="truncate">{accessName(c)}</span>
                  <span className="ms-auto shrink-0 text-xs text-gray-11">{approvalName(c.accessMode ?? "ask")}</span>
                  <ChevronRight className="size-4" aria-hidden="true" />
                </DropdownMenuItem>
              </PublicPart>
            ))}
          </DropdownMenuGroup> : null}
          {sections.inactive.length > 0 ? (
            <div className={sections.available.length > 0 ? "mt-1" : undefined}>
              <PublicPart path="computers.picker.more" value={{ label: t("composer.computer_picker_show_more", { count: sections.inactive.length }), expanded: showInactive, disabled: pending }}>
              {({ label }) => <DropdownMenuItem
                className={actionClass}
                aria-expanded={showInactive}
                closeOnClick={false}
                onClick={() => setShowInactive((open) => !open)}
                disabled={pending}
                data-testid="composer-computer-show-more"
              >
                <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" className={cn("size-4 shrink-0 transition-transform motion-reduce:transition-none", showInactive && "rotate-90")} />
                <span className="truncate">{label}</span>
              </DropdownMenuItem>}
              </PublicPart>
              {showInactive ? (
                <DropdownMenuGroup>
                  <PublicPart path="computers.picker.inactive" value={{ label: t("composer.computer_picker_inactive") }}>
                    {({ label }) => <DropdownMenuLabel className={headingClass} data-testid="composer-computer-group-inactive">
                      {label}
                    </DropdownMenuLabel>}
                  </PublicPart>
                  {renderRows(sections.inactive)}
                </DropdownMenuGroup>
              ) : null}
            </div>
          ) : null}
        </div>
        {lockId ? <span id={lockId} className="sr-only" aria-hidden="true">{lockedReason}</span> : null}
        <div role="presentation" className="shrink-0">
          <DropdownMenuSeparator />
          <PublicPart path="computers.picker.add" value={{ label: t("composer.computer_picker_add"), Icon: Plus }}>
            {({ label, Icon }) => <DropdownMenuItem className={actionClass} data-testid="composer-computer-add" closeOnClick onClick={props.onAddComputer}>
              <Icon size={16} strokeWidth={1.5} aria-hidden="true" />
              <span className="truncate">{label}</span>
            </DropdownMenuItem>}
          </PublicPart>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
    </PublicPart>
    {accessChoice && props.onAccess ? <NativeCommandAccess computer={accessChoice} name={accessName(accessChoice)}
      unavailable={pending || !configurable.some(c => c.id === accessChoice.id && c.name === accessChoice.name && c.accessVersion === accessChoice.accessVersion)}
      locked={!!lockedReason} onClose={() => setAccessChoice(null)} onAccess={props.onAccess} /> : null}
    <AlertDialog open={nativeChoice !== null} onOpenChange={open => { if (!open) setNativeChoice(null); }}>
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" initialFocus={cancelNative} finalFocus={trigger}>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">{t("composer.computer_picker_native_title", {
            computer: nativeChoice?.differentiator ? `${nativeChoice.name} (${nativeChoice.differentiator})` : nativeChoice?.name ?? name,
          })}</AlertDialogTitle>
          <AlertDialogDescription>{t("composer.computer_picker_native_risk")}</AlertDialogDescription>
          {!canConfirmNative ? <p role="status" className="text-sm text-muted-foreground">
            {lockedReason ?? currentNative?.reason ?? t("composer.computer_picker_native_no_longer_available")}
          </p> : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancelNative}>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction disabled={!canConfirmNative} onClick={() => {
            if (!canConfirmNative) return;
            setNativeChoice(null);
            props.onSelect(currentNative.id);
          }}>{t("composer.computer_picker_native_confirm")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog></>
  );
}
