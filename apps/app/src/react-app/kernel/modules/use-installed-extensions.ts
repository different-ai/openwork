import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { freshGrant } from "./activation";
import type { ExtensionConnection, Installations } from "./installed-extensions";

const ttl = 25_000;

export function useInstalledExtensions(connection: ExtensionConnection | undefined, session: string | null, granted: () => boolean) {
  const cache = useQueryClient();
  const queryKey = useMemo(() => ["den", "installed-extensions", session], [session]);
  const catalog = useQuery<Installations>({
    queryKey, enabled: !!connection && !!session, retry: false, gcTime: 0, staleTime: ttl,
    refetchOnWindowFocus: "always",
    refetchInterval: ({ state: { data } }) => data?.pins.length === 0 && !data.persistent && !data.behaviors?.length && !data.pendingBehavior ? false : 10_000,
    queryFn: async ({ signal }) => {
      if (!connection || !session) throw new Error("Select a signed-in workspace first.");
      return connection.discover(granted, signal);
    },
  });
  const current = connection && session && catalog.isSuccess && !catalog.isStale && !catalog.isPaused ? catalog.data : null;
  const visible = useMemo(() => () => {
    const state = cache.getQueryState<Installations>(queryKey);
    return granted() && freshGrant(state, ttl) ? state?.data : undefined;
  }, [cache, granted, queryKey]);
  const pins = current?.pins;
  const digest = current?.digest;
  const ui = useMemo(() => {
    if (!connection || !pins?.length || !digest) return null;
    return connection.bind({ digest, pins }, () => visible()?.pins === pins, () => {
      cache.setQueryData(queryKey, null);
      void cache.invalidateQueries({ queryKey, exact: true });
    });
  }, [cache, connection, queryKey, digest, pins, visible]);
  const approval = current?.persistent;
  const persistent = useMemo(() => approval && { ...approval, current: () => visible()?.persistent === approval }, [approval, visible]);
  const choices = current?.behaviors;
  const behaviors = useMemo(() => choices?.map(choice => ({
    ...choice,
    current: () => visible()?.behaviors?.some(item => item.pin === choice.pin && item.variant === choice.variant) === true,
  })) ?? [], [choices, visible]);
  return { ui, persistent, behaviors };
}
