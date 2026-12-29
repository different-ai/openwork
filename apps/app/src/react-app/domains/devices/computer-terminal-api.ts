import { z } from "zod";
import { DenApiError, getOrganizationFeatureContext, readDenSettings, requestComputerTerminal, type TerminalClientRequest } from "@/app/lib/den";
import { readOrgSelectionPending } from "@/app/lib/den-sign-in-intent";
import { orgFeaturesQueryKey } from "../../infra/org-feature-query";
import { getReactQueryClient } from "../../infra/query-client";

const terminalListSchema = z.object({
  computers: z.array(z.object({ id: z.string(), label: z.string(), platform: z.string() })),
});
const terminalClientResponseSchema = z.object({
  output: z.array(z.object({ seq: z.int().min(1), data: z.string().max(16_384) })),
  attached: z.boolean(),
});

export type { TerminalClientRequest };
export type TerminalClientResponse = z.infer<typeof terminalClientResponseSchema>;

async function readTerminalResponse<T>(schema: z.ZodType<T>, body: TerminalClientRequest | undefined, signal?: AbortSignal): Promise<T> {
  const result = schema.safeParse(await requestComputerTerminal(body, signal));
  if (!result.success) {
    throw new DenApiError(502, "invalid_terminal_response", "Den returned an invalid computer terminal response.");
  }
  return result.data;
}

export const terminalApi = {
  list(signal?: AbortSignal) {
    return readTerminalResponse(terminalListSchema, undefined, signal);
  },

  exchange({ computerId, code, after, action, data, cols, rows }: TerminalClientRequest, signal?: AbortSignal): Promise<TerminalClientResponse> {
    return readTerminalResponse(terminalClientResponseSchema, { computerId, code, after, action, data, cols, rows }, signal);
  },
};

export function computerTerminalsEnabled(): boolean {
  const settings = readDenSettings();
  if (!settings.activeOrgId || !settings.authToken || readOrgSelectionPending().pending) return false;
  const query = getReactQueryClient().getQueryState<Record<string, boolean>>(orgFeaturesQueryKey(settings.activeOrgId));
  const features = query?.status === "success" ? getOrganizationFeatureContext(query.data, settings)?.features : undefined;
  return features?.computers === true && features.computerTerminals === true;
}
