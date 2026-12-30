import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startupSummaryPhases } from "./startup-log.mjs";

const BATCH_SIZE = 50;
const MAX_EVENTS = 500;
const MAX_EVENT_BYTES = 8_192;
const MAX_AGE_MS = 7 * 86_400_000;
const FLUSH_INTERVAL_MS = 10_000;
const RETRY_LIMIT_MS = 300_000;
const CHECKPOINTS = ["main_started", "window_created", "renderer_loaded", "app_ready"];
const RENDERER_REASONS = new Map([
  ["clean-exit", "clean_exit"],
  ["abnormal-exit", "abnormal_exit"],
  ["killed", "killed"],
  ["crashed", "crashed"],
  ["oom", "oom"],
  ["launch-failed", "launch_failed"],
  ["integrity-failure", "integrity_failure"],
  ["memory-eviction", "memory_eviction"],
]);

/** @typedef {Record<string, string | number | boolean | null>} Properties */
/** @typedef {{event: string, uuid: string, distinct_id: string, timestamp: string, properties: Properties}} Entry */
/** @typedef {{id: string, version: string, checkpoint: string}} Marker */
/** @typedef {{events: Entry[], marker: Marker | null, anonymousId: string, destination: string}} Store */
/** @typedef {{host: string, key: string, distinctId: string}} Destination */

const empty = () => ({ events: [], marker: null, anonymousId: "", destination: "" });
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const validEntry = (entry) => entry && typeof entry.event === "string" && entry.event.length > 0
  && entry.event.length <= 200 && uuidPattern.test(entry.uuid) && typeof entry.distinct_id === "string"
  && entry.distinct_id.length > 0 && Number.isFinite(Date.parse(entry.timestamp))
  && entry.properties && typeof entry.properties === "object" && !Array.isArray(entry.properties)
  && Object.values(entry.properties).every((value) => value === null || ["string", "number", "boolean"].includes(typeof value))
  && Buffer.byteLength(JSON.stringify(entry)) <= MAX_EVENT_BYTES;
const validMarker = (marker) => marker && uuidPattern.test(marker.id) && typeof marker.version === "string"
  && CHECKPOINTS.includes(marker.checkpoint);

const isDuration = value => Number.isSafeInteger(value) && value >= 0;

function engineTimeoutProperties(error) {
  // Embedded startup may pair the original error with a cleanup failure.
  const cause = error instanceof AggregateError ? error.errors[0] : error;
  const code = cause?.code;
  if (code !== "ENGINE_START_TIMEOUT" && code !== "ENGINE_HEALTH_TIMEOUT") return null;
  return {
    failure_code: code,
    engine_version: code === "ENGINE_START_TIMEOUT" ? "v1" : "v2",
    ...(isDuration(cause.configuredTimeoutMs) && { configured_timeout_ms: cause.configuredTimeoutMs }),
    ...(isDuration(cause.effectiveTimeoutMs) && { effective_timeout_ms: cause.effectiveTimeoutMs }),
    ...(isDuration(cause.engineWaitMs) && { engine_wait_ms: cause.engineWaitMs }),
  };
}

/** The active marker and its recovered event share one atomic commit. */
export function createDesktopAnalytics({
  directory, version, allowed, fetchBatch, now = Date.now,
  random = Math.random, maxEvents = MAX_EVENTS, maxAgeMs = MAX_AGE_MS,
  summarizeStartup, resourceMonitor = undefined,
}) {
  const file = join(directory, "analytics.v1.json");
  const temporary = `${file}.tmp`;
  const launchId = randomUUID();
  const launchEventId = randomUUID();
  const launchTimestamp = new Date(now()).toISOString();
  /** @type {Store} */
  let store = empty();
  /** @type {Destination | null} */
  let destination = null;
  let checkpoint = CHECKPOINTS[0];
  let closed = false;
  let backoffUntil = 0;
  let failures = 0;
  /** @type {AbortController | null} */
  let inFlight = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let dirty = false;
  let startupSummary = null;
  let startupSummaryQueued = false;
  let engineTimeout = null;
  let retryContext = null;

  function queueStartupSummary() {
    if (!store.anonymousId || !startupSummary || startupSummaryQueued || closed) return;
    startupSummaryQueued = true;
    append(entry("startup_phase_summary", startupSummary.properties, store.anonymousId,
      undefined, startupSummary.timestamp));
    startupSummary = null;
  }

  function finishStartup(outcome, context = {}) {
    if (!allowed || closed || !summarizeStartup || startupSummary || startupSummaryQueued) return;
    const summary = summarizeStartup(outcome);
    const details = {};
    if (Number.isSafeInteger(context?.run_number) && context.run_number > 0) {
      details.run_number = context.run_number;
      details.startup_type = context.run_number === 1 ? "first" : "returning";
    }
    if (["windows", "mac", "linux", "other"].includes(context?.os)) details.os = context.os;
    if (typeof context?.official_build === "boolean") details.official_build = context.official_build;
    if (outcome === "failed" && engineTimeout && context?.failure_reason === "engine_start_failed") {
      Object.assign(details, engineTimeout);
      retryContext = { original_failure_code: engineTimeout.failure_code, engine_version: engineTimeout.engine_version };
    }
    engineTimeout = null;
    const properties = {
      ...details,
      launch_id: launchId, app_version: version, outcome, stalled: summary.stalled === true,
      failed_phase: outcome === "failed" && startupSummaryPhases.includes(summary.failed_phase) ? summary.failed_phase : null,
    };
    for (const phase of startupSummaryPhases) {
      for (const prefix of ["phase_ms.", "phase_open_ms."]) {
        const key = prefix + phase;
        const ms = summary[key];
        if (isDuration(ms)) properties[key] = ms;
      }
    }
    startupSummary = { properties, timestamp: new Date(now()).toISOString() };
    queueStartupSummary();
    // Launch-level timings belong on the terminal event. The summary carries
    // independent phase measurements, including work still in progress.
    return {
      ...details,
      ...(isDuration(summary.startup_duration_ms) && { startup_duration_ms: summary.startup_duration_ms }),
      ...(startupSummaryPhases.includes(summary.last_completed_phase) && { last_completed_phase: summary.last_completed_phase }),
    };
  }

  function commit(/** @type {Store} */ next) {
    store = next;
    dirty = true;
    try {
      mkdirSync(directory, { recursive: true });
      writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
      renameSync(temporary, file);
      dirty = false;
    } catch {
      // Analytics storage must not stop the application from starting or quitting.
    }
  }

  function clear() {
    engineTimeout = null;
    retryContext = null;
    resourceMonitor?.configure(null);
    destination = null;
    store = empty();
    dirty = false;
    clearTimeout(timer);
    timer = undefined;
    inFlight?.abort();
    backoffUntil = failures = 0;
    for (const target of [file, temporary]) {
      try { rmSync(target, { force: true }); } catch { }
    }
  }

  function bound(/** @type {Entry[]} */ events) {
    const oldest = now() - maxAgeMs;
    return events.filter((entry) => Date.parse(entry.timestamp) >= oldest).slice(-maxEvents);
  }

  function entry(event, properties, distinctId, /** @type {string} */ uuid = randomUUID(), timestamp = new Date(now()).toISOString()) {
    return { event, uuid, distinct_id: distinctId, timestamp, properties };
  }

  function beginLaunch() {
    const previous = store.marker;
    if (!store.anonymousId || previous?.id === launchId || closed) return;
    const events = [...store.events];
    if (previous) {
      // The old launch ID is also this one report's event ID. If marker recovery
      // is replayed after interrupted storage, PostHog can still deduplicate it.
      events.push(entry("desktop_launch_unclean", {
        launch_id: previous.id,
        app_version: previous.version,
        last_checkpoint: previous.checkpoint,
        reached_ready: previous.checkpoint === "app_ready",
        reason: "unknown",
        responsible: "unknown",
      }, store.anonymousId, previous.id));
    }
    events.push(entry("desktop_launch_started", { launch_id: launchId, app_version: version }, store.anonymousId, launchEventId, launchTimestamp));
    commit({ ...store, events: bound(events), marker: { id: launchId, version, checkpoint } });
  }

  // A stored state only exists after a renderer consent check. Carry that state across offline restarts, but don't deliver
  // anything until this renderer confirms consent and the destination again.
  if (allowed) {
    try {
      const loaded = JSON.parse(readFileSync(file, "utf8"));
      if (uuidPattern.test(loaded.anonymousId) && typeof loaded.destination === "string" && Array.isArray(loaded.events)) {
        const seen = new Set();
        store = {
          anonymousId: loaded.anonymousId,
          destination: loaded.destination,
          events: bound(loaded.events.filter((event) => validEntry(event) && !seen.has(event.uuid) && seen.add(event.uuid))),
          marker: validMarker(loaded.marker) ? loaded.marker : null,
        };
        beginLaunch();
      }
    } catch { }
    try { rmSync(temporary, { force: true }); } catch { }
  } else clear();

  function schedule(delay = FLUSH_INTERVAL_MS) {
    if (!destination || !store.events.length || timer || inFlight || closed) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, Math.max(delay, backoffUntil - now()));
    timer.unref();
  }

  async function flush() {
    if (!destination || inFlight || closed) return;
    clearTimeout(timer);
    timer = undefined;
    const events = bound(store.events);
    if (!events.length) {
      if (store.events.length) commit({ ...store, events });
      return;
    }
    if (now() < backoffUntil) {
      schedule(0);
      return;
    }
    const batch = events.slice(0, BATCH_SIZE);
    const controller = new AbortController();
    inFlight = controller;
    try {
      if (dirty || events.length !== store.events.length) commit({ ...store, events });
      if (dirty || !(await fetchBatch(destination, batch, controller.signal))) throw new Error("batch not accepted");
      if (controller.signal.aborted) return;
      const sent = new Set(batch.map((event) => event.uuid));
      commit({ ...store, events: store.events.filter((event) => !sent.has(event.uuid)) });
      backoffUntil = failures = 0;
    } catch {
      if (!controller.signal.aborted) {
        const backoff = FLUSH_INTERVAL_MS * 2 ** Math.min(failures++, 5);
        backoffUntil = now() + Math.min(RETRY_LIMIT_MS, backoff * (1 + random() * 0.2));
      }
    } finally {
      inFlight = null;
      schedule(failures || store.events.length >= BATCH_SIZE ? 0 : FLUSH_INTERVAL_MS);
    }
  }

  function append(/** @type {Entry} */ event) {
    if (!validEntry(event) || store.events.some((queued) => queued.uuid === event.uuid)) return;
    commit({ ...store, events: bound([...store.events, event]) });
    if (store.events.length >= BATCH_SIZE) void flush();
    else schedule();
  }

  return {
    launchId,
    configure(/** @type {Destination | null} */ config, /** @type {string} */ destinationFingerprint) {
      if (!allowed || !config || !uuidPattern.test(config.distinctId)) {
        startupSummary = null;
        startupSummaryQueued = true;
        clear();
        return false;
      }
      if (closed) return false;
      if (store.destination && (store.destination !== destinationFingerprint || store.anonymousId !== config.distinctId)) clear();
      destination = config;
      resourceMonitor?.configure(config.distinctId);
      store = { ...store, anonymousId: config.distinctId, destination: destinationFingerprint };
      beginLaunch();
      queueStartupSummary();
      schedule();
      return true;
    },
    runtimeSettled(outcome, error = undefined) {
      if (!allowed || closed) return;
      if (!startupSummary && !startupSummaryQueued) {
        engineTimeout = outcome === "failed" ? engineTimeoutProperties(error) : null;
      } else if (retryContext && destination) {
        // Reload reuses the launch ID. Count only the next runtime attempt, not later restarts.
        append(entry("startup_retry_outcome", {
          launch_id: launchId, app_version: version, ...retryContext,
          retry_outcome: outcome === "ready" ? "runtime_ready" : "runtime_failed",
        }, store.anonymousId));
        retryContext = null;
      }
    },
    enqueue(event, /** @type {Properties} */ properties) {
      if (event === "startup_phase_summary" || event === "startup_retry_outcome") return true;
      const terminal = event === "startup_ready" || event === "startup_failed";
      const details = terminal ? finishStartup(event === "startup_ready" ? "ready" : "failed", properties) : undefined;
      if (!destination || closed) return false;
      if (typeof event === "string" && properties && typeof properties === "object" && !Array.isArray(properties)) {
        const who = typeof properties.distinct_id === "string" ? properties.distinct_id : store.anonymousId;
        const fields = { ...properties, launch_id: launchId };
        if (terminal) {
          // Only a native deadline can identify an engine timeout.
          for (const key of ["failure_code", "engine_version", "configured_timeout_ms", "effective_timeout_ms",
            "engine_wait_ms", "startup_duration_ms", "last_completed_phase", "startup_type"]) delete fields[key];
          Object.assign(fields, details);
        }
        append(entry(event, fields, who));
      }
      return true;
    },
    startupFailed() { finishStartup("failed"); },
    rendererGone(reason) {
      if (!store.marker || closed) return;
      append(entry("desktop_renderer_crashed", {
        launch_id: launchId,
        app_version: version,
        reason: RENDERER_REASONS.get(reason) ?? "unknown",
        responsible: "unknown",
      }, store.anonymousId));
    },
    advance(next) {
      if (CHECKPOINTS.indexOf(next) <= CHECKPOINTS.indexOf(checkpoint) || closed) return;
      checkpoint = next;
      if (store.marker) commit({ ...store, marker: { ...store.marker, checkpoint } });
    },
    close({ clean = true } = {}) {
      resourceMonitor?.configure(null);
      closed = true;
      clearTimeout(timer);
      inFlight?.abort();
      if (clean && store.marker) commit({ ...store, marker: null, events: bound(store.events) });
    },
    flush,
  };
}

/** Keep the original /batch contract; uuid, distinct_id and timestamp are stable on every retry. */
export async function postAnalyticsBatch(fetcher, { host, key }, batch, signal) {
  const response = await fetcher(`${host}/batch/`, {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_key: key, batch }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return false;
  }
  const { status } = await response.json();
  return status === "Ok" || status === 1;
}

export function registerDesktopAnalyticsIpc({ ipcMain, desktopAnalytics, getMainWindow }) {
  const fromAnalyticsFrame = (event) => {
    const mainWindow = getMainWindow();
    return Boolean(mainWindow && event.sender === mainWindow.webContents && event.senderFrame === event.sender.mainFrame);
  };
  ipcMain.on("openwork:analytics:launch-id", (event) => {
    event.returnValue = fromAnalyticsFrame(event) ? desktopAnalytics?.launchId ?? null : null;
  });
  const configure = (config) => {
    const analyticsDestination = config?.host === "https://us.i.posthog.com"
      && typeof config.key === "string" && /^phc_[A-Za-z0-9]{1,124}$/.test(config.key) && typeof config.distinctId === "string"
      ? { host: config.host, key: config.key, distinctId: config.distinctId } : null;
    const fingerprint = analyticsDestination
      ? createHash("sha256").update(`${analyticsDestination.host}\n${analyticsDestination.key}`).digest("hex") : "";
    return desktopAnalytics?.configure(analyticsDestination, fingerprint) === true;
  };
  ipcMain.on("openwork:analytics:configure", (event, config) => {
    // Electron sends the first assignment immediately. Reply once, after consent is checked.
    let enabled = false;
    try {
      enabled = fromAnalyticsFrame(event) && configure(config);
    } catch {
      // A failed configuration must still release the synchronous renderer call.
    }
    event.returnValue = enabled;
  });
  ipcMain.handle("openwork:analytics:enqueue", (event, name, properties) => fromAnalyticsFrame(event)
    && desktopAnalytics?.enqueue(name, properties) === true);
  ipcMain.on("openwork:analytics:flush", (event) => {
    if (fromAnalyticsFrame(event)) void desktopAnalytics?.flush();
  });
  ipcMain.on("openwork:analytics:ready", (event) => {
    if (fromAnalyticsFrame(event)) desktopAnalytics?.advance("app_ready");
  });
}
