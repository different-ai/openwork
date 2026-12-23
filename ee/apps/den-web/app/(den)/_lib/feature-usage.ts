import type { FeatureKey } from "@openwork/features";
import { requestJson } from "./den-flow";
import { dashboardLifetime } from "./dashboard-host";

function usageQueue(signal?: AbortSignal) {
  const reported = new Set<FeatureKey>();
  const pending = new Set<FeatureKey>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  signal?.addEventListener("abort", () => {
    clearTimeout(timer);
    pending.clear();
    reported.clear();
  }, { once: true });

  function flush() {
    timer = undefined;
    const features = [...pending];
    pending.clear();
    if (signal?.aborted || features.length === 0) return;
    void requestJson("/v1/org/feature-usage", { method: "POST", body: JSON.stringify({ features }), keepalive: true }, 10_000).catch(() => {});
  }
  return (key: FeatureKey) => {
    if (signal?.aborted || reported.has(key)) return;
    reported.add(key);
    pending.add(key);
    timer ??= setTimeout(flush, 2_000);
  };
}

const standalone = usageQueue();
const visits = new WeakMap<AbortSignal, ReturnType<typeof usageQueue>>();

export function markFeatureUsed(key: FeatureKey): void {
  if (typeof window === "undefined") return;
  const signal = dashboardLifetime();
  if (!signal) return standalone(key);
  if (signal.aborted) return;
  const mark = visits.get(signal) ?? usageQueue(signal);
  visits.set(signal, mark);
  mark(key);
}
