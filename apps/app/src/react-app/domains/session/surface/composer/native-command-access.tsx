import type { NativeAccess, NativeApproval, PickerComputer } from "@openwork/types/computer-picker";
import { useRef, useState } from "react";
import { t } from "@/i18n";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

const names = { ask: "composer.native_ask", reads: "composer.native_checks", auto: "composer.native_auto", full: "composer.native_full" } as const;
export const approvalName = (mode: NativeApproval) => t(names[mode]);
export const approvalDetails = {
  ask: "composer.native_ask_detail", reads: "composer.native_checks_detail",
  auto: "composer.native_auto_detail", full: "composer.native_full_detail",
} as const;
const modes: NativeApproval[] = ["ask", "reads", "auto", "full"];
const durations: NativeAccess["duration"][] = ["15m", "hour", "chat", "persistent"];
export const durationLabels = { task: "composer.native_task", "15m": "composer.native_quarter", hour: "composer.native_hour", chat: "composer.native_chat", persistent: "composer.native_persistent" } as const;

export function NativeCommandAccess({ computer, name, unavailable, locked, onClose, onAccess }: {
  computer: PickerComputer; name: string; unavailable: boolean; locked: boolean; onClose(): void;
  onAccess(id: string, access: NativeAccess): void;
}) {
  const [mode, setMode] = useState<NativeApproval>(computer.accessMode ?? "ask");
  const [duration, setDuration] = useState<NativeAccess["duration"]>(computer.accessPersistent ? "persistent" : "15m");
  const cancel = useRef<HTMLButtonElement>(null);
  const elevated = computer.accessMode && computer.accessMode !== "ask";
  const task = elevated && computer.taskMode && locked;
  function apply(next: NativeApproval) {
    if (unavailable || !computer.accessVersion || (locked && next !== "ask")) return;
    onAccess(computer.id, { mode: next, duration, version: computer.accessVersion });
    onClose();
  }
  return <AlertDialog open onOpenChange={open => { if (!open) onClose(); }}>
    <AlertDialogContent initialFocus={cancel} className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
      <AlertDialogHeader>
        <AlertDialogTitle className="wrap-anywhere">{t("composer.native_approval_title", { computer: name })}</AlertDialogTitle>
        <AlertDialogDescription>{t(task ? "composer.native_task_scope" : "composer.native_scope")}</AlertDialogDescription>
      </AlertDialogHeader>
      <RadioGroup aria-label={t("composer.native_approvals")} value={mode} onValueChange={value => { if (modes.includes(value)) setMode(value); }}>
        {modes.map(id => <label key={id} className="flex items-start gap-3 py-1 text-sm">
          <RadioGroupItem value={id} className="mt-0.5" disabled={locked && id !== "ask"} />
          <span><span className="font-medium">{approvalName(id)}</span>
            <span className="block text-xs text-gray-11">{t(approvalDetails[id])}</span></span>
        </label>)}
      </RadioGroup>
      {mode !== "ask" && !locked ? <RadioGroup className="flex flex-wrap gap-4" aria-label={t("composer.native_duration")} value={duration}
        onValueChange={value => { if (durations.includes(value)) setDuration(value); }}>
        {durations.map(id => <label key={id} className="flex items-center gap-2 text-sm"><RadioGroupItem value={id} />{t(durationLabels[id])}</label>)}
      </RadioGroup> : null}
      {computer.accessExpires ? <p className="text-xs text-gray-11">{t("composer.native_until", { time: new Date(computer.accessExpires).toLocaleTimeString() })}</p> : null}
      {unavailable ? <p role="status">{t("composer.native_changed")}</p> : null}
      <AlertDialogFooter>
        {elevated ? <AlertDialogAction className="me-auto" variant="outline" disabled={unavailable} onClick={() => apply("ask")}>{t("composer.native_revoke")}</AlertDialogAction> : null}
        <AlertDialogCancel ref={cancel}>{t("common.cancel")}</AlertDialogCancel>
        {mode !== "ask" && !locked ? <AlertDialogAction disabled={unavailable} onClick={() => apply(mode)}>
          {t(mode === "full" ? "composer.native_grant" : "composer.native_save")}
        </AlertDialogAction> : null}
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
