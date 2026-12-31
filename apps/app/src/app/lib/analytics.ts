import { denSessionUpdatedEvent, denSettingsChangedEvent, type DenSessionUpdatedDetail } from "./den-session-events";
import { readDenSettings } from "./den";
import { readDesktopDistributionInfo } from "./desktop";
import { externalTelemetryAllowed } from "./enterprise-activation";
import { analyticsLaunchProperties, analyticsRuntimeProperties, recordAnalyticsLaunch, createRunQualityTracker, createFeatureAnalytics, createFeatureToolObserver, recordDesktopAutomationLifecycle, createUpdateAnalytics, isFirstSubmitDetail, isFirstLaunchActivity, watchFirstLaunchActivity, type FirstLaunchActivity } from "@openwork/product-analytics";
import { recordInspectorEvent } from "./app-inspector";
import { resolvePosthogKey } from "./analytics-key";

const ENV_POSTHOG_HOST = String(import.meta.env.VITE_OPENWORK_POSTHOG_HOST ?? "").trim();
const ENV_APP_VERSION = String(import.meta.env.VITE_OPENWORK_APP_VERSION ?? "").trim();

const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

const POSTHOG_KEY = import.meta.env.VITE_OPENWORK_RESTRICTED_BUILD ? "" : resolvePosthogKey(import.meta.env.VITE_OPENWORK_POSTHOG_KEY, import.meta.env.DEV);
const POSTHOG_HOST = (ENV_POSTHOG_HOST || DEFAULT_POSTHOG_HOST).replace(/\/+$/, "");

const PREFS_STORAGE_KEY = "openwork.preferences";
const DISTINCT_ID_STORAGE_KEY = "openwork.analytics.distinctId";
const FLUSH_INTERVAL_MS = 10_000;
const MAX_BATCH = 50;

export type AnalyticsProperties = Record<string, string | number | boolean | null>;

type QueuedEvent = {
  event: string;
  uuid?: string;
  properties: AnalyticsProperties;
  timestamp: string;
};

const legacyQueue: QueuedEvent[] = [];
let consentEpoch = 0;
let failedTurns = new WeakMap<object, string>();
const pendingRetries = new Map<string, { previous_turn_id: string; recovery_action: "draft" | "resume" }>();
let initialized = false;
let launch: ReturnType<typeof recordAnalyticsLaunch> | undefined;
let sessionId: string | undefined;
let signedIn = false;

function telemetryAllowedForInstall(): boolean {
  try {
    return externalTelemetryAllowed(readDesktopDistributionInfo());
  } catch {
    return false;
  }
}

export function isAnalyticsEnabled(): boolean {
  if (typeof window === "undefined") return false;
  if (!telemetryAllowedForInstall()) return false;
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return true;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "analyticsEnabled" in parsed) {
      return parsed.analyticsEnabled !== false;
    }
    return true;
  } catch {
    return true;
  }
}

export function getAnalyticsDistinctId(): string {
  if (typeof window === "undefined") return "server";
  try {
    const existing = window.localStorage.getItem(DISTINCT_ID_STORAGE_KEY)?.trim();
    if (existing) return existing;
    const next = crypto.randomUUID();
    window.localStorage.setItem(DISTINCT_ID_STORAGE_KEY, next);
    return next;
  } catch {
    return "unknown";
  }
}

export function syncAnalyticsPreference(enabled = isAnalyticsEnabled()) {
  if (typeof window === "undefined") return;
  const send = enabled && Boolean(POSTHOG_KEY) && telemetryAllowedForInstall();
  if (!send) {
    consentEpoch += 1;
    failedTurns = new WeakMap();
    pendingRetries.clear();
    legacyQueue.length = 0;
    if (!enabled || !telemetryAllowedForInstall()) clearFirstTaskFunnel();
  }
  try {
    window.__OPENWORK_ELECTRON__?.analytics?.configure(send ? {
      host: POSTHOG_HOST, key: POSTHOG_KEY, distinctId: getAnalyticsDistinctId(),
    } : null);
  } catch { }
}

function baseProperties(): AnalyticsProperties {
  initAnalytics();
  const desktop = typeof window !== "undefined" ? window.__OPENWORK_ELECTRON__ : undefined;
  return {
    app_version: ENV_APP_VERSION || null,
    platform: typeof navigator === "undefined" ? null : navigator.platform || null,
    ...analyticsRuntimeProperties(
      desktop?.meta,
      import.meta.env.VITE_OPENWORK_OFFICIAL_RELEASE === "1",
      typeof navigator === "undefined" ? "" : navigator.platform,
    ),
    ...(launch ? analyticsLaunchProperties(launch, Date.now(), desktop?.analytics?.launchId) : {}),
    $session_id: sessionId ?? null,
    signed_in: signedIn,
  };
}

function reportEvent(event: string, properties: AnalyticsProperties) {
  if (!POSTHOG_KEY || !isAnalyticsEnabled()) return;
  const entry = { event, properties, timestamp: new Date().toISOString(), uuid: globalThis.crypto?.randomUUID?.() };
  const epoch = consentEpoch;
  const pushLegacy = () => {
    if (epoch !== consentEpoch || !isAnalyticsEnabled()) return;
    legacyQueue.push(entry);
    if (legacyQueue.length >= MAX_BATCH) void flushAnalytics();
  };
  const queuedInDesktop = window.__OPENWORK_ELECTRON__?.analytics?.enqueue(event, properties);
  if (!queuedInDesktop) {
    pushLegacy();
    return;
  }
  void queuedInDesktop.then((queued) => {
    if (queued === false) pushLegacy();
  }).catch(() => undefined);
}

export function captureAnalyticsEvent(event: string, properties: AnalyticsProperties = {}) {
  try {
    const eventProperties = { ...baseProperties(), ...properties };
    recordInspectorEvent(`analytics.${event}`, eventProperties);
    reportEvent(event, eventProperties);
  } catch {
  }
}

function identify(denUserId: string) {
  if (!POSTHOG_KEY || !isAnalyticsEnabled()) return;
  reportEvent("$identify", {
    ...baseProperties(),
    distinct_id: denUserId,
    $anon_distinct_id: getAnalyticsDistinctId(),
  });
}

export async function flushAnalytics(): Promise<void> {
  if (typeof window === "undefined" || !POSTHOG_KEY) return;
  if (!isAnalyticsEnabled()) {
    if (legacyQueue.length) syncAnalyticsPreference(false);
    return;
  }
  window.__OPENWORK_ELECTRON__?.analytics?.flush();
  if (!legacyQueue.length) return;
  const batch = legacyQueue.splice(0, MAX_BATCH);
  const distinctId = getAnalyticsDistinctId();

  try {
    await fetch(`${POSTHOG_HOST}/batch/`, {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: POSTHOG_KEY,
        batch: batch.map((entry) => ({
          event: entry.event,
          uuid: entry.uuid,
          distinct_id:
            typeof entry.properties.distinct_id === "string"
              ? entry.properties.distinct_id
              : distinctId,
          timestamp: entry.timestamp,
          properties: entry.properties,
        })),
      }),
    });
  } catch {
  }
}

const taskRunStarts = new Map<string, number>();

export function markTaskRunStart(sessionId: string) {
  if (sessionId.trim()) taskRunStarts.set(sessionId, Date.now());
}

export function takeTaskRunStart(sessionId: string): number | null {
  const startedAt = taskRunStarts.get(sessionId);
  if (startedAt === undefined) return null;
  taskRunStarts.delete(sessionId);
  return startedAt;
}

export function initAnalytics() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  syncAnalyticsPreference();
  window.addEventListener("storage", (event) => {
    if (event.key === PREFS_STORAGE_KEY || event.key === null) syncAnalyticsPreference();
  });
  let storage: Storage | undefined;
  try { storage = window.localStorage; } catch { }
  launch = recordAnalyticsLaunch(storage);
  try { sessionId = crypto.randomUUID(); } catch { sessionId = undefined; }
  const refreshSignedIn = () => {
    try { signedIn = Boolean(readDenSettings().authToken); } catch { signedIn = false; }
  };
  refreshSignedIn();
  window.addEventListener(denSettingsChangedEvent, refreshSignedIn);

  setInterval(() => void flushAnalytics(), FLUSH_INTERVAL_MS);

  window.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushAnalytics();
  });

  window.addEventListener(denSessionUpdatedEvent, (event: CustomEvent<DenSessionUpdatedDetail>) => {
    if (event.detail?.status === "signed_out") signedIn = false;
    if (event.detail?.status !== "success") return;
    signedIn = true;
    const userId = event.detail.user?.id?.trim() ?? "";
    if (userId) identify(userId);
    captureAnalyticsEvent("cloud_signed_in", {});
  });
}

export const taskRunQuality = createRunQualityTracker(() => typeof window === "undefined" ? undefined : window.localStorage);
export const featureAnalytics = createFeatureAnalytics(captureAnalyticsEvent);
export const observeFeatureTool = createFeatureToolObserver(featureAnalytics);
export const observeDesktopAutomationLifecycle = (event: unknown) => recordDesktopAutomationLifecycle(featureAnalytics, event);
export const updateAnalytics = createUpdateAnalytics(
  () => typeof window === "undefined" ? undefined : window.localStorage,
  captureAnalyticsEvent,
);

export function captureOnboardingEvent(event: `onboarding_${string}`, properties: AnalyticsProperties = {}) {
  if (taskRunQuality.isFirstRun()) captureAnalyticsEvent(event, properties);
}

export type FirstTaskSource = "typed" | "paste" | "attachment" | "starter" | "sample";
export type FirstSubmitBlock = "model" | "auth" | "policy" | "runtime" | "attachment" | "network";
export type StarterVariant = "default" | "organization" | "library" | "none";

let firstComposer: "hidden" | "readonly" | "editable" = "hidden";
let firstAttempt: { id: string; submitted: boolean; blocked: boolean; disabled: string | null; turns: Set<string>; acceptedTurn?: string } | undefined;
let firstTaskAccepted = false;
const firstActivities = new Set<FirstLaunchActivity>();
let stopActivityWatch: (() => void) | undefined;
const FIRST_TASK_STORAGE_KEY = "openwork.analytics.firstTask";
let firstTaskLaunch: boolean | undefined;

function endActivityWatch() {
  stopActivityWatch?.();
  stopActivityWatch = undefined;
}

function clearFirstTaskFunnel() {
  endActivityWatch();
  firstActivities.clear();
  firstAttempt = undefined;
  firstComposer = "hidden";
  try { window.sessionStorage.removeItem(FIRST_TASK_STORAGE_KEY); } catch { }
}

function firstTaskLaunchId() {
  return window.__OPENWORK_ELECTRON__?.analytics?.launchId;
}

function saveFirstTaskFunnel() {
  const launchId = firstTaskLaunchId();
  if (!launchId) return;
  const attempt = firstAttempt && { id: firstAttempt.id, submitted: firstAttempt.submitted, blocked: firstAttempt.blocked };
  try {
    window.sessionStorage.setItem(FIRST_TASK_STORAGE_KEY, JSON.stringify({ launchId, attempt, composer: firstComposer, accepted: firstTaskAccepted, activities: [...firstActivities] }));
  } catch { }
}

function firstTaskEligible() {
  if (!isAnalyticsEnabled()) return false;
  initAnalytics();
  if (firstTaskLaunch === undefined) {
    firstTaskLaunch = launch?.runNumber === 1;
    try {
      const launchId = firstTaskLaunchId();
      const stored = JSON.parse(window.sessionStorage.getItem(FIRST_TASK_STORAGE_KEY) ?? "null");
      if (launchId && stored?.launchId === launchId) {
        firstTaskLaunch = true;
        firstTaskAccepted = stored.accepted === true;
        if (stored.composer === "readonly" || stored.composer === "editable") firstComposer = stored.composer;
        if (Array.isArray(stored.activities)) {
          for (const activity of stored.activities) if (isFirstLaunchActivity(activity)) firstActivities.add(activity);
        }
        const attempt = stored.attempt;
        if (typeof attempt?.id === "string" && /^[0-9a-f-]{36}$/i.test(attempt.id)) {
          firstAttempt = { id: attempt.id, submitted: attempt.submitted === true, blocked: attempt.blocked === true, disabled: null, turns: new Set() };
        }
      }
    } catch { }
  }
  return firstTaskLaunch && !firstTaskAccepted && taskRunQuality.isFirstRun();
}

function windowInView() {
  return document.visibilityState !== "hidden" && window.__OPENWORK_ELECTRON__?.windowInView?.get?.() !== false;
}

function recordFirstActivity(activity: FirstLaunchActivity) {
  if (!firstTaskEligible() || firstAttempt) return endActivityWatch();
  if (firstActivities.has(activity)) return;
  firstActivities.add(activity);
  saveFirstTaskFunnel();
  captureAnalyticsEvent("first_launch_activity", { activity });
}

export function observeFirstComposer(editable: boolean, modelState: "ready" | "pending" | "unavailable", starterVariant: StarterVariant) {
  if (!firstTaskEligible()) return;
  if (!firstAttempt && typeof document !== "undefined") stopActivityWatch ??= watchFirstLaunchActivity(recordFirstActivity, windowInView);
  if (firstComposer === "editable" || (firstComposer === "readonly" && !editable)) return;
  firstComposer = editable ? "editable" : "readonly";
  saveFirstTaskFunnel();
  captureOnboardingEvent("onboarding_composer_shown", { editable, model_state: modelState, starter_variant: starterVariant });
}

export function startFirstTask(source: FirstTaskSource, restoredDraft = false) {
  if (!firstTaskEligible() || firstAttempt) return;
  const id = globalThis.crypto?.randomUUID?.();
  if (!id) return;
  endActivityWatch();
  firstAttempt = { id, submitted: false, blocked: false, disabled: null, turns: new Set() };
  saveFirstTaskFunnel();
  captureAnalyticsEvent("first_task_started", { attempt_id: id, source, restored_draft: restoredDraft });
}

export function attemptFirstSubmit() {
  if (!firstTaskEligible() || !firstAttempt) return;
  firstAttempt.submitted = true;
  saveFirstTaskFunnel();
  captureAnalyticsEvent("first_submit_attempted", { attempt_id: firstAttempt.id });
}

function firstSubmitBlockDetail(detail: string | undefined) {
  return isFirstSubmitDetail(detail) ? detail : "unknown";
}

export function blockFirstSubmit(reason: FirstSubmitBlock, detail?: string) {
  if (!firstTaskEligible() || !firstAttempt?.submitted) return;
  firstAttempt.blocked = true;
  saveFirstTaskFunnel();
  captureAnalyticsEvent("first_submit_blocked", { attempt_id: firstAttempt.id, reason, block_detail: firstSubmitBlockDetail(detail) });
}

export function observeFirstSubmitDisabled(reason: FirstSubmitBlock | null, detail?: string) {
  if (!firstTaskEligible() || !firstAttempt) return;
  const block_detail = firstSubmitBlockDetail(detail);
  const key = reason ? `${reason}:${block_detail}` : null;
  if (firstAttempt.disabled === key) return;
  firstAttempt.disabled = key;
  if (reason) captureAnalyticsEvent("first_submit_disabled", { attempt_id: firstAttempt.id, reason, block_detail });
}

export function captureOnboardingOutput(turnId: string, firstOutput: boolean, firstText: boolean) {
  if (!isAnalyticsEnabled()) return;
  const attempt = firstAttempt?.turns.has(turnId) ? firstAttempt : undefined;
  const properties: AnalyticsProperties = { turn_id: turnId };
  if (attempt) properties.attempt_id = attempt.id;
  if (firstOutput) captureAnalyticsEvent("onboarding_reply_received", properties);
  if (firstText) {
    captureAnalyticsEvent("onboarding_first_text_received", properties);
    if (attempt?.blocked && attempt.acceptedTurn === turnId) captureAnalyticsEvent("first_submit_reply_recovered", properties);
  }
}

export function rememberFailedTurn(source: object, turnId: string) {
  if (isAnalyticsEnabled()) failedTurns.set(source, turnId);
}

export function captureTaskRetry(source: object, turnId: string, kind: "draft" | "resume") {
  const previous = failedTurns.get(source);
  if (!previous || previous === turnId || !isAnalyticsEnabled()) return;
  if (pendingRetries.size >= 256) {
    const oldest = pendingRetries.keys().next();
    if (!oldest.done) pendingRetries.delete(oldest.value);
  }
  pendingRetries.set(turnId, { previous_turn_id: previous, recovery_action: kind });
  captureTaskTurnEvent("task_turn_retry", { turn_id: turnId, previous_turn_id: previous, retry_kind: kind });
}

export function captureTaskTurnEvent(event: string, properties: AnalyticsProperties) {
  const attempt = firstAttempt;
  const turn = properties.turn_id;
  const eligible = attempt && typeof turn === "string" && isAnalyticsEnabled();
  if (eligible && event === "task_message_sent" && attempt.submitted && !firstTaskAccepted && properties.origin === "composer" && firstTaskEligible()) {
    attempt.turns.add(turn);
  }
  const correlated = eligible && attempt.turns.has(turn);
  if (typeof turn === "string" && (event === "task_send_failed" || event.startsWith("task_run_"))) {
    attempt?.turns.delete(turn);
    const retry = pendingRetries.get(turn);
    pendingRetries.delete(turn);
    if (retry && isAnalyticsEnabled()) {
      const textMs = properties.time_to_own_text_ms;
      const recovery_outcome = event === "task_run_completed"
        ? typeof textMs !== "number" ? "no_matching_text" : textMs <= 300_000 ? "answered" : "answered_late"
        : event === "task_send_failed" || event === "task_run_errored" ? "failed_again"
        : event === "task_run_abandoned" ? "abandoned" : "stopped";
      properties = { ...properties, ...retry, recovery_outcome };
    }
  }
  captureAnalyticsEvent(event, correlated ? { ...properties, attempt_id: attempt.id } : properties);
  if (event === "task_message_sent" && properties.origin === "composer" && typeof turn === "string" && isAnalyticsEnabled()) {
    captureOnboardingEvent("onboarding_composer_submitted", {
      turn_id: turn, ...(correlated ? { attempt_id: attempt.id } : {}), has_attachments: Number(properties.attachment_count) > 0,
    });
  }
  if (!correlated) return;
  if (event === "task_message_accepted" && !firstTaskAccepted) {
    firstTaskAccepted = true;
    attempt.acceptedTurn = turn;
    saveFirstTaskFunnel();
    if (attempt.blocked) captureAnalyticsEvent("first_submit_recovery", { attempt_id: attempt.id, turn_id: turn, outcome: "accepted" });
  }
}
