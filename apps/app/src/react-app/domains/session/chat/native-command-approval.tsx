import { ShieldCheck } from "lucide-react";
import { useRef, useState } from "react";
import type { NativeApproval, NativeDecision } from "@openwork/types/computer-picker";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { t } from "@/i18n";
import { ComposerApprovalPanel } from "@/react-app/design-system/composer-approval-panel";
import { revealHidden } from "../computer/private-value-why";
import { approvalDetails, approvalName, durationLabels } from "../surface/composer/native-command-access";

const modes: NativeApproval[] = ["ask", "reads", "auto", "full"];
const durations: NativeDecision["duration"][] = ["task", "15m", "hour", "chat", "persistent"];

export function NativeCommandApproval({ prompt, requestId, title, message, scope, disabled, respond, approve }: {
  prompt: NativeDecision["prompt"]; requestId: string; title: string; message: string; scope: string;
  disabled?: boolean; respond(decision: "once" | "reject"): void; approve(decision: NativeDecision): Promise<void>;
}) {
  const [mode, setMode] = useState<NativeApproval>("ask");
  const [duration, setDuration] = useState<NativeDecision["duration"]>(prompt.task ? "task" : "15m");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const busy = disabled || saving;
  const name = (id: NativeApproval) => id === "ask" ? t("composer.native_command_only") : approvalName(id);
  async function allow() {
    if (busy || submitting.current) return;
    if (mode === "ask") return respond("once");
    submitting.current = true;
    setError("");
    setSaving(true);
    try {
      await approve({ requestId, prompt, mode, duration });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("composer.native_continue_failed"));
      submitting.current = false;
      setSaving(false);
    }
  }
  return <ComposerApprovalPanel data-permission-approval="" role="group" aria-label={title}>
    <div className="space-y-2 px-4 py-3">
      <div className="flex items-start gap-2 text-sm font-medium leading-5 text-dls-text">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="wrap-anywhere">{title}</span>
      </div>
      <pre dir="ltr" className="max-h-36 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg bg-dls-hover/45 px-3 py-2 text-xs leading-5 text-dls-text">{revealHidden(scope, false).parts}</pre>
      <p className="text-xs leading-5 text-dls-secondary">{message}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Select value={mode} disabled={busy} onValueChange={id => { if (id) { setMode(id); setError(""); } }}>
          <SelectTrigger size="sm" aria-label={t("composer.native_approvals")}>{name(mode)}</SelectTrigger>
          <SelectContent align="start" className="w-auto min-w-52">
            {modes.map(id => <SelectItem key={id} value={id}>{name(id)}</SelectItem>)}
          </SelectContent>
        </Select>
        {mode !== "ask" ? <Select value={duration} disabled={busy} onValueChange={id => { if (id) { setDuration(id); setError(""); } }}>
          <SelectTrigger size="sm" aria-label={t("composer.native_duration")}>{t(durationLabels[duration])}</SelectTrigger>
          <SelectContent align="start" className="w-auto min-w-52">
            {durations.filter(id => prompt.task || id !== "task").map(id =>
              <SelectItem key={id} value={id}>{t(durationLabels[id])}</SelectItem>)}
          </SelectContent>
        </Select> : null}
        <div className="ms-auto flex flex-wrap justify-end gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => respond("reject")}>{t("session.deny")}</Button>
          <Button type="button" size="sm" disabled={busy} onClick={() => void allow()}>
            {t(mode === "ask" ? "session.allow_once" : mode === "full" ? "composer.native_grant" : "composer.native_continue")}
          </Button>
        </div>
      </div>
      {mode !== "ask" ? <p className="text-xs leading-5 text-dls-secondary">
        {t(mode === "auto" && duration === "task" ? "composer.native_task_auto" : approvalDetails[mode])} {t(duration === "task" ? "composer.native_task_scope" : "composer.native_scope")}
      </p> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  </ComposerApprovalPanel>;
}
