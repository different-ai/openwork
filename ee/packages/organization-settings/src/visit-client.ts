import { hashKey, MutationCache, onlineManager, QueryClient } from "@tanstack/react-query"

export function requireOnlineWrite() {
  if (!onlineManager.isOnline()) throw new Error("You’re offline. Reconnect and try again.")
}

export function createVisitClient(app: QueryClient, prefix: string) {
  return new QueryClient({
    queryCache: app.getQueryCache(),
    mutationCache: new MutationCache({ onMutate: requireOnlineWrite }),
    defaultOptions: {
      queries: {
        queryKeyHashFn: key => prefix + hashKey(key),
        refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false, staleTime: 15000, gcTime: 60000,
      },
      mutations: { networkMode: "always", retry: false, gcTime: 0 },
    },
  })
}
