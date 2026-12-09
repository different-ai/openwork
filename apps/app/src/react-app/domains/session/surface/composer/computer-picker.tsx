import { THIS_COMPUTER_ID, type PickerComputer, type PickerComputerKind } from "@openwork/types/computer-picker";
import { useId } from "react";
import { Box, ChevronDown, Cloud, Laptop, LoaderCircle, Lock, Monitor } from "lucide-react";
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
import { t } from "@/i18n";
import { computerPickerRows, type ComputerPickerRow } from "./computer-picker-model";

export type ComputerPickerProps = {
  computers: readonly PickerComputer[];
  selectedId: string | null;
  onSelect: (computerId: string) => void;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  pending?: boolean;
  lockedReason?: string | null;
  onOpenChange?: (open: boolean) => void;
  now?: number;
  fallbackName?: string;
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
const triggerIconClass = "size-4 shrink-0";

function ComputerOption({ row, onSelect }: { row: ComputerPickerRow; onSelect: ComputerPickerProps["onSelect"] }) {
  const details = row.reason ?? row.description;
  return (
    <DropdownMenuRadioItem
      value={row.id}
      label={row.name}
      disabled={row.disabled}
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
        <span className={row.group === "recent" ? "block truncate font-medium text-popover-foreground" : "block truncate text-muted-foreground"} title={row.name}>
          {row.name}
        </span>
        <span className="block whitespace-normal break-words text-xs text-muted-foreground">
          {row.differentiator ? (
            <>
              <span data-testid="composer-computer-differentiator">{row.differentiator}</span>
              {" · "}
            </>
          ) : null}
          {details}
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
  const boundElsewhere = props.selectedId !== null && props.selectedId !== THIS_COMPUTER_ID;
  const name = selected?.name ?? props.fallbackName
    ?? (boundElsewhere ? t("composer.computer_picker_other_computer") : t("composer.computer_type_this_computer"));
  const lockId = useId();
  const triggerLabel = t("composer.computer_picker_trigger", { computer: name });
  const hasBothGroups = recent.length > 0 && inactive.length > 0;
  const onlyThisComputer = props.computers.length === 1 && props.computers[0]?.kind === "this_computer";

  return (
    <DropdownMenu onOpenChange={props.onOpenChange}>
      <DropdownMenuTrigger
        data-testid="composer-computer-picker"
        data-computer-selected={props.selectedId ?? ""}
        aria-label={triggerLabel}
        aria-busy={props.pending ? true : undefined}
        title={triggerLabel}
        className="inline-flex h-9 min-w-0 max-w-full items-center gap-1 rounded-md px-1.5 text-xs font-medium text-gray-10 transition-colors hover:bg-gray-3 hover:text-gray-12 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-gray-3 aria-expanded:text-gray-12 motion-reduce:transition-none"
      >
        {props.pending ? (
          <LoaderCircle size={16} strokeWidth={1.5} className={`${triggerIconClass} motion-safe:animate-spin`} aria-hidden="true" />
        ) : selected ? (
          <ComputerKindIcon kind={selected.kind} className={triggerIconClass} />
        ) : (
          <Monitor size={16} strokeWidth={1.5} className={triggerIconClass} aria-hidden="true" />
        )}
        <span className="min-w-0 max-w-36 truncate">{name}</span>
        <ChevronDown size={16} strokeWidth={1.5} className={triggerIconClass} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        data-composer-computer-menu=""
        aria-describedby={props.lockedReason ? lockId : undefined}
        className="max-h-[min(24rem,var(--available-height))] w-80 min-w-0 max-w-(--available-width)"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className={headingClass}>{t("composer.computer_picker_heading")}</DropdownMenuLabel>
          {props.lockedReason ? (
            <div id={lockId} role="status" className="flex items-start gap-2 px-2 py-1.5 text-xs text-muted-foreground">
              <Lock size={16} strokeWidth={1.5} className="shrink-0" aria-hidden="true" />
              <span>{props.lockedReason}</span>
            </div>
          ) : null}
          {props.error ? (
            <>
              <p role="alert" className="px-2 py-1.5 text-xs text-muted-foreground">{t("composer.computer_picker_error")}</p>
              {props.onRetry ? (
                <DropdownMenuItem
                  nativeButton
                  render={<button type="button" />}
                  closeOnClick={false}
                  className="min-h-10 w-full rounded-lg px-2 py-1.5 text-sm"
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
                  {recent.map((row) => <ComputerOption key={row.id} row={row} onSelect={props.onSelect} />)}
                </DropdownMenuGroup>
              ) : null}
              {hasBothGroups ? <DropdownMenuSeparator className="mx-2 my-1" /> : null}
              {inactive.length > 0 ? (
                <DropdownMenuGroup>
                  <DropdownMenuLabel className={headingClass} data-testid="composer-computer-group-inactive">
                    {t("composer.computer_picker_inactive")}
                  </DropdownMenuLabel>
                  {inactive.map((row) => <ComputerOption key={row.id} row={row} onSelect={props.onSelect} />)}
                </DropdownMenuGroup>
              ) : null}
            </DropdownMenuRadioGroup>
          ) : null}
          {onlyThisComputer && !props.error ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">{t("composer.computer_picker_empty")}</p>
          ) : null}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
