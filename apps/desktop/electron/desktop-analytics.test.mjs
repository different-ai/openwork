import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDesktopAnalytics, postAnalyticsBatch } from "./desktop-analytics.mjs";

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
      analytics.setRollout(true);
      return analytics.configure(config, "project");
    },
  };
}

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
  assert.equal(next.configure(f.config, "project"), true, "the last rollout survives an offline restart");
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
  assert.equal(f.launch().configure(f.config, "project"), false);
  assert.equal(existsSync(f.file), false);
});

test("the rollout kill switch and excluded distribution purge storage", (t) => {
  const f = fixture(t);
  const analytics = f.launch();
  analytics.configure(f.config, "project");
  assert.equal(existsSync(f.file), false, "default off");
  f.start(analytics);
  analytics.setRollout(false);
  assert.equal(existsSync(f.file), false);
  f.start(analytics);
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
    analytics.setRollout(true);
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

test("queues one allowlisted phase summary even when startup settles before rollout configuration", (t) => {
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
