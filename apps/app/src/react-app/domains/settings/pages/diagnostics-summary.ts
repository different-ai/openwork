import { t } from "@/i18n";
import type { OpenworkCloudMcpHealth } from "@/app/lib/openwork-server";
import { cloudMcpDisplaySummary } from "@/react-app/domains/connections/cloud-mcp-reconciler";

export type DiagnosticsSummary = {
  tone: "ready" | "warning" | "neutral" | "error";
  label: string;
  detail: string;
};

const DIAGNOSTIC_STAGE_KEYS: Record<string, string> = {
  "Sign in required": "settings.diagnostics.stage_sign_in",
  "Select an organization": "settings.diagnostics.stage_select_org",
  "Agent access disabled": "settings.diagnostics.stage_access_disabled",
  "Current model access not checked": "settings.diagnostics.stage_model_unchecked",
  "Agent access ready": "settings.diagnostics.stage_access_ready",
  "Couldn’t apply Cloud access to this workspace": "settings.diagnostics.stage_apply_failed",
  "Cloud authentication expired": "settings.diagnostics.stage_auth_expired",
  "Cloud endpoint tools are missing": "settings.diagnostics.stage_tools_missing",
  "Cloud tools weren’t registered": "settings.diagnostics.stage_not_registered",
  "Current model can’t use Cloud tools": "settings.diagnostics.stage_model_no_tools",
  "OpenWork components need updating": "settings.diagnostics.stage_update",
  "Agent instructions are out of date": "settings.diagnostics.stage_instructions",
  "Cloud connection unavailable": "settings.diagnostics.stage_connection",
};

function diagnosticStageLabel(label: string) {
  const key = DIAGNOSTIC_STAGE_KEYS[label];
  return key ? t(key) : label;
}

export function summarizeDiagnostics(input: {
  checking: boolean;
  canCheck: boolean;
  signedIn: boolean;
  orgSelected: boolean;
  health: OpenworkCloudMcpHealth | null;
}): DiagnosticsSummary {
  if (input.checking && !input.health) {
    return { tone: "neutral", label: t("settings.diagnostics.checking"), detail: t("settings.diagnostics.checking_detail") };
  }
  if (!input.signedIn) {
    return { tone: "neutral", label: t("den.signed_out"), detail: t("den.organization_tools_signin") };
  }
  if (!input.orgSelected) {
    return { tone: "neutral", label: t("den.no_organization"), detail: t("settings.diagnostics.no_org_detail") };
  }
  if (!input.health) {
    return {
      tone: "neutral",
      label: t("settings.diagnostics.not_checked"),
      detail: input.canCheck
        ? t("settings.diagnostics.check_tools")
        : t("settings.diagnostics.check_when_connected"),
    };
  }
  const summary = cloudMcpDisplaySummary({
    signedIn: true,
    orgSelected: true,
    connecting: false,
    health: input.health,
  });
  if (summary.status === "ready") {
    return { tone: "ready", label: t("settings.diagnostics.working"), detail: t("settings.diagnostics.working_detail") };
  }
  if (summary.status === "disabled") {
    return { tone: "neutral", label: t("settings.ai.turned_off"), detail: t("settings.diagnostics.turned_off_detail") };
  }
  return {
    tone: "error",
    label: t("den.needs_attention"),
    detail: t("settings.diagnostics.support_detail", { stage: diagnosticStageLabel(summary.stageLabel) }),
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
