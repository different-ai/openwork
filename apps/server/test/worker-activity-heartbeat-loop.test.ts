import assert from "node:assert/strict";
import test from "node:test";
import {
  ACTIVITY_HEARTBEAT_FIRST_RETRY_MS,
  nextWorkerActivityHeartbeatDelay,
  runWorkerActivityHeartbeatLoop,
} from "../src/worker-activity-heartbeat.js";

const intervalMs = 5 * 60_000;
const config = { enabled: true, workerId: "worker", url: "https://den.invalid/heartbeat", token: "secret", intervalMs, activeWindowMs: intervalMs };
const logger = { log: () => undefined };

function manualSchedule() {
  const delays: number[] = [];
  let next: (() => void) | undefined;
  return {
    delays,
    schedule: (run: () => void, delayMs: number) => {
      delays.push(delayMs);
      next = run;
      return () => { next = undefined; };
    },
    fire: () => {
      const run = next;
      next = undefined;
      run?.();
    },
  };
}

async function settle() {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

test("an incomplete heartbeat retries soon, doubling up to the interval", () => {
  let retryMs: number | null = null;
  const delays: number[] = [];
  for (let i = 0; i < 8; i += 1) {
    const next = nextWorkerActivityHeartbeatDelay({ complete: false, previousRetryMs: retryMs, intervalMs });
    delays.push(next.delayMs);
    retryMs = next.retryMs;
  }
  assert.deepEqual(delays, [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000]);
  assert.deepEqual(nextWorkerActivityHeartbeatDelay({ complete: true, previousRetryMs: 40_000, intervalMs }), { delayMs: intervalMs, retryMs: null });
});

test("at boot, before the engine answers, the heartbeat still reports liveness and retries within seconds", async () => {
  const posted: unknown[] = [];
  let engineReady = false;
  const timers = manualSchedule();
  const handle = runWorkerActivityHeartbeatLoop({
    config,
    logger,
    now: () => 1_000_000,
    listSessions: async () => {
      if (!engineReady) throw new Error("opencode_request_failed");
      return [{ time: { updated: 1_000_000 - 1_000 } }];
    },
    fetchImpl: async (_url, init) => {
      posted.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    },
    schedule: timers.schedule,
  });

  await settle();
  assert.equal(posted.length, 1, "the boot heartbeat reaches Den even though sessions are unavailable");
  assert.deepEqual(posted[0], { sentAt: new Date(1_000_000).toISOString(), isActiveRecently: false, lastActivityAt: null, openSessionCount: 0 });
  assert.deepEqual(timers.delays, [ACTIVITY_HEARTBEAT_FIRST_RETRY_MS]);

  engineReady = true;
  timers.fire();
  await settle();
  assert.equal(posted.length, 2);
  assert.equal((posted[1] as { isActiveRecently: boolean }).isActiveRecently, true, "the retry reports real activity once the engine answers");
  assert.deepEqual(timers.delays, [ACTIVITY_HEARTBEAT_FIRST_RETRY_MS, intervalMs], "a complete heartbeat returns to the normal interval");
  handle.stop();
});

test("a heartbeat Den did not accept retries soon instead of waiting the interval", async () => {
  const timers = manualSchedule();
  let attempts = 0;
  const handle = runWorkerActivityHeartbeatLoop({
    config,
    logger,
    listSessions: async () => [],
    fetchImpl: async () => {
      attempts += 1;
      return new Response(null, { status: attempts < 3 ? 503 : 200 });
    },
    schedule: timers.schedule,
  });
  await settle();
  timers.fire();
  await settle();
  timers.fire();
  await settle();
  assert.equal(attempts, 3);
  assert.deepEqual(timers.delays, [5_000, 10_000, intervalMs]);
  handle.stop();
});

test("stop cancels the next heartbeat", async () => {
  const timers = manualSchedule();
  let attempts = 0;
  const handle = runWorkerActivityHeartbeatLoop({
    config,
    logger,
    listSessions: async () => [],
    fetchImpl: async () => { attempts += 1; return Response.json({ ok: true }); },
    schedule: timers.schedule,
  });
  await settle();
  handle.stop();
  timers.fire();
  await settle();
  assert.equal(attempts, 1);
});
