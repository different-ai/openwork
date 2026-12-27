export function whenIdle(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    const ready = () => {
      signal.removeEventListener("abort", abort);
      resolve();
    };
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(ready, { timeout: 2_000 });
    else setTimeout(ready, 50);
  });
}
