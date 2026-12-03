import { useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { z, type ZodType } from "zod";

import { DenApiError } from "@/app/lib/den";
import { denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { mcpAppDocuments } from "@/app/lib/mcp-app-document-store";

const SAVED_SCOPE = "openwork.agents.saved.v1";
const MAX_SAVED_CHARS = 4_000_000;

const envelopeSchema = z.object({ savedAt: z.number().int().nonnegative(), value: z.unknown() });

type Written = { text: string; at: number };

const written = new Map<string, Written>();

export function forgetAgentDataWrites(): void {
  written.clear();
}

if (typeof window !== "undefined") window.addEventListener(denSettingsChangedEvent, forgetAgentDataWrites);

export function saveAgentData(key: QueryKey, value: unknown, options: { minIntervalMs?: number; now?: number } = {}): void {
  const entry = JSON.stringify(key);
  const text = JSON.stringify(value);
  const now = options.now ?? Date.now();
  const last = written.get(entry);
  if (last?.text === text) return;
  if (last && options.minIntervalMs !== undefined && now - last.at < options.minIntervalMs) return;
  written.set(entry, { text, at: now });
  if (text.length > MAX_SAVED_CHARS) {
    void mcpAppDocuments.remove(SAVED_SCOPE, entry);
    return;
  }
  void mcpAppDocuments.save(SAVED_SCOPE, entry, JSON.stringify({ savedAt: now, value }), now);
}

export async function readAgentData<T>(key: QueryKey, schema: ZodType<T>): Promise<{ savedAt: number; value: T } | null> {
  const text = await mcpAppDocuments.read(SAVED_SCOPE, JSON.stringify(key));
  if (!text) return null;
  try {
    const envelope = envelopeSchema.safeParse(JSON.parse(text));
    if (!envelope.success) return null;
    const value = schema.safeParse(envelope.data.value);
    return value.success ? { savedAt: envelope.data.savedAt, value: value.data } : null;
  } catch {
    return null;
  }
}

export function couldNotReachCloud(error: unknown): boolean {
  if (error === null || error === undefined) return false;
  return !(error instanceof DenApiError) || error.status >= 500;
}

export function useSavedAgentData<T>(key: QueryKey, schema: ZodType<T>, enabled: boolean) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ["agent-saved-data", ...key],
    queryFn: async () => {
      const saved = await readAgentData(key, schema);
      if (!saved || queryClient.getQueryData(key) !== undefined) return null;
      queryClient.setQueryData(key, saved.value, { updatedAt: saved.savedAt });
      if (queryClient.isFetching({ queryKey: key, exact: true }) === 0) void queryClient.invalidateQueries({ queryKey: key, exact: true });
      return saved.savedAt;
    },
    enabled,
    networkMode: "always",
    staleTime: Infinity,
    retry: false,
  });
}
