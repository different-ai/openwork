import { expect, test } from "bun:test";
import { createEngineRoutingPoller } from "../src/react-app/shell/engine-routing-poller";
import { OpenworkServerError, parseRetryAfterMs } from "../src/app/lib/openwork-server";

function harness(read: () => Promise<boolean>) {
  const delays: number[] = [];
  const published: boolean[] = [];
  let next: (() => void) | undefined;
  const poller = createEngineRoutingPoller({
    publish: (_key, routing) => { published.push(routing); },
    onError: () => undefined,
    schedule: (run, delayMs) => {
      delays.push(delayMs);
      next = run;
      return () => { next = undefined; };
    },
    retryAfterMs: (error) => error instanceof OpenworkServerError && error.status === 503 ? error.retryAfterMs : undefined,
  });
  poller.reconcile([{ key: "server", read }]);
  return {
    delays,
    published,
    poller,
    fire: async () => {
      const run = next;
      next = undefined;
      run?.();
      await settle();
    },
  };
}

async function settle() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

const notReady = () => new OpenworkServerError(503, "request_failed", "Service Unavailable", undefined, 5_000);

test("a workspace that is still starting is checked again on the server's Retry-After, not after a growing backoff", async () => {
  let attempts = 0;
  const h = harness(async () => {
    attempts += 1;
    if (attempts <= 3) throw notReady();
    return true;
  });
  await settle();
  await h.fire();
  await h.fire();
  await h.fire();
  expect(h.delays).toEqual([5_000, 5_000, 5_000, 15_000]);
  expect(h.published).toEqual([true]);
  h.poller.dispose();
});

test("failures without a Retry-After still back off up to two minutes", async () => {
  const h = harness(async () => { throw new Error("Request timed out."); });
  await settle();
  for (let i = 0; i < 4; i += 1) await h.fire();
  expect(h.delays).toEqual([30_000, 60_000, 120_000, 120_000, 120_000]);
  h.poller.dispose();
});

test("a Retry-After hint is bounded so it neither spins nor stalls the poll", async () => {
  const hints = [0, 600_000];
  const h = harness(async () => { throw new OpenworkServerError(503, "request_failed", "x", undefined, hints.shift()); });
  await settle();
  await h.fire();
  expect(h.delays).toEqual([1_000, 15_000]);
  h.poller.dispose();
});

test("Retry-After accepts delay-seconds and HTTP dates", () => {
  expect(parseRetryAfterMs("5")).toBe(5_000);
  expect(parseRetryAfterMs(null)).toBeUndefined();
  expect(parseRetryAfterMs("soon")).toBeUndefined();
  const now = Date.parse("2026-11-24T22:00:00Z");
  expect(parseRetryAfterMs("Tue, 24 Nov 2026 22:00:07 GMT", now)).toBe(7_000);
  expect(parseRetryAfterMs("Tue, 24 Nov 2026 21:59:00 GMT", now)).toBe(0);
});
