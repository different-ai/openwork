import { formatAutomationSchedule } from "@openwork/types/automation-schedule";
import type { AutomationRun, AutomationRunEvent } from "@openwork/types/automations";
import { denYourConnectionUrl } from "@/app/lib/den-dashboard-links";
import { currentLocale, t } from "@/i18n";

type RunReceiptState = Pick<AutomationRun, "status" | "error" | "attemptCount" | "startedAt">;

export function automationAttentionHint(items: readonly { automation: { state: string; name: string; needsAttentionReason?: { message: string } | null } }[]): string | undefined {
  const blocked = items.filter(({ automation }) => automation.state === "needs_attention");
  if (blocked.length === 0) return undefined;
  if (blocked.length > 1) return t("automations.automations_need_attention", { total: blocked.length });
  const { name, needsAttentionReason } = blocked[0].automation;
  return `${name}: ${needsAttentionReason?.message.trim() || t("connect.state_unavailable_label")}`;
}

type RunNotice = {
  variant: "default" | "destructive";
  title: string;
  message: string;
};

export function isMissedAutomationRun(run: RunReceiptState): boolean {
  return run.status === "skipped" && run.error?.code === "runner_unavailable" && run.attemptCount === 0 && run.startedAt == null;
}

export function automationRunNotice(run: RunReceiptState): RunNotice | null {
  if (!run.error) return null;
  if (run.status === "skipped" && run.error.code === "runner_unavailable") {
    if (isMissedAutomationRun(run)) {
      return {
        variant: "default",
        title: t("automations.run_missed"),
        message: t("automations.this_occurrence_never_started_keep_openwork", { message: run.error.message.trim() || t("automations.the_desktop_runner_was_unavailable") }),
      };
    }
    return {
      variant: "destructive",
      title: t("automations.run_interrupted"),
      message: t("automations.an_execution_attempt_or_start_was_recorded", { message: run.error.message }),
    };
  }
  if (run.error.code === "connection_action_required") {
    return { variant: "destructive", title: t("automations.connection_needed"), message: run.error.message };
  }
  return {
    variant: "destructive",
    title: run.status === "failed" && run.error.code === "lease_lost" ? t("automations.run_interrupted") : run.error.code,
    message: run.error.message,
  };
}

export function runStatusLabel(run: RunReceiptState) {
  const notice = automationRunNotice(run);
  if (notice && ((run.status === "skipped" && run.error?.code === "runner_unavailable")
    || (run.status === "failed" && run.error?.code === "lease_lost")
    || run.error?.code === "connection_action_required")) {
    return notice.title;
  }
  if (run.status === "skipped" && (run.error?.code === "model_access_lost" || run.error?.code === "provider_unavailable")) {
    return t("automations.skipped_model_unavailable");
  }
  return run.status === "succeeded" ? t("session.remote_task_completed") : run.status.replaceAll("_", " ");
}

export function automationRunConnectionFix(
  run: Pick<AutomationRun, "error">,
  events: readonly Pick<AutomationRunEvent, "type" | "payload">[],
  denBaseUrl: string,
): { label: string; url: string } | null {
  if (run.error?.code !== "connection_action_required") return null;
  const warning = [...events].reverse().find((event) => event.type === "warning" && event.payload.code === "connection_action_required");
  const { connectionId, connectionName, state } = warning?.payload ?? {};
  if (typeof connectionId !== "string" || typeof connectionName !== "string") return null;
  const url = denYourConnectionUrl(denBaseUrl, connectionId);
  return url ? { label: (state === "needs_connection" ? t("automations.connect", { connection_name: connectionName }) : t("automations.reconnect", { connection_name: connectionName })), url } : null;
}

export function formatAutomationTime(value: number | null | undefined) {
  return typeof value === "number" ? new Date(value).toLocaleString(currentLocale()) : "—";
}

export { formatAutomationSchedule };
