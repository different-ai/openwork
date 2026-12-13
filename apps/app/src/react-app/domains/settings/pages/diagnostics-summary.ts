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
    return { tone: "neutral", label: t("settings.advanced.checking"), detail: t("settings.advanced.tools_check") };
  }
  if (!input.signedIn) {
    return { tone: "neutral", label: t("den.signed_out"), detail: t("den.organization_tools_signin") };
  }
  if (!input.orgSelected) {
    return { tone: "neutral", label: t("den.no_organization"), detail: t("settings.advanced.choose_org") };
  }
  if (!input.health) {
    return {
      tone: "neutral",
      label: t("updates.not_checked"),
      detail: input.canCheck
        ? t("settings.advanced.check_tools")
        : t("settings.advanced.after_connect"),
    };
  }
  const summary = cloudMcpDisplaySummary({
    signedIn: true,
    orgSelected: true,
    connecting: false,
    health: input.health,
  });
  if (summary.status === "ready") {
    return { tone: "ready", label: t("settings.advanced.working"), detail: t("settings.advanced.tools_ready") };
  }
  if (summary.status === "disabled") {
    return { tone: "neutral", label: t("settings.advanced.off"), detail: t("settings.advanced.tools_off") };
  }
  return {
    tone: "error",
    label: t("connect.state_unavailable_label"),
    detail: t("settings.advanced.report_help", { stage: summary.stageLabel }),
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
