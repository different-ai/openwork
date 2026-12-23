import { formatAutomationSchedule } from "@openwork/types/automation-schedule";
import type { AutomationRun, AutomationRunEvent } from "@openwork/types/automations";
import { denYourConnectionUrl } from "@/app/lib/den-dashboard-links";
import { currentLocale } from "@/i18n";

type RunReceiptState = Pick<AutomationRun, "status" | "error" | "attemptCount" | "startedAt">;

export function automationAttentionHint(items: readonly { automation: { state: string; name: string; needsAttentionReason?: { message: string } | null } }[]): string | undefined {
  const blocked = items.filter(({ automation }) => automation.state === "needs_attention");
  if (blocked.length === 0) return undefined;
  if (blocked.length > 1) return `${blocked.length} automations need attention`;
  const { name, needsAttentionReason } = blocked[0].automation;
  return `${name}: ${needsAttentionReason?.message.trim() || "Needs attention"}`;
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
        title: "Run missed",
        message: `This occurrence never started. ${run.error.message.trim() || "The desktop runner was unavailable."} Keep OpenWork open, signed in, and your computer awake and connected for future runs.`,
      };
    }
    return {
      variant: "destructive",
      title: "Run interrupted",
      message: `An execution attempt or start was recorded for this run. Recorded cause: ${run.error.message}`,
    };
  }
  if (run.error.code === "connection_action_required") {
    return { variant: "destructive", title: "Connection needed", message: run.error.message };
  }
  return {
    variant: "destructive",
    title: run.status === "failed" && run.error.code === "lease_lost" ? "Run interrupted" : run.error.code,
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
    return "Skipped — model unavailable";
  }
  return run.status === "succeeded" ? "Completed" : run.status.replaceAll("_", " ");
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
  return url ? { label: `${state === "needs_connection" ? "Connect" : "Reconnect"} ${connectionName}`, url } : null;
}

export function formatAutomationTime(value: number | null | undefined) {
  return typeof value === "number" ? new Date(value).toLocaleString(currentLocale()) : "—";
}

export { formatAutomationSchedule };
