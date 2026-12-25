import type { DenExternalMcpConnection } from "../../../app/lib/den";
import { providerSetupProblem } from "../connections/connection-sign-in-problem";
import { currentLocale, t } from "@/i18n";

export type RecordedConnectorState = "Set up" | "Change setting" | "Sign in" | "Checking…" | "Ready" | "Couldn't verify" | "Not checked";

const RECORDED_STATE_LABELS: Record<RecordedConnectorState, string> = {
  "Set up": "extensions.row_action_set_up",
  "Change setting": "settings.change_setting",
  "Sign in": "extensions.row_action_sign_in",
  "Checking…": "extensions.mcp_check_pending",
  Ready: "connect.row_chip_ready",
  "Couldn't verify": "settings.couldnt_verify",
  "Not checked": "updates.not_checked",
};

export function recordedConnectorLabel(state: RecordedConnectorState): string {
  return t(RECORDED_STATE_LABELS[state]);
}

export type RecordedConnectorView = {
  checking?: boolean;
};

type Readiness = NonNullable<DenExternalMcpConnection["readiness"]>;

function signInFailure(readiness: Readiness | null | undefined) {
  return readiness?.status === "could_not_verify" && (readiness.failure === "sign_in_rejected" || readiness.failure === "sign_in_required");
}

export function recordedConnectorState(connection: DenExternalMcpConnection, view: RecordedConnectorView = {}): RecordedConnectorState | null {
  const readiness = connection.readiness;
  if (readiness === undefined) return null;
  if (connection.setupRequired || connection.issuerReviewRequired || (connection.credentialMode === "shared" && !connection.connected)) return "Set up";
  if (providerSetupProblem(connection)) return "Change setting";
  if (connection.needsReconnect) return "Sign in";
  if (view.checking) return "Checking…";
  if (readiness?.status === "ready") return "Ready";
  if (signInFailure(readiness)) return "Sign in";
  if (connection.credentialMode === "per_member" && !connection.connectedForMe) return "Sign in";
  return readiness ? "Couldn't verify" : "Not checked";
}

function formatTime(value: string) {
  return new Date(value).toLocaleString(currentLocale(), { dateStyle: "short", timeStyle: "short" });
}

export function recordedConnectorNote(connection: DenExternalMcpConnection, view: RecordedConnectorView = {}) {
  const state = recordedConnectorState(connection, view);
  const readiness = connection.readiness;
  if (state === "Change setting") return providerSetupProblem(connection)?.reason ?? "";
  if (state === "Checking…") return t("settings.checking_that_it_connects_and_its_tools");
  if (state === "Not checked") return t("settings.not_checked_yet");
  if (state === "Ready" && readiness) return t("settings.checked", { checked_at: formatTime(readiness.checkedAt) });
  if ((state === "Couldn't verify" || (state === "Sign in" && signInFailure(readiness))) && readiness) {
    const reason = readiness.reason ?? t("settings.the_last_check_didnt_pass");
    return readiness.lastSuccessfulAt ? t("settings.last_ready", { reason, last_successful_at: formatTime(readiness.lastSuccessfulAt) }) : reason;
  }
  if (state === "Sign in") return connection.credentialMode === "per_member" ? t("settings.sign_in_to_use_and_check_this") : t("settings.an_admin_needs_to_reconnect_this_connection");
  if (state === "Set up") return t("settings.an_admin_needs_to_finish_setting_this");
  return "";
}
