"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { LiveSession } from "@openwork/types/workspace-realtime";
import { useWorkspaceChannel } from "@openwork/ui/workspace-channel";
import { requestJson } from "./den-flow";

type View = { cursor: string };
type Read<T extends View> = { cursor: string; live?: LiveSession; view?: T };

export function useGuestView<T extends View>(queryKey: string[], path: string, decode: (payload: unknown) => Read<T>, enabled = true) {
  const cache = useQueryClient();
  const { channel, connection } = useWorkspaceChannel(cache, JSON.stringify(queryKey), {
    refresh() { void cache.refetchQueries({ queryKey, exact: true }); },
    ended() { cache.setQueryData<T | null>(queryKey, saved => saved && null); },
  });
  const ended = connection.state === "access-ended";
  const query = useQuery<T | null>({
    queryKey, enabled: enabled && !ended,
    retry: false, gcTime: 0, staleTime: channel.live() ? Infinity : 8500, refetchOnWindowFocus: false,
    refetchIntervalInBackground: true,
    refetchInterval: state => state.state.data === null || channel.live() ? false : state.state.error ? 3000 : 250,
    queryFn: async ({ signal }) => {
      const previous = cache.getQueryData<T | null>(queryKey);
      const params = new URLSearchParams();
      if (previous) params.set("after", previous.cursor);
      const input = channel.request();
      if (input) params.set("live", "1");
      if (input?.challenge) params.set("challenge", input.challenge);
      try {
        const { response, payload } = await requestJson(path + (params.size ? "?" + params : ""), {
          method: "POST", cache: "no-store", signal,
        }, 9000);
        signal.throwIfAborted();
        if ([401, 403, 404, 410].includes(response.status)) {
          channel.revoke();
          return null;
        }
        if (!response.ok) throw new Error("Access check unavailable.");
        const { cursor, live, view } = decode(payload);
        const current = view ?? (previous?.cursor === cursor ? previous : null);
        if (!current) throw new Error("Unrecognized shared records.");
        channel.accept(input, live, view ? "snapshot" : undefined);
        return channel.read().state === "access-ended" ? null : current;
      } catch (error) {
        if (!signal.aborted) channel.failed();
        throw error;
      }
    },
  });
  const ready = !ended && connection.state !== "offline" && query.isSuccess && !query.isStale && !query.isPaused;
  function canWrite() {
    const current = cache.getQueryState<T | null>(queryKey);
    const state = channel.read().state;
    return current?.data && current.status === "success" && current.fetchStatus !== "paused" &&
      state !== "offline" && state !== "access-ended" && (channel.live() || Date.now() - current.dataUpdatedAt <= 8500);
  }
  return { data: ended ? null : query.data, isLoading: query.isLoading, ready, canWrite };
}
