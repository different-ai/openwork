import { t } from "@/i18n";
import type { OpenworkCloudMcpHealth } from "@/app/lib/openwork-server";
import { cloudMcpDisplaySummary } from "@/react-app/domains/connections/cloud-mcp-reconciler";

export type DiagnosticsSummary = {
  tone: "ready" | "warning" | "neutral" | "error";
  label: string;
  detail: string;
};

export function summarizeDiagnostics(input: {
  checking: boolean;
  canCheck: boolean;
  signedIn: boolean;
  orgSelected: boolean;
  health: OpenworkCloudMcpHealth | null;
}): DiagnosticsSummary {
  if (input.checking && !input.health) {
    return { tone: "neutral", label: t("settings.checking"), detail: t("settings.checking_your_connected_tools") };
  }
  if (!input.signedIn) {
    return { tone: "neutral", label: t("connect.diagnostics_probe_code_signed_out"), detail: t("den.organization_tools_signin") };
  }
  if (!input.orgSelected) {
    return { tone: "neutral", label: t("den.no_organization"), detail: t("settings.choose_an_organization_to_use_connected_tools") };
  }
  if (!input.health) {
    return {
      tone: "neutral",
      label: t("updates.not_checked"),
      detail: input.canCheck
        ? t("settings.check_whether_your_connected_tools_are_working")
        : t("settings.the_check_runs_once_this_workspace_is"),
    };
  }
  const summary = cloudMcpDisplaySummary({
    signedIn: true,
    orgSelected: true,
    connecting: false,
    health: input.health,
  });
  if (summary.status === "ready") {
    return { tone: "ready", label: t("session.subagent_tracker_working_prefix"), detail: t("settings.your_connected_tools_are_ready_to_use") };
  }
  if (summary.status === "disabled") {
    return { tone: "neutral", label: t("common.turned_off"), detail: t("settings.connected_tools_are_turned_off_for_this") };
  }
  return {
    tone: "error",
    label: t("connect.state_unavailable_label"),
    detail: t("settings.copy_the_report_and_send_it_to", { stage_label: summary.stageLabel }),
  };
}

export function diagnosticsVersionLine(input: {
  appVersion: string | null;
  health: OpenworkCloudMcpHealth | null;
}): string | null {
  const parts: string[] = [];
  const reported = input.health?.compatibility?.openwork.app?.version;
  const app = input.appVersion?.trim() || (typeof reported === "string" ? reported.trim() : "");
  if (app) parts.push(`OpenWork ${app.startsWith("v") ? app : `v${app}`}`);
  const engine = input.health?.compatibility?.opencode.actualVersion?.trim();
  if (engine) parts.push(`OpenCode ${engine}`);
  return parts.length > 0 ? parts.join(", ") : null;
}
