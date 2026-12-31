import { hashKey, type QueryClient } from "@tanstack/react-query";
import type { OpenworkSessionHistory } from "@/app/lib/openwork-server";

const MAX_VIEWPORT_SIZE = 32 * 1024 * 1024;
export const MAX_WARM_SIZE = 96 * 1024 * 1024;
export const MAX_RECENT_VIEWPORTS = 200;
const sizes = new WeakMap<OpenworkSessionHistory, number | null>();

function measureViewport(snapshot: OpenworkSessionHistory): number | null {
  let remaining = MAX_VIEWPORT_SIZE;
  function fits(value: unknown, depth: number): boolean {
    remaining -= typeof value === "string" ? value.length + 2 : 8;
    if (remaining < 0 || depth > 32) return false;
    if (!value || typeof value !== "object") return true;
    if (Array.isArray(value)) return value.every((item) => fits(item, depth + 1));
    for (const [key, item] of Object.entries(value)) {
      remaining -= key.length;
      if (!fits(item, depth + 1)) return false;
    }
    return true;
  }
  return fits(snapshot, 0) ? MAX_VIEWPORT_SIZE - remaining : null;
}

export function viewportSize(snapshot: OpenworkSessionHistory) {
  const cached = sizes.get(snapshot);
  if (cached !== undefined) return cached;
  const size = measureViewport(snapshot);
  sizes.set(snapshot, size);
  return size;
}

const histories = new WeakMap<QueryClient, ReturnType<typeof createHistoryCache>>();

function createHistoryCache(client: QueryClient) {
  const cache = client.getQueryCache();
  const pages = new Map<string, { owner: string; size: number | null }>();

  function trim() {
    let remaining = MAX_WARM_SIZE;
    let slots = MAX_RECENT_VIEWPORTS;
    for (const [hash, entry] of Array.from(pages).reverse()) {
      const read = cache.get(hash);
      if (!read) { pages.delete(hash); continue; }
      const owner = cache.get(entry.owner);
      if (read.getObserversCount() || read.state.fetchStatus !== "idle"
        || owner && (owner.getObserversCount() || owner.state.fetchStatus !== "idle")) continue;
      if (slots && entry.size !== null && remaining >= entry.size) {
        remaining -= entry.size;
        slots--;
        continue;
      }
      pages.delete(hash);
      if (owner?.queryKey[0] === "react-session-opening") cache.remove(owner);
      cache.remove(read);
    }
  }

  cache.subscribe((event) => {
    if (event.type === "removed") pages.delete(event.query.queryHash);
    if (event.type === "observerRemoved" && !event.query.getObserversCount()
      && (event.query.queryKey[0] === "react-session-opening" || event.query.queryKey.at(-1) === "pages")) trim();
  });

  return (key: readonly unknown[], ownerKey: readonly unknown[], snapshot: OpenworkSessionHistory) => {
    const hash = hashKey(key);
    pages.delete(hash);
    pages.set(hash, { owner: hashKey(ownerKey), size: viewportSize(snapshot) });
    trim();
  };
}

export function rememberHistoryPage(client: QueryClient, key: readonly unknown[], ownerKey: readonly unknown[], snapshot: OpenworkSessionHistory) {
  const remember = histories.get(client) ?? createHistoryCache(client);
  histories.set(client, remember);
  remember(key, ownerKey, snapshot);
}
