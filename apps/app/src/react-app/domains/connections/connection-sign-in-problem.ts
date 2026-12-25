import type { DenConnectionReadinessFailure, DenExternalMcpConnection } from "../../../app/lib/den";
import { t } from "@/i18n";

const PROVIDER_SETTINGS_PAGES: Record<string, string | null> = {
  get "api.slack.com"() { return t("connections.open_slack_app_settings"); },
};

export type ProviderSettingsLink = { url: string; label: string };

export function providerSettingsLink(value: unknown, connectionName: string): ProviderSettingsLink | null {
  if (typeof value !== "string" || !value.trim()) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (!Object.hasOwn(PROVIDER_SETTINGS_PAGES, url.hostname)) return null;
  const label = PROVIDER_SETTINGS_PAGES[url.hostname] ?? t("connections.open_settings", { connection_name: connectionName.trim() || "service" });
  return { url: url.toString(), label };
}

const FALLBACK_REASONS: Partial<Record<DenConnectionReadinessFailure, string>> = {
  get provider_setup_required() { return t("connections.the_service_needs_a_setting_changed_before"); },
  get sign_in_rejected() { return t("connections.the_service_did_not_accept_the_sign"); },
  get sign_in_required() { return t("connections.sign_in_did_not_finish_try_again"); },
};

export type ConnectionSignInProblem = {
  failure: DenConnectionReadinessFailure | null;
  reason: string;
  settings: ProviderSettingsLink | null;
};

type ProblemConnection = Pick<DenExternalMcpConnection, "name" | "readiness">;

function problemFrom(connection: ProblemConnection): ConnectionSignInProblem | null {
  const readiness = connection.readiness;
  if (!readiness || readiness.status !== "could_not_verify") return null;
  const failure = readiness.failure ?? null;
  const reason = readiness.reason?.trim() || (failure ? FALLBACK_REASONS[failure] : undefined) || t("connections.the_last_sign_in_did_not_connect");
  return {
    failure,
    reason,
    settings: failure === "provider_setup_required" ? providerSettingsLink(readiness.providerSettingsUrl, connection.name) : null,
  };
}

export function providerSetupProblem(connection: ProblemConnection): ConnectionSignInProblem | null {
  const problem = problemFrom(connection);
  return problem?.failure === "provider_setup_required" ? problem : null;
}

export type ConnectAttempt = {
  startedAt: number;
  previousCheckedAt: string | null;
};

const CLOCK_SKEW_MS = 60_000;

export type ConnectPollOutcome =
  | { kind: "connected" }
  | { kind: "failed"; problem: ConnectionSignInProblem }
  | { kind: "waiting" };

export function connectPollOutcome(
  match: (ProblemConnection & Pick<DenExternalMcpConnection, "connectedForMe" | "connectedAt">) | undefined,
  attempt: ConnectAttempt,
  options: { previousConnectedAt: string | null; reconnectPending: boolean },
): ConnectPollOutcome {
  if (!match) return { kind: "waiting" };
  if (match.connectedForMe && !options.reconnectPending && typeof match.connectedAt === "string"
    && match.connectedAt.length > 0 && (!options.previousConnectedAt || match.connectedAt > options.previousConnectedAt)) {
    return { kind: "connected" };
  }
  const readiness = match.readiness;
  if (!readiness || readiness.status !== "could_not_verify" || readiness.checkedAt === attempt.previousCheckedAt) return { kind: "waiting" };
  const checkedAt = Date.parse(readiness.checkedAt);
  if (!Number.isFinite(checkedAt) || checkedAt < attempt.startedAt - CLOCK_SKEW_MS) return { kind: "waiting" };
  const problem = problemFrom(match);
  return problem ? { kind: "failed", problem } : { kind: "waiting" };
}
