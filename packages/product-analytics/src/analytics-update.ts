type UpdateStorage = Pick<Storage, "getItem" | "removeItem" | "setItem">;
type Properties = Record<string, string | number | null>;
type Capture = (event: string, properties: Properties) => void;
const REPORTED_INSTALL_KEY = "openwork.analytics.reportedInstall";
const LEGACY_PENDING_UPDATE_KEY = "openwork.analytics.pendingUpdate";

const UPDATE_TRIGGERS = ["launch", "interval", "focus", "online", "visibility", "manual", "channel_change", "install_preflight", "onboarding", "quit", "recovery"] as const;
const UPDATE_STAGES = ["check", "download", "verify", "stage", "install", "apply"] as const;
const UPDATE_REASONS = [
  "offline", "dns", "tls", "http_4xx", "http_5xx", "timeout", "connection_lost", "proxy", "signature", "checksum", "permission",
  "read_only_location", "disk_full", "missing_asset", "manifest_mismatch", "invalid_manifest",
  "native_updater_unavailable", "updater_unavailable", "cancelled", "policy_blocked", "unsupported_os",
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

export function createUpdateAnalytics(storage: () => UpdateStorage | undefined, capture: Capture) {
  const offered = new Set<string>();
  const failed = new Set<string>();
  let suppressed = 0;
  let lastCheckResult: string | null = null;
  let launchVerified = false;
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
    const reason = enumValue(UPDATE_REASONS, detail.failure_reason) ?? fallback.reason ?? "unknown";
    const responsible = enumValue(RESPONSIBLE, detail.responsible) ?? fallback.responsible ?? "unknown";
    const key = JSON.stringify([analyticsVersion(target), stage, reason]);
    if (failed.has(key)) {
      suppressed += 1;
    } else {
      failed.add(key);
      send("update_failed", {
        ...attemptProps(current, context, target), attempt_id: uuid(detail.attemptId) ?? context.id,
        reason: `${action}_failed`, stage, failure_reason: reason, responsible,
        ...(typeof detail.statusCode === "number" && Number.isInteger(detail.statusCode) && detail.statusCode >= 400 && detail.statusCode <= 599
          ? { http_status: detail.statusCode } : {}),
        ...(typeof detail.retryIndex === "number" && Number.isInteger(detail.retryIndex) && detail.retryIndex >= 0 && detail.retryIndex <= 100
          ? { retry_index: detail.retryIndex } : {}),
        ...(typeof detail.transferred === "number" && Number.isSafeInteger(detail.transferred) && detail.transferred >= 0
          ? { bytes_transferred: detail.transferred } : {}),
        ...(typeof detail.errorCode === "string" && /^(?:[A-Z][A-Z0-9_]{1,63}|[A-Za-z]{1,60}:-?\d{1,10})$/.test(detail.errorCode)
          ? { error_code: detail.errorCode } : {}),
        ...(typeof detail.secondsSinceQuit === "number" && Number.isSafeInteger(detail.secondsSinceQuit) && detail.secondsSinceQuit >= 0
          ? { seconds_since_quit: detail.secondsSinceQuit } : {}),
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
      failure(version, "install", context, { telemetry: { targetVersion: target, secondsSinceQuit: value.secondsSinceQuit } }, { target, stage: "apply", reason: "apply_version_mismatch" });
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
    launched(current: string | null, channelState: unknown) {
      const version = analyticsVersion(current);
      if (!version || launchVerified) return;
      launchVerified = true;
      const verified = verifyPending(version, record(channelState).pendingInstall);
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
