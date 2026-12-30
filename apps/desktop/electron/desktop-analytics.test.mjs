import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createResourceMonitor } from "./resource-monitor.mjs";
import { createDesktopAnalytics, postAnalyticsBatch, registerDesktopAnalyticsIpc } from "./desktop-analytics.mjs";
import { createStartupLog, startupPhase } from "./startup-log.mjs";

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "openwork-analytics-"));
  const file = join(directory, "analytics.v1.json");
  const config = { host: "https://analytics.example.test", key: "phc_test", distinctId: randomUUID() };
  const options = { directory, version: "1.0.0", allowed: true, random: () => 0, fetchBatch: async () => true };
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  return {
    file, config, directory,
    state: () => JSON.parse(readFileSync(file, "utf8")),
    launch(overrides) {
      const analytics = createDesktopAnalytics({ ...options, ...overrides });
      t.after(() => analytics.close({ clean: false }));
      return analytics;
    },
    start(analytics) {
      return analytics.configure(config, "project");
    },
  };
}

function analyticsIpc(desktopAnalytics) {
  const handlers = new Map();
  const register = (name, callback) => handlers.set(name, callback);
  const sender = { mainFrame: {} };
  const frame = { sender, senderFrame: sender.mainFrame };
  registerDesktopAnalyticsIpc({
    ipcMain: { on: register, handle: register }, desktopAnalytics, getMainWindow: () => ({ webContents: sender }),
  });
  const invoke = (name, event, ...args) => handlers.get(`openwork:analytics:${name}`)(event, ...args);
  return {
    frame,
    sync(name, config, source = frame) {
      const replies = [];
      invoke(name, { ...source, set returnValue(value) { replies.push(value); } }, config);
      assert.equal(replies.length, 1, `one synchronous reply for ${name}`);
      return replies[0];
    },
    enqueue: (name, source = frame) => invoke("enqueue", source, name, {}),
  };
}

for (const outcome of ["ready", "failed"]) {
  test(`consented startup_${outcome} delivers the native phase summary for the same launch`, async (t) => {
    const f = fixture(t);
    let now = 0;
    const log = createStartupLog({ directory: f.directory, now: () => now });
    t.after(() => log.close());
    const delivered = [];
    const analytics = f.launch({
      summarizeStartup: log.summarize,
      fetchBatch: async (_destination, batch) => { delivered.push(...batch); return true; },
    });
    const ipc = analyticsIpc(analytics);
    const launchId = ipc.sync("launch-id");
    const finish = startupPhase("engine.v2.serve");
    now += 16_000;
    finish(outcome === "failed");
    const enabled = ipc.sync("configure", { ...f.config, host: "https://us.i.posthog.com" });
    assert.equal(enabled, true);
    assert.equal(ipc.enqueue(`startup_${outcome}`), true);
    await analytics.flush();
    assert.deepEqual(delivered.map(entry => entry.event), ["desktop_launch_started", "startup_phase_summary", `startup_${outcome}`]);
    assert.equal(launchId, analytics.launchId);
    assert.ok(delivered.every(entry => entry.properties.launch_id === launchId));
    assert.deepEqual(delivered[1].properties, {
      launch_id: launchId, app_version: "1.0.0", outcome, stalled: true,
      failed_phase: outcome === "failed" ? "engine.v2.serve" : null, "phase_ms.engine.v2.serve": 16_000,
    });
  });
}

test("only an eligible main frame can activate or clear the native analytics queue", (t) => {
  const f = fixture(t);
  const config = { ...f.config, host: "https://us.i.posthog.com" };
  assert.equal(analyticsIpc(f.launch({ allowed: false })).sync("configure", config), false);
  const ipc = analyticsIpc(f.launch());
  const subframe = { ...ipc.frame, senderFrame: {} };
  assert.equal(ipc.sync("configure", config, subframe), false);
  assert.equal(ipc.sync("configure", f.config), false);
  assert.equal(existsSync(f.file), false);
  assert.equal(ipc.sync("configure", config), true);
  assert.equal(ipc.sync("configure", null, subframe), false);
  assert.equal(ipc.enqueue("startup_ready", subframe), false);
  assert.equal(existsSync(f.file), true);
  assert.equal(ipc.sync("configure", null), false);
  assert.equal(ipc.enqueue("startup_ready"), false);
  assert.equal(existsSync(f.file), false);
});

test("removes only confirmed batch entries, without removing concurrent enqueues", async (t) => {
  const f = fixture(t);
  const { promise, resolve } = Promise.withResolvers();
  let sends = 0;
  const first = f.launch({ fetchBatch: () => { sends++; return promise; } });
  assert.equal(f.start(first), true);
  first.enqueue("first", {});
  const sending = first.flush();
  assert.deepEqual(f.state().events.map(({ event }) => event), ["desktop_launch_started", "first"]);
  first.enqueue("second", {});
  await first.flush();
  assert.equal(sends, 1);
  resolve(true);
  await sending;
  assert.deepEqual(f.state().events.map(({ event }) => event), ["second"]);
});

test("backoff prevents immediate retry and preserves dedupe identity across failure and restart", async (t) => {
  const f = fixture(t);
  let now = Date.now();
  const attempts = [];
  const first = f.launch({ now: () => now, fetchBatch: async (_config, batch) => {
    attempts.push(batch);
    if (attempts.length === 1) throw new Error("offline");
    return false;
  } });
  f.start(first);
  first.enqueue("offline", { value: 3 });
  await first.flush();
  now += 9_999;
  await first.flush();
  assert.equal(attempts.length, 1);
  now += 1;
  await first.flush();
  now += 19_999;
  await first.flush();
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1]);
  first.close();

  const next = f.launch({ now: () => now, fetchBatch: async (_config, batch) => { attempts.push(batch); return true; } });
  await next.flush();
  assert.equal(attempts.length, 2, "no delivery before the renderer confirms consent");
  assert.equal(next.configure(f.config, "project"), true, "a consented queue survives an offline restart");
  await next.flush();
  assert.deepEqual(attempts[2].slice(0, 2), attempts[0]);
  assert.equal(attempts[2][1].properties.launch_id, first.launchId);
  assert.equal(attempts[2][2].properties.launch_id, next.launchId);
  assert.equal(new Set(attempts[2].map(({ uuid }) => uuid)).size, 3);
  assert.deepEqual(f.state().events, []);
});

test("bounds the queue by count, event size and age", async (t) => {
  const f = fixture(t);
  let now = Date.now();
  const analytics = f.launch({ now: () => now, maxEvents: 2, maxAgeMs: 20_000 });
  f.start(analytics);
  analytics.enqueue("old", {});
  now += 10_000;
  analytics.enqueue("newer", {});
  analytics.enqueue("newest", {});
  analytics.enqueue("oversize", { value: "x".repeat(10_000) });
  assert.deepEqual(f.state().events.map(({ event }) => event), ["newer", "newest"]);
  now += 20_001;
  await analytics.flush();
  assert.deepEqual(f.state().events, []);
});

test("opt-out clears both the launch marker and the queue, aborts delivery, and never recreates them", async (t) => {
  const f = fixture(t);
  const { promise, resolve } = Promise.withResolvers();
  let signal;
  const analytics = f.launch({ fetchBatch: (_config, _batch, abort) => { signal = abort; return promise; } });
  f.start(analytics);
  analytics.enqueue("pending", {});
  const sending = analytics.flush();
  analytics.configure(null, "");
  assert.equal(signal.aborted, true);
  assert.equal(existsSync(f.file), false);
  analytics.enqueue("after_opt_out", {});
  analytics.rendererGone("crashed");
  analytics.advance("app_ready");
  resolve(true);
  await sending;
  assert.equal(existsSync(f.file), false);
  assert.equal(f.launch().configure(null, ""), false);
  assert.equal(existsSync(f.file), false);
});

test("eligible builds need consent but no rollout lookup, and excluded builds purge storage", (t) => {
  const f = fixture(t);
  const analytics = f.launch();
  assert.equal(analytics.enqueue("before_consent", {}), false);
  assert.equal(existsSync(f.file), false);
  assert.equal(analytics.configure(f.config, "project"), true);
  assert.equal(existsSync(f.file), true);
  analytics.close({ clean: false });
  const enterprise = f.launch({ allowed: false });
  assert.equal(f.start(enterprise), false);
  assert.equal(existsSync(f.file), false);
});

test("reports an early hard exit once, without reusing the recovery launch ID or version", { timeout: 10_000 }, async (t) => {
  const f = fixture(t);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { createDesktopAnalytics } from ${JSON.stringify(new URL("./desktop-analytics.mjs", import.meta.url).href)};
    const analytics = createDesktopAnalytics({ directory: process.argv[1], version: "1.0.0", allowed: true });
    analytics.configure(JSON.parse(process.argv[2]), "project");
    analytics.enqueue("before_kill", {});
    process.stdout.write("checkpoint persisted\\n");
    setInterval(() => {}, 1000);
  `, f.directory, JSON.stringify(f.config)], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  const exited = once(child, "exit");
  await Promise.race([once(child.stdout, "data"), exited.then(() => assert.fail("child exited before recording startup"))]);
  const previousId = f.state().marker.id;
  child.kill("SIGKILL");
  assert.deepEqual(await exited, [null, "SIGKILL"]);
  const second = f.launch({ version: "1.1.0" });
  assert.ok(f.state().events.some(({ event }) => event === "before_kill"));
  const failures = () => f.state().events.filter(({ event }) => event === "desktop_launch_unclean");
  assert.deepEqual(failures().map(({ properties }) => properties), [{
    launch_id: previousId, app_version: "1.0.0", last_checkpoint: "main_started",
    reached_ready: false, reason: "unknown", responsible: "unknown",
  }]);
  assert.equal(failures()[0].uuid, previousId);
  second.close();
  f.launch();
  assert.equal(failures().length, 1);
});

test("tracks readiness monotonically and maps renderer exits independently of launch recovery", (t) => {
  const f = fixture(t);
  const first = f.launch();
  f.start(first);
  first.advance("window_created");
  first.advance("renderer_loaded");
  first.advance("app_ready");
  first.advance("renderer_loaded");
  first.rendererGone("integrity-failure");
  first.rendererGone("not-an-electron-reason");
  assert.deepEqual(f.state().events.filter(({ event }) => event === "desktop_renderer_crashed")
    .map(({ properties }) => properties.reason), ["integrity_failure", "unknown"]);
  first.close({ clean: false });
  f.launch();
  const { properties } = f.state().events.find(({ event }) => event === "desktop_launch_unclean");
  assert.equal(properties.last_checkpoint, "app_ready");
  assert.equal(properties.reached_ready, true);
});

test("PostHog batch confirmation does not confuse transport success with an unexpected response", async () => {
  const destination = { host: "https://analytics.example.test", key: "phc_test" };
  const batch = [{ uuid: randomUUID(), event: "example", timestamp: new Date().toISOString(), distinct_id: "anon" }];
  const signal = new AbortController().signal;
  const check = (response) => postAnalyticsBatch(async (url, init) => {
    assert.equal(url, `${destination.host}/batch/`);
    assert.deepEqual(JSON.parse(init.body), { api_key: destination.key, batch });
    return response;
  }, destination, batch, signal);
  assert.equal(await check(Response.json({ status: "Ok" })), true);
  assert.equal(await check(Response.json({ status: 1 })), true);
  assert.equal(await check(Response.json({ unexpected: true })), false);
  assert.equal(await check(Response.json({ status: "Ok" }, { status: 503 })), false);
});

test("a returning launch reports its full startup duration without treating slow work as a timeout", (t) => {
  const f = fixture(t);
  const analytics = f.launch({ summarizeStartup: () => ({ startup_duration_ms: 68_000, last_completed_phase: "runtime.start" }) });
  f.start(analytics);
  analytics.enqueue("startup_ready", { run_number: 2, os: "windows", official_build: true });
  const [, summary, ready] = f.state().events;
  assert.equal(summary.properties.startup_type, "returning");
  assert.equal(summary.properties.official_build, true);
  assert.equal(ready.properties.startup_duration_ms, 68_000);
  assert.equal(ready.properties.last_completed_phase, "runtime.start");
  assert.equal(ready.properties.failure_code, undefined);
});

test("links a native v1 deadline, open work and the first retry without collecting error text", async (t) => {
  const { createStartupLog, startupPhase } = await import("./startup-log.mjs");
  const f = fixture(t);
  let clock = 0;
  const log = createStartupLog({ directory: f.directory, now: () => clock });
  t.after(() => log.close());
  const analytics = f.launch({ summarizeStartup: log.summarize });
  const resolve = startupPhase("engine.v1.resolve");
  const window = startupPhase("window.show");
  clock = 200;
  resolve();
  const serve = startupPhase("engine.v1.serve");
  clock = 75_205;
  serve(true);
  analytics.runtimeSettled("failed", Object.assign(new Error("private stdout"), {
    code: "ENGINE_START_TIMEOUT", configuredTimeoutMs: 60_000, effectiveTimeoutMs: 75_000, engineWaitMs: 75_005,
    path: "/private/home",
  }));
  assert.equal(existsSync(f.file), false);
  f.start(analytics);
  analytics.enqueue("startup_failed", { failure_reason: "engine_start_failed", run_number: 1, os: "windows" });
  window();
  analytics.runtimeSettled("ready");
  analytics.runtimeSettled("failed");
  analytics.enqueue("startup_retry_outcome", { arbitrary: "private" });
  const [, summary, failure, retry] = f.state().events;
  assert.equal(summary.event, "startup_phase_summary");
  assert.equal(summary.properties.failed_phase, "engine.v1.serve");
  assert.equal(summary.properties["phase_open_ms.window.show"], 75_205);
  assert.equal(summary.properties["phase_ms.engine.v1.serve"], 75_005);
  assert.equal(failure.event, "startup_failed");
  assert.equal(failure.properties.startup_duration_ms, 75_205);
  assert.equal(failure.properties.last_completed_phase, "engine.v1.resolve");
  for (const item of [summary, failure]) {
    const expected = {
      launch_id: analytics.launchId, startup_type: "first", os: "windows", run_number: 1,
      engine_version: "v1",
      failure_code: "ENGINE_START_TIMEOUT", configured_timeout_ms: 60_000, effective_timeout_ms: 75_000, engine_wait_ms: 75_005,
    };
    for (const [name, value] of Object.entries(expected)) assert.equal(item.properties[name], value, name);
  }
  assert.equal(retry.event, "startup_retry_outcome");
  assert.equal(retry.properties.launch_id, analytics.launchId);
  assert.equal(retry.properties.retry_outcome, "runtime_ready");
  assert.equal(retry.properties.original_failure_code, "ENGINE_START_TIMEOUT");
  assert.equal(f.state().events.length, 4);
  assert.doesNotMatch(JSON.stringify(f.state()), /private/);
});

test("keeps health deadlines distinct, rejects invalid measurements and clears retry state on opt-out", (t) => {
  const f = fixture(t);
  const analytics = f.launch({ summarizeStartup: () => ({ last_completed_phase: "/private" }) });
  f.start(analytics);
  analytics.runtimeSettled("failed", { code: "ENGINE_HEALTH_TIMEOUT", engineWaitMs: -1, configuredTimeoutMs: "private" });
  analytics.enqueue("startup_failed", { failure_reason: "engine_start_failed" });
  const failure = f.state().events.at(-1).properties;
  assert.equal(failure.engine_version, "v2");
  assert.equal(failure.failure_code, "ENGINE_HEALTH_TIMEOUT");
  assert.equal(failure.engine_wait_ms, undefined);
  assert.equal(failure.configured_timeout_ms, undefined);
  assert.doesNotMatch(JSON.stringify(f.state()), /private/);
  analytics.configure(null, "");
  f.start(analytics);
  analytics.runtimeSettled("ready");
  assert.deepEqual(f.state().events.map(({ event }) => event), ["desktop_launch_started"]);
});

test("a failed retry is separate from the original launch failure", (t) => {
  const f = fixture(t);
  const analytics = f.launch({ summarizeStartup: () => ({}) });
  f.start(analytics);
  analytics.runtimeSettled("failed", new AggregateError([{ code: "ENGINE_START_TIMEOUT" }, new Error("private cleanup")]));
  analytics.enqueue("startup_failed", { failure_reason: "engine_start_failed" });
  analytics.runtimeSettled("failed", { code: "ENOENT" });
  analytics.runtimeSettled("ready");
  const retry = f.state().events.at(-1);
  assert.equal(retry.event, "startup_retry_outcome");
  assert.equal(retry.properties.retry_outcome, "runtime_failed");
  assert.equal(retry.properties.original_failure_code, "ENGINE_START_TIMEOUT");
  assert.equal(retry.properties.failure_code, undefined);
  assert.equal(f.state().events.length, 4);
});

test("other startup errors never imply a timeout or a retry", (t) => {
  const f = fixture(t);
  const analytics = f.launch({ summarizeStartup: () => ({}) });
  f.start(analytics);
  analytics.runtimeSettled("failed", { code: "ENOENT", message: "ENGINE_START_TIMEOUT" });
  analytics.enqueue("startup_failed", { failure_reason: "engine_start_failed", failure_code: "ENGINE_START_TIMEOUT", engine_version: "v1" });
  analytics.runtimeSettled("ready");
  assert.equal(f.state().events.at(-1).event, "startup_failed");
  assert.doesNotMatch(JSON.stringify(f.state()), /ENOENT|failure_code|engine_version|TIMEOUT/);
});

test("queues one allowlisted phase summary even when startup settles before consent confirmation", (t) => {
  const f = fixture(t);
  const analytics = f.launch({ summarizeStartup: () => ({
    stalled: true, failed_phase: "engine.v2.serve",
    "phase_ms.runtime.start": 31, "phase_ms.engine.v2.serve": 20,
    "phase_open_ms.window.show": 5, "phase_ms.app.ready": -1,
    "phase_ms./private/home": 17, argument: "private",
  }) });
  analytics.enqueue("startup_failed", {});
  assert.equal(existsSync(f.file), false);
  f.start(analytics);
  analytics.enqueue("startup_ready", {});
  analytics.enqueue("startup_phase_summary", { arbitrary: "private" });
  assert.deepEqual(f.state().events.filter(({ event }) => event === "startup_phase_summary").map(({ properties }) => properties), [{
    launch_id: analytics.launchId, app_version: "1.0.0", outcome: "failed", stalled: true,
    failed_phase: "engine.v2.serve", "phase_ms.runtime.start": 31, "phase_ms.engine.v2.serve": 20,
    "phase_open_ms.window.show": 5,
  }]);
});

test("keeps a previously consented early failure offline until consent is confirmed again", async (t) => {
  const f = fixture(t);
  const first = f.launch();
  f.start(first);
  first.close();
  const next = f.launch({ summarizeStartup: () => ({ stalled: false }) });
  next.startupFailed();
  await next.flush();
  assert.ok(f.state().events.some(({ event }) => event === "startup_phase_summary"));
  next.configure(null, "");
  next.startupFailed();
  assert.equal(existsSync(f.file), false);
  const enterprise = f.launch({ allowed: false, summarizeStartup: () => assert.fail("excluded builds must not summarize") });
  enterprise.startupFailed();
  assert.equal(existsSync(f.file), false);
});

test("resource sampling starts only on approved configuration and stops on opt-out or exit", (t) => {
  const f = fixture(t);
  const calls = [];
  const resourceMonitor = { configure: id => calls.push(id) };
  assert.equal(f.start(f.launch({ allowed: false, resourceMonitor })), false);
  assert.ok(calls.every(id => id === null));
  calls.length = 0;
  const analytics = f.launch({ resourceMonitor });
  assert.deepEqual(calls, []);
  f.start(analytics);
  analytics.configure(null, "");
  f.start(analytics);
  analytics.close();
  assert.deepEqual(calls, [f.config.distinctId, null, f.config.distinctId, null]);
});

function resourceFixture(t, version = "1.2.3") {
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  const warnings = [], summaries = [];
  let reads = 0;
  const renderer = { type: "Tab", cpu: { percentCPUUsage: 55 }, memory: { workingSetSize: 4 * 1024 ** 2 }, name: "private page" };
  const monitor = createResourceMonitor({
    version, totalBytes: 8 * 1024 ** 3,
    read: () => { reads++; return [{ type: "Browser", cpu: { percentCPUUsage: 3 } }, renderer]; },
    tabCount: () => 18,
    summary: (properties) => summaries.push(properties),
    warn: (kind, fingerprint, properties) => warnings.push({ kind, fingerprint, properties }),
  });
  return { monitor, renderer, warnings, summaries, reads: () => reads, tick: (n) => { for (let i = 0; i < n; i++) t.mock.timers.tick(30_000); } };
}

test("sampling follows consent, ignores short spikes and resets after opt-out", (t) => {
  const f = resourceFixture(t);
  f.tick(10);
  assert.equal(f.reads(), 0);
  f.monitor.configure("install");
  f.tick(6); // First reading establishes the CPU baseline.
  assert.deepEqual(f.warnings, []);
  f.monitor.configure(null);
  const reads = f.reads();
  f.tick(32);
  assert.equal(f.reads(), reads);
  f.monitor.configure("install");
  f.tick(5);
  assert.deepEqual(f.warnings, []);
  assert.deepEqual(f.summaries, []);
});

test("distinct installations share one fingerprint per resource and release", (t) => {
  const f = resourceFixture(t);
  for (const id of ["one", "two"]) {
    f.monitor.configure(id);
    f.tick(7);
    assert.equal(f.warnings.at(-1).kind, "cpu");
    f.tick(24);
    assert.equal(f.warnings.at(-1).kind, "memory");
  }
  assert.equal(f.warnings.length, 4);
  assert.deepEqual(f.warnings[0].fingerprint, ["desktop-resource-pressure", "1.2.3", "cpu"]);
  assert.deepEqual(f.warnings[0].fingerprint, f.warnings[2].fingerprint);
  assert.notDeepEqual(f.warnings[0].fingerprint, f.warnings[1].fingerprint);
  assert.equal(f.summaries.length, 2);
  assert.deepEqual(f.summaries[0], { peak_cpu_pct: 50, peak_renderer_cpu_pct: 50, peak_working_set_mib: 4096, peak_renderers: 1, peak_browser_tabs: 16 });
  assert.doesNotMatch(JSON.stringify(f.warnings), /private page|one|two/);
});

test("sleep interrupts sustained pressure and recovery allows another incident after cooldown", (t) => {
  const f = resourceFixture(t, "2.0");
  f.monitor.configure("one");
  f.tick(5);
  t.mock.timers.setTime(Date.now() + 120_000);
  f.tick(3);
  assert.deepEqual(f.warnings, []);
  f.tick(6);
  assert.deepEqual(f.warnings[0].fingerprint, ["desktop-resource-pressure", "2.0", "cpu"]);
  f.renderer.cpu.percentCPUUsage = 0;
  f.tick(1);
  f.renderer.cpu.percentCPUUsage = 55;
  f.tick(7);
  assert.equal(f.warnings.filter(w => w.kind === "cpu").length, 1);
  f.tick(120);
  assert.equal(f.warnings.filter(w => w.kind === "cpu").length, 2);
});
