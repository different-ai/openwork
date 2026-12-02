type RoutingSource = { key: string; read: () => Promise<boolean> };
type Poll = { refresh: () => void; dispose: () => void };

const POLL_MS = 15_000;
const MAX_BACKOFF_MS = 120_000;
const MIN_RETRY_AFTER_MS = 1_000;
const MAX_RETRY_AFTER_MS = POLL_MS;

export function createEngineRoutingPoller(options: {
  publish: (key: string, routing: boolean) => void;
  onError: (error: unknown) => void;
  schedule: (run: () => void, delayMs: number) => () => void;
  retryAfterMs?: (error: unknown) => number | undefined;
}) {
  const polls = new Map<string, Poll>();
  function start(source: RoutingSource): Poll {
    let disposed = false;
    let inFlight = false;
    let pending = false;
    let delay = POLL_MS;
    let nextDelay = POLL_MS;
    let cancelTimer: (() => void) | undefined;
    const run = async () => {
      if (disposed || inFlight) return;
      inFlight = true;
      try {
        const routing = await source.read();
        if (!disposed && !pending) {
          delay = POLL_MS;
          nextDelay = delay;
          options.publish(source.key, routing);
        }
      } catch (error) {
        if (!disposed && !pending) {
          const hinted = options.retryAfterMs?.(error);
          if (hinted !== undefined && Number.isFinite(hinted)) {
            nextDelay = Math.min(Math.max(hinted, MIN_RETRY_AFTER_MS), MAX_RETRY_AFTER_MS);
          } else {
            delay = Math.min(delay * 2, MAX_BACKOFF_MS);
            nextDelay = delay;
          }
          options.onError(error);
        }
      } finally {
        inFlight = false;
        if (!disposed) {
          if (pending) {
            pending = false;
            void run();
          } else {
            cancelTimer = options.schedule(() => {
              cancelTimer = undefined;
              void run();
            }, nextDelay);
          }
        }
      }
    };
    void run();
    return {
      refresh() {
        if (disposed) return;
        cancelTimer?.();
        cancelTimer = undefined;
        delay = POLL_MS;
        nextDelay = POLL_MS;
        if (inFlight) pending = true;
        else void run();
      },
      dispose() {
        disposed = true;
        cancelTimer?.();
      },
    };
  }
  return {
    reconcile(sources: RoutingSource[]) {
      const keys = new Set(sources.map((source) => source.key));
      for (const [key, poll] of polls) {
        if (keys.has(key)) continue;
        poll.dispose();
        polls.delete(key);
      }
      for (const source of sources) {
        if (!polls.has(source.key)) polls.set(source.key, start(source));
      }
    },
    refresh() {
      for (const poll of polls.values()) poll.refresh();
    },
    dispose() {
      for (const poll of polls.values()) poll.dispose();
      polls.clear();
    },
  };
}
