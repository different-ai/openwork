import { useQuery, useQueryClient } from "@tanstack/react-query";
import { acceptUiData, type UiData } from "@openwork/ui/modules";

export function useLocalUiData(session: string | null, granted: () => boolean) {
  const cache = useQueryClient();
  const queryKey = ["local-ui-data", session];
  const enabled = !!session && import.meta.env.OPENWORK_UI_DATA_ENABLED === "1";
  const query = useQuery({
    queryKey, enabled, retry: false, gcTime: 0, refetchInterval: 1000, networkMode: "always",
    queryFn: async ({ signal }) => {
      if (!granted()) throw new Error("Local preview ended.");
      const response = await fetch("/__openwork_ui_data", { signal, cache: "no-store", credentials: "omit" });
      if (!response.ok) throw new Error("Check the local UI data file.");
      const input: unknown = await response.json();
      signal.throwIfAborted();
      if (!granted()) throw new Error("Local preview ended.");
      return acceptUiData(cache.getQueryData<UiData>(queryKey), input);
    },
  });
  return { enabled, data: enabled && granted() ? query.data : undefined };
}
