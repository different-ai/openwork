import { expect, jest, test } from "bun:test";
import { registerRetiredErrorFence, startSyncStreamLifecycle, type SyncStreamPhase } from "../src/react-app/domains/session/sync/sync-stream-lifecycle";

test("a watchdog-aborted subscription cannot retire its replacement", async () => {
  jest.useFakeTimers();
  const unregisterFence = registerRetiredErrorFence(() => true);
  const first = Promise.withResolvers<AsyncIterable<unknown>>();
  const second = Promise.withResolvers<AsyncIterable<unknown>>();
  const releaseStream = Promise.withResolvers<void>();
  const subscriptions: AbortSignal[] = [];
  const phases: SyncStreamPhase[] = [];
  const lifecycle = startSyncStreamLifecycle({
    subscribe: (signal) => {
      subscriptions.push(signal);
      return subscriptions.length === 1 ? first.promise : second.promise;
    },
    onEvent: () => {},
    onPhaseChange: (phase) => phases.push(phase),
    staleStreamMs: 100,
    watchdogIntervalMs: 100,
    retryInitialDelayMs: 10,
  });
  try {
    jest.advanceTimersByTime(100);
    expect(subscriptions.map((signal) => signal.aborted)).toEqual([true]);
    expect(lifecycle.getPhase()).toBe("stale");

    jest.advanceTimersByTime(10);
    expect(subscriptions.map((signal) => signal.aborted)).toEqual([true, false]);
    second.resolve((async function* () { await releaseStream.promise; })());
    await Promise.resolve();
    expect(lifecycle.getPhase()).toBe("live");

    first.reject(new Error("Delayed cleanup from the retired subscription"));
    await Promise.resolve();
    expect(lifecycle.getPhase()).toBe("live");
    expect(phases).toEqual(["connecting", "stale", "connecting", "live"]);
    jest.advanceTimersByTime(10);
    expect(subscriptions).toHaveLength(2);

    lifecycle.dispose();
    expect(subscriptions.map((signal) => signal.aborted)).toEqual([true, true]);
  } finally {
    lifecycle.dispose();
    unregisterFence();
    releaseStream.resolve();
    jest.useRealTimers();
  }
});
