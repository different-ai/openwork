import { createContext, useMemo } from "react";
import type { DenSettings } from "@/app/lib/den";

export const UnassignedDraftContext = createContext("");

export function useUnassignedDraftKey(
  { baseUrl, apiBaseUrl, activeOrgId, authToken }: Pick<DenSettings, "baseUrl" | "apiBaseUrl" | "activeOrgId" | "authToken">,
  principalId: string | null | undefined,
) {
  return useMemo(() => "pending:" + crypto.randomUUID(), [baseUrl, apiBaseUrl, activeOrgId, authToken, principalId]);
}
