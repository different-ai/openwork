type UpdateStorage = Pick<Storage, "getItem" | "removeItem" | "setItem">;
type Properties = Record<string, string | number | null>;
type Capture = (event: string, properties: Properties) => void;
const REPORTED_INSTALL_KEY = "openwork.analytics.reportedInstall";
const LEGACY_PENDING_UPDATE_KEY = "openwork.analytics.pendingUpdate";
const POLICY_READ_KEY = "openwork.analytics.policyRead";
const POLICY_DEFERRAL_KEY = "openwork.analytics.policyDeferral";

const UPDATE_TRIGGERS = ["launch", "interval", "focus", "online", "visibility", "manual", "channel_change", "install_preflight", "onboarding", "quit", "recovery"] as const;
const UPDATE_STAGES = ["check", "download", "verify", "stage", "install", "apply"] as const;
const UPDATE_REASONS = [
  "offline", "dns", "tls", "http_4xx", "http_5xx", "timeout", "signature", "checksum", "permission",
  "read_only_location", "disk_full", "missing_asset", "manifest_mismatch", "invalid_manifest",
  "native_updater_unavailable", "updater_unavailable", "cancelled", "policy_blocked", "policy_read_timed_out", "policy_read_failed", "policy_read_interrupted", "unsupported_os",
  "invalid_target", "no_update_available", "not_staged", "staged_channel_conflict", "apply_version_mismatch",
  "bridge_unavailable", "version_unavailable", "release_inventory_invalid", "unknown",
] as const;
const RESPONSIBLE = ["openwork", "provider", "user_account", "user_action", "unknown"] as const;

export type UpdateTrigger = typeof UPDATE_TRIGGERS[number];
export type UpdateAttempt = { readonly id: string; readonly trigger: UpdateTrigger };
export type UpdateCheckResult = "up_to_date" | "offered" | "blocked" | "unsupported" | "skipped" | "failed";
type UpdateAction = "check" | "download" | "install";
type FailureOptions = {
  target?: string | null;
  stage?: typeof UPDATE_STAGES[number];
  reason?: typeof UPDATE_REASONS[number];
  responsible?: typeof RESPONSIBLE[number];
};

export function analyticsVersion(version: unknown): string | null {
  return typeof version === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version) ? version : null;
}

function uuid(value: unknown): string | null {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value : null;
}

function enumValue<T extends string>(values: readonly T[], value: unknown): T | undefined {
  return values.find((candidate) => candidate === value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

export function createUpdateAnalytics(
  storage: () => UpdateStorage | undefined,
  capture: Capture,
  policyReportingEnabled: () => boolean = () => false,
) {
  const offered = new Set<string>();
  const failed = new Set<string>();
  let suppressed = 0;
  let lastCheckResult: string | null = null;
  let launchVerified = false;
  const policyReportingState = new Map<string, string>();
  let suppressedPolicyReadId: string | undefined;
  const getPolicyState = (key: string) => {
    try {
      return policyReportingState.get(key) ?? storage()?.getItem(key);
    } catch {
      return undefined;
    }
  };
  const setPolicyState = (key: string, value: string) => {
    try {
      const store = storage();
      if (!store) return false;
      store.setItem(key, value);
      if (store.getItem(key) !== value) return false;
      policyReportingState.set(key, value);
      return true;
    } catch {
      return false;
    }
  };
  const attempt = (trigger: UpdateTrigger): UpdateAttempt => ({ id: crypto.randomUUID(), trigger });
  const attemptProps = (current: string | null, context: UpdateAttempt, target: unknown): Properties => ({
    current_version: analyticsVersion(current), target_version: analyticsVersion(target),
    attempt_id: context.id, trigger: context.trigger,
  });
  const send = (event: string, props: Properties) => {
    capture(event, { ...props, ...(suppressed ? { suppressed_failures: suppressed } : {}) });
    suppressed = 0;
  };
  const failure = (current: string | null, action: UpdateAction, context: UpdateAttempt, response?: unknown, fallback: FailureOptions = {}) => {
    const detail = record(record(response).telemetry);
    const target = "targetVersion" in detail ? detail.targetVersion : fallback.target;
    const stage = enumValue(UPDATE_STAGES, detail.stage) ?? fallback.stage ?? action;
    const policyReadError = record(response).policyReadError;
    const reason = policyReadError === "timeout" ? "policy_read_timed_out" : policyReadError === "unreadable" ? "policy_read_failed"
      : enumValue(UPDATE_REASONS, detail.failure_reason) ?? fallback.reason ?? "unknown";
    const responsible = enumValue(RESPONSIBLE, detail.responsible) ?? fallback.responsible ?? "unknown";
    const key = JSON.stringify([analyticsVersion(target), stage, reason]);
    if (failed.has(key)) {
      suppressed += 1;
    } else {
      failed.add(key);
      send("update_failed", {
        ...attemptProps(current, context, target), attempt_id: uuid(detail.attemptId) ?? context.id,
        reason: `${action}_failed`, stage, failure_reason: reason, responsible,
      });
    }
    return key;
  };
  const checked = (current: string | null, context: UpdateAttempt, result: UpdateCheckResult, target?: unknown, failureKey?: string) => {
    const key = JSON.stringify([result, analyticsVersion(target), failureKey]);
    if (lastCheckResult === key) return;
    lastCheckResult = key;
    send("update_check_finished", { ...attemptProps(current, context, target), result });
  };
  const verifyPending = (version: string, pending: unknown) => {
    const value = record(pending);
    const previous = analyticsVersion(value.currentVersion);
    const target = analyticsVersion(value.targetVersion);
    const id = uuid(value.attemptId);
    const trigger = enumValue(UPDATE_TRIGGERS, value.trigger);
    if (!previous || !target || previous === target || !id || !trigger) return false;
    try {
      const store = storage();
      if (store?.getItem(REPORTED_INSTALL_KEY) === id) return true;
      store?.setItem(REPORTED_INSTALL_KEY, id);
    } catch { }
    const context = { id, trigger };
    if (version === target) {
      send("update_installed", { ...attemptProps(version, context, target), previous_version: previous });
    } else {
      failure(version, "install", context, undefined, { target, stage: "apply", reason: "apply_version_mismatch" });
    }
    return true;
  };

  return {
    attempt,
    checked,
    checkFailed(current: string | null, context: UpdateAttempt, response?: unknown, fallback: FailureOptions = {}) {
      const detail = record(record(response).telemetry);
      const target = "targetVersion" in detail ? detail.targetVersion : fallback.target;
      const reason = detail.failure_reason ?? fallback.reason;
      const outcome = reason === "policy_blocked" ? "blocked"
        : reason === "staged_channel_conflict" ? "skipped"
        : reason === "bridge_unavailable" ? "unsupported"
        : "failed";
      checked(current, context, outcome, target, failure(current, "check", context, response, fallback));
    },
    offered(current: string | null, context: UpdateAttempt, target: string | null | undefined) {
      target = analyticsVersion(target);
      if (!target || offered.has(target)) return;
      offered.add(target);
      send("update_offered", attemptProps(current, context, target));
    },
    failed: failure,
    downloadStarted(current: string | null, context: UpdateAttempt, target?: string | null) {
      send("update_download_started", attemptProps(current, context, target));
    },
    staged(current: string | null, context: UpdateAttempt, response: unknown, fallback?: string | null) {
      const detail = record(record(response).telemetry);
      send("update_staged", attemptProps(current, context, "targetVersion" in detail ? detail.targetVersion : fallback));
    },
    observePolicyRead(channelState: unknown) {
      const state = record(channelState);
      const incident = record(state.policyReadIncident);
      const reason = enumValue(["timeout", "unreadable"], incident.reason);
      const phase = enumValue(["startup", "poll", "operation"], incident.phase);
      const id = uuid(incident.id);
      if (!id || !reason || !phase) return;
      const prior = getPolicyState(POLICY_READ_KEY);
      const reported = `${id}:reported`;
      const closed = `${id}:closed`;
      if (prior === closed || suppressedPolicyReadId === id) return;
      if (!policyReportingEnabled()) {
        suppressedPolicyReadId = id;
        setPolicyState(POLICY_READ_KEY, closed);
        return;
      }
      if (prior !== reported) {
        if (!setPolicyState(POLICY_READ_KEY, reported)) return;
        send("update_policy_read", { reason, phase, recovered: 0 });
      }
      if (incident.recovered === true && setPolicyState(POLICY_READ_KEY, closed)) {
        send("update_policy_read", { reason, phase, recovered: 1 });
      }
    },
    cancelPolicyReadRecovery() {
      const prior = getPolicyState(POLICY_READ_KEY);
      if (prior?.endsWith(":reported")) {
        suppressedPolicyReadId = prior.slice(0, -":reported".length);
        setPolicyState(POLICY_READ_KEY, `${suppressedPolicyReadId}:closed`);
      }
    },
    launched(current: string | null, channelState: unknown) {
      const version = analyticsVersion(current);
      if (!version || launchVerified) return;
      launchVerified = true;
      const state = record(channelState);
      const deferral = enumValue(["timeout", "unreadable", "interrupted"], state.deferredInstall);
      const deferralId = uuid(state.deferredInstallAttemptId);
      if (deferral && deferralId && getPolicyState(POLICY_DEFERRAL_KEY) !== deferralId) {
        if (setPolicyState(POLICY_DEFERRAL_KEY, deferralId) && policyReportingEnabled()) {
          failure(version, "install", attempt("quit"), { policyReadError: deferral }, { stage: "apply", reason: "policy_read_interrupted" });
        }
      }
      const verified = verifyPending(version, state.pendingInstall);
      try {
        const store = storage();
        const raw = store?.getItem(LEGACY_PENDING_UPDATE_KEY);
        if (!raw) return;
        store?.removeItem(LEGACY_PENDING_UPDATE_KEY);
        if (verified) return;
        const legacy = record(JSON.parse(raw));
        const previous = analyticsVersion(legacy.currentVersion);
        if (previous && previous !== version && analyticsVersion(legacy.nextVersion) === version) {
          send("update_installed", { ...attemptProps(version, attempt("manual"), version), previous_version: previous });
        }
      } catch { }
    },
  };
}
