import { THIS_COMPUTER_ID, type PickerComputer, type PickerComputerKind } from "@openwork/types/computer-picker";
import { useId, useState } from "react";
import { Box, ChevronRight, Cloud, Laptop, LoaderCircle, Lock, Monitor, Plus } from "lucide-react";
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
import { COMPACT_MENU_CONTENT_CLASS } from "../../sidebar/compact-menu-style";
import { computerPickerRows, type ComputerPickerRow } from "./computer-picker-model";
import type { SessionComputerTarget } from "./use-session-computer";

export type ComputerPickerProps = {
  computers: readonly PickerComputer[];
  remoteSessions?: readonly PickerComputer[];
  selectedId: string | null;
  onSelect: (computerId: string) => void;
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

function ComputerOption({ row, lockId, pending, onSelect }: {
  row: ComputerPickerRow;
  lockId?: string;
  pending: boolean;
  onSelect?: (id: string) => void;
}) {
  const id = useId();
  const offline = row.code === "offline";
  const disabled = Boolean(lockId) || (pending && !row.selected);
  const canSelect = !disabled && !row.disabled && !offline && !row.selected && Boolean(onSelect);
  const caption = row.status ?? row.meta;
  const differentiator = !offline && row.differentiator;
  const offlineKey = offline && row.differentiatorKey;
  const offlineLabel = row.differentiator ?? row.differentiatorKey ?? undefined;
  const labelIds = [`${id}-name`, offlineKey && `${id}-type`, caption !== row.name && `${id}-caption`].filter(Boolean);
  return (
    <>
      <DropdownMenuRadioItem
        aria-describedby={lockId}
        aria-description={row.section === "setup" ? row.reason ?? undefined : undefined}
        aria-labelledby={labelIds.join(" ")}
        data-testid="composer-computer-option"
        data-computer-id={row.id}
        data-computer-group={row.section}
        label={row.name}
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
        <ComputerKindIcon kind={row.kind} className={cn("size-4 shrink-0", offline && "text-gray-10!")} />
        <span id={`${id}-name`} className={cn(
          offlineKey ? "min-w-0 shrink truncate" : "min-w-0 flex-1 truncate",
          row.selected && "font-medium", offline ? "text-gray-11!" : "text-gray-12!",
        )} title={row.name}>
          {row.name}
        </span>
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
    </>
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
  const { unbound } = props;
  const selected = remote?.selected ?? bound;
  const thisComputer = !unbound && (props.selectedId === null || props.selectedId === THIS_COMPUTER_ID);
  const name = unbound?.label ?? selected?.name
    ?? t(thisComputer ? "composer.computer_type_this_computer" : "composer.computer_picker_other_computer");
  const where = thisComputer ? t("composer.computer_picker_tooltip_this") : t("composer.computer_picker_tooltip_other", { computer: name });
  const connection = props.connection
    ? props.connection === "connected" ? t("composer.computer_picker_app_connected") : t("composer.computer_picker_app_not_connected")
    : undefined;
  const status = unbound?.status || connection;
  const triggerLabel = connection
    ? t("composer.computer_picker_trigger_connection", { computer: name, connection })
    : t("composer.computer_picker_trigger", { computer: name });
  const lockNoticeId = useId();
  const { lockedReason, lockedCode } = props;
  const lockId = lockedReason != null ? lockNoticeId : undefined;
  const sandboxLock = lockedCode === "local_sandbox";
  const pending = Boolean(props.pending);
  const select = sandboxLock ? props.onSwitchFromSandbox : lockedReason == null ? props.onSelect : undefined;
  const renderRows = (rows: readonly ComputerPickerRow[]) => (
    <DropdownMenuRadioGroup value={unbound?.reselect ? "" : props.selectedId ?? ""}>
      {rows.map((row) => <ComputerOption key={row.id} row={unbound?.reselect && row.selected ? { ...row, selected: false } : row} lockId={!sandboxLock && !row.selected ? lockId : undefined} pending={pending} onSelect={select} />)}
    </DropdownMenuRadioGroup>
  );

  return (
    <DropdownMenu onOpenChange={(open) => {
      setMenuOpen(open);
      if (open) setShowInactive(false);
      props.onOpenChange?.(open);
    }}>
      <Tooltip disabled={menuOpen}>
        <DropdownMenuTrigger render={
          <TooltipTrigger render={
            <Button
              variant="ghost"
              size="sm"
              data-testid="composer-computer-picker"
              data-computer-selected={props.selectedId ?? ""}
              aria-label={unbound ? t("session.choose_computer") : triggerLabel}
              aria-description={unbound ? [name, status, lockedReason].filter(Boolean).join(". ") : lockedReason ?? undefined}
              aria-busy={props.pending ? true : undefined}
              className="titlebar-no-drag min-w-0 max-w-full shrink justify-start rounded-lg px-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-expanded:bg-muted motion-reduce:transition-none"
            >
              <span className="relative flex shrink-0">
                {props.pending ? (
                  <LoaderCircle size={16} strokeWidth={1.5} className={`${triggerIconClass} motion-safe:animate-spin`} aria-hidden="true" />
                ) : selected || thisComputer ? (
                  <ComputerKindIcon kind={selected?.kind ?? "this_computer"} className={triggerIconClass} />
                ) : (
                  <Monitor size={16} strokeWidth={1.5} className={triggerIconClass} aria-hidden="true" />
                )}
                {status ? (
                  <span
                    aria-hidden="true"
                    className={cn("absolute -end-0.5 -top-0.5 size-1.5 rounded-full ring-1 ring-background", !unbound?.status && props.connection === "connected" ? "bg-green-9" : "bg-amber-9")}
                  />
                ) : null}
              </span>
              <span className="min-w-0 max-w-[clamp(4rem,18vw,9rem)] truncate">{name}</span>
              {unbound?.status && <span className="hidden max-w-28 truncate text-xs md:inline" aria-hidden="true">{unbound.status}</span>}
            </Button>
          } />
        } />
        <TooltipContent>
          {status ? t("composer.computer_picker_tooltip_status", { where, connection: status }) : where}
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
        <div className={headingClass}>{remote ? t("session.use_a_shared_folder_in_cloud") : t("composer.computer_picker_heading")}</div>
        {lockedReason != null ? (
          <ComputerLockNotice reason={lockedReason} code={lockedCode} pending={pending} onOpenSettings={props.onOpenSandboxSettings} />
        ) : null}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [scrollbar-width:thin]">
          {unbound?.onClear ? (
            <DropdownMenuRadioGroup value={props.selectedId ?? ""}>
              <DropdownMenuRadioItem className={rowClass} value="" disabled={Boolean(lockedReason || pending)} onClick={() => unbound.onClear?.()} closeOnClick>
                <Cloud aria-hidden="true" size={16} strokeWidth={1.5} />{t("session.no_computer")}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          ) : null}
          {unbound?.empty && !props.loading && !props.error && !props.computers.length ? <p className="px-2 py-2 text-sm text-muted-foreground">{unbound.empty}</p> : null}
          {props.error ? (
            <>
              <p role="alert" className="px-2 py-1.5 text-xs text-gray-11">{unbound ? props.error : t("composer.computer_picker_error")}</p>
              {props.onRetry ? (
                <DropdownMenuItem
                  nativeButton
                  render={<button type="button" />}
                  closeOnClick={false}
                  className={actionClass}
                  disabled={pending}
                  onClick={props.onRetry}
                >
                  {unbound ? t("session.refresh_computers") : t("composer.computer_picker_retry")}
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
          {unbound ? renderRows(sections.setup.filter(row => row.section === "setup")) : null}
          {remote ? <DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className={headingClass}>{t("session.start_a_session_on_a_computer")}</DropdownMenuLabel>
            {renderRows([...remote.recent, ...remote.inactive])}
          </DropdownMenuGroup> : null}
          {sections.inactive.length > 0 ? (
            <div className={sections.available.length > 0 ? "mt-1" : undefined}>
              <DropdownMenuItem
                className={actionClass}
                aria-expanded={showInactive}
                closeOnClick={false}
                onClick={() => setShowInactive((open) => !open)}
                disabled={pending}
                data-testid="composer-computer-show-more"
              >
                <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" className={cn("size-4 shrink-0 transition-transform motion-reduce:transition-none", showInactive && "rotate-90")} />
                <span className="truncate">{t("composer.computer_picker_show_more", { count: sections.inactive.length })}</span>
              </DropdownMenuItem>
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
        </div>
        {lockId ? <span id={lockId} className="sr-only" aria-hidden="true">{lockedReason}</span> : null}
        <div role="presentation" className="shrink-0">
          <DropdownMenuSeparator />
          <DropdownMenuItem className={actionClass} data-testid="composer-computer-add" closeOnClick onClick={props.onAddComputer}>
            <Plus size={16} strokeWidth={1.5} aria-hidden="true" />
            <span className="truncate">{t("composer.computer_picker_add")}</span>
          </DropdownMenuItem>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
