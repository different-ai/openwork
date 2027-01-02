import type { NativeAccess, NativeApproval, PickerComputer } from "@openwork/types/computer-picker";
import { Check, ChevronDown, Clock3, Monitor, ShieldCheck, ShieldQuestion, ShieldAlert, Zap, LockOpen, MessageSquare } from "lucide-react";
import { useRef, useState } from "react";
import { currentLocale, t } from "@/i18n";
import { cn } from "@/lib/utils";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { SessionComputerTarget } from "./use-session-computer";

const names = { ask: "composer.native_ask", auto: "composer.native_auto", full: "composer.native_full" } as const;
export const approvalName = (mode: NativeApproval) => t(names[mode]);
const details = { ask: "composer.native_ask_detail", auto: "composer.native_auto_detail", full: "composer.native_full_detail" } as const;
const rowIcons = { ask: MessageSquare, auto: Zap, full: LockOpen };
const icons = { ask: ShieldQuestion, auto: ShieldCheck, full: ShieldAlert };
const modes: NativeApproval[] = ["ask", "auto", "full"];
const durations: NativeAccess["duration"][] = ["15m", "hour", "chat", "persistent"];
const labels = { "15m": "composer.native_quarter", hour: "composer.native_hour", chat: "composer.native_chat", persistent: "composer.native_persistent" } as const;

type AccessProps = {
  computer: PickerComputer; name: string; unavailable: boolean; locked: boolean; onClose(): void;
  onAccess(id: string, access: NativeAccess): void;
};

function AccessOptions({ computer, unavailable, locked, onClose, onAccess }: AccessProps) {
  const [mode, setMode] = useState<NativeApproval>(computer.accessMode ?? "ask");
  const [duration, setDuration] = useState<NativeAccess["duration"]>(computer.accessPersistent ? "persistent" : "15m");
  const elevated = computer.accessMode && computer.accessMode !== "ask";
  function apply(next: NativeApproval) {
    if (unavailable || !computer.accessVersion || (locked && next !== "ask")) return;
    onAccess(computer.id, { mode: next, duration, version: computer.accessVersion });
    onClose();
  }
  return <>
    <RadioGroup className="gap-0.5 px-2" aria-label={t("composer.native_approvals")} value={mode} onValueChange={value => { if (modes.includes(value)) setMode(value); }}>
      {modes.map(id => {
        const Icon = rowIcons[id];
        return <label key={id} className={cn("relative flex cursor-pointer items-start gap-2.5 rounded-xl px-3 py-2.5 text-sm transition-colors hover:bg-muted/65 has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-ring has-disabled:cursor-not-allowed has-disabled:opacity-50",
          mode === id && "bg-muted", mode === id && id === "full" && "bg-amber-2 hover:bg-amber-2")}>
          <Icon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground", mode === id && (id === "full" ? "text-amber-11" : "text-foreground"))} />
          <span className="min-w-0 flex-1"><span className="block font-medium leading-5">{approvalName(id)}</span>
            <span className="mt-0.5 block text-xs leading-4 text-muted-foreground">{t(details[id])}</span></span>
          {mode === id ? <Check size={16} aria-hidden="true" className="mt-0.5 shrink-0" /> : null}
          <RadioGroupItem value={id} className="absolute inset-0 size-full rounded-xl opacity-0 after:inset-0" disabled={locked && id !== "ask"} />
        </label>;
      })}
    </RadioGroup>
    {mode !== "ask" ? <div className="mx-4 mt-2 border-t border-border pt-3">
      <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Clock3 size={13} aria-hidden="true" />{t("composer.native_duration")}</div>
      <RadioGroup className="flex flex-wrap gap-1 rounded-xl bg-muted/75 p-1" aria-label={t("composer.native_duration")} value={duration}
        onValueChange={value => { if (durations.includes(value)) setDuration(value); }}>
        {durations.map(id => <label key={id} className={cn("relative flex min-h-7 flex-auto cursor-pointer items-center justify-center rounded-lg px-1.5 text-xs whitespace-nowrap text-muted-foreground hover:text-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring",
          id === duration && "bg-background font-medium text-foreground shadow-sm")}>
          <RadioGroupItem value={id} className="absolute inset-0 size-full rounded-lg opacity-0 after:inset-0" />{t(labels[id])}
        </label>)}
      </RadioGroup>
      {duration === "persistent" ? <p className="mt-2 text-xs text-muted-foreground">{t("composer.native_restart")}</p> : null}
    </div> : null}
    {computer.accessExpires ? <p className="mx-4 mt-2 text-xs text-muted-foreground">{t("composer.native_until", { time: new Date(computer.accessExpires).toLocaleTimeString(currentLocale()) })}</p> : null}
    {unavailable ? <p className="mx-4 mt-2 text-xs text-amber-11" role="status">{t("composer.native_changed")}</p> : null}
    <div className="flex flex-wrap items-center justify-end gap-1.5 p-3">
      {elevated ? <Button type="button" className="me-auto text-muted-foreground" size="sm" variant="ghost" disabled={unavailable} onClick={() => apply("ask")}>{t("composer.native_revoke")}</Button> : null}
      <Button type="button" variant="ghost" size="sm" onClick={onClose}>{t("common.cancel")}</Button>
      {mode !== "ask" ? <Button type="button" size="sm" disabled={locked || unavailable} onClick={() => apply(mode)}>{t(mode === "full" ? "composer.native_grant" : "composer.native_save")}</Button> : null}
    </div>
  </>;
}

function AccessHeading({ name }: { name: string }) {
  return <div className="flex items-center gap-2.5 px-4 pb-3 pt-4">
    <Monitor className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    <div className="min-w-0"><div className="text-sm font-semibold wrap-anywhere">{name}</div>
      <div className="text-xs font-normal leading-5 text-muted-foreground">{t("composer.native_approvals")}</div>
    </div>
  </div>;
}

export function NativeCommandAccess(props: AccessProps) {
  const title = useRef<HTMLHeadingElement>(null);
  return <AlertDialog open onOpenChange={open => { if (!open) props.onClose(); }}>
    <AlertDialogContent initialFocus={title} className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] gap-0 overflow-y-auto rounded-2xl p-0 data-[size=default]:max-w-[25rem] data-[size=default]:sm:max-w-[25rem]">
      <AlertDialogTitle ref={title} tabIndex={-1} className="outline-none"><AccessHeading name={props.name} /></AlertDialogTitle>
      <AlertDialogDescription className="sr-only">{t("composer.native_scope")}</AlertDialogDescription>
      <AccessOptions {...props} />
    </AlertDialogContent>
  </AlertDialog>;
}

type ApprovalTarget = Pick<SessionComputerTarget, "computers" | "selectedId" | "setAccess" | "stageAccess" | "pending" | "lockedReason" | "lockedCode" | "refresh">;

export function NativeApprovalControl({ target }: { target: ApprovalTarget }) {
  const [choice, setChoice] = useState<PickerComputer | null>(null);
  const computer = target.computers.find(c => c.native && c.accessVersion && c.selectable && !c.requiresReselection
    && c.id === target.selectedId);
  if (!computer || !target.setAccess) return null;
  const name = computer.name.replace(/ · Native shell$/, "");
  const label = target.computers.some(c => c.native && c.id !== computer.id && c.name === computer.name) ? `${name} (…${computer.id.slice(-6)})` : name;
  const mode = computer.accessMode ?? "ask";
  const Icon = icons[mode];
  const locked = !!target.lockedReason;
  const text = approvalName(mode);
  return <Popover open={!!choice} onOpenChange={open => { setChoice(open ? computer : null); if (open) target.refresh(); }}>
    <PopoverTrigger render={<Button type="button" size="sm" variant="ghost" disabled={target.pending || locked}
      data-testid="composer-native-mode"
      aria-label={`${t("composer.native_approval_title", { computer: label })}: ${text}`} title={locked ? target.lockedReason ?? undefined : label}
      className={cn("h-7 gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground", mode === "full" && "text-amber-11")} />}>
      <Icon aria-hidden="true" className="size-3.5" />{text}<ChevronDown aria-hidden="true" className="size-3" />
    </PopoverTrigger>
    <PopoverContent side="top" align="start" sideOffset={8} className="w-[25rem] gap-0 rounded-2xl p-0">
      <PopoverTitle className="sr-only">{t("composer.native_approval_title", { computer: label })}</PopoverTitle>
      <AccessHeading name={label} />
      {choice ? <AccessOptions computer={choice} name={label} locked={locked}
        unavailable={target.pending || computer.id !== choice.id || computer.name !== choice.name || computer.accessVersion !== choice.accessVersion}
        onClose={() => setChoice(null)} onAccess={target.setAccess} /> : null}
    </PopoverContent>
  </Popover>;
}

export function NativeCommandDecision({ target, request, disabled, respond }: {
  target?: ApprovalTarget; request?: { version: string; nonce: string }; disabled?: boolean;
  respond(decision: "once" | "reject"): void;
}) {
  const computer = request && target?.stageAccess && (!target.lockedReason || target.lockedCode === "busy")
    ? target.computers.find(c => c.native && c.selectable && !c.requiresReselection && c.accessVersion === request.version && c.accessMode === "ask") : undefined;
  const accepting = useRef(false);
  async function allowWithAuto() {
    if (!computer || !request || !target?.stageAccess || disabled || accepting.current) return;
    accepting.current = true;
    try {
      const staged = await target.stageAccess(computer.id, {
        mode: "auto", duration: "chat", version: request.version, afterApproval: request.nonce,
      });
      if (staged) respond("once");
    } finally { accepting.current = false; }
  }
  return <div className="flex flex-wrap items-center justify-end gap-2">
    <Button type="button" variant="ghost" size="sm" className="me-auto text-muted-foreground" disabled={disabled} onClick={() => respond("reject")}>{t("session.deny")}</Button>
    {computer ? <Button type="button" size="sm" variant="outline" disabled={disabled}
      title={t("composer.native_auto_hint")} data-testid="native-allow-auto" onClick={allowWithAuto}>{t("composer.native_once_auto")}</Button> : null}
    <Button type="button" size="sm" disabled={disabled} onClick={() => respond("once")}>{t("session.allow_once")}</Button>
  </div>;
}
