import { useCallback, useMemo, useSyncExternalStore } from "react";

import { hashKey, type QueryClient } from "@tanstack/react-query";

import { getReactQueryClient } from "./query-client";

function subscribeToQueries(queryClient: QueryClient, hashes: ReadonlySet<string>, callback: () => void) {
  if (hashes.size === 0) return () => {};
  return queryClient.getQueryCache().subscribe((event) => {
    if (hashes.has(event.query.queryHash)) callback();
  });
}

export function useQueryCacheState<T>(queryKey: readonly unknown[] | null, fallback: T): T {
  const queryClient = getReactQueryClient();
  const hash = queryKey ? hashKey(queryKey) : null;
  const subscribe = useCallback(
    (callback: () => void) => subscribeToQueries(queryClient, new Set(hash === null ? [] : [hash]), callback),
    [hash, queryClient],
  );
  return useSyncExternalStore(
    subscribe,
    () => (hash === null ? fallback : queryClient.getQueryCache().get<T>(hash)?.state.data ?? fallback),
    () => fallback,
  );
}

export function useQueryCacheArrayState<T>(
  queryKeys: readonly (readonly unknown[])[],
  fallback: T[],
): T[] {
  const queryClient = getReactQueryClient();
  const { getSnapshot, subscribe } = useMemo(() => {
    const cache = queryClient.getQueryCache();
    const hashes = new Set(queryKeys.map(hashKey));
    let previousValue = fallback;

    return {
      subscribe: (callback: () => void) => subscribeToQueries(queryClient, hashes, callback),
      getSnapshot: () => {
        const value: T[] = [];
        for (const hash of hashes) value.push(...cache.get<T[]>(hash)?.state.data ?? []);
        if (value.length !== previousValue.length || value.some((item, index) => item !== previousValue[index])) {
          previousValue = value;
        }
        return previousValue;
      },
    };
  }, [fallback, queryClient, queryKeys]);

  return useSyncExternalStore(subscribe, getSnapshot, () => fallback);
}

export function useQueryCacheSelection<T extends string | number | boolean | null>(
  select: (queryClient: QueryClient) => T,
  serverValue: T,
): T {
  const queryClient = getReactQueryClient();
  return useSyncExternalStore(
    (callback) => queryClient.getQueryCache().subscribe(callback),
    () => select(queryClient),
    () => serverValue,
  );
}
