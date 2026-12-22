import { queryOptions } from "@tanstack/react-query"

import { DenApiError, isDenSessionSnapshotCurrent, type DenClient, type DenSettings } from "@/app/lib/den"
import { getVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context"
import { cloudChatEpoch, currentCloudChat, type CloudChatAddress } from "./cloud-chat-snapshots"

export function cloudRunHistoryKey(org: string, scope: string, sessionId: string) {
  return ["den", "cloud-chat-runs", org, scope, sessionId]
}

export function cloudRunsQuery(input: {
  client: Pick<DenClient, "getCloudChatRuns"> | null
  org: string | null
  scope: string | null
  sessionId: string | null | undefined
  settings: DenSettings
}) {
  const { client, org, scope, sessionId, settings } = input
  const identity = getVerifiedDenIdentity()
  const address: CloudChatAddress | null = org && scope && sessionId && identity?.organizationId === org
    ? { org, scope, sessionId } : null
  const epoch = address && currentCloudChat(address) ? cloudChatEpoch(address) : null
  const available = Boolean(address && client && epoch !== null)
  const isCurrent = () => address !== null && epoch !== null && getVerifiedDenIdentity() === identity
    && isDenSessionSnapshotCurrent(settings) && currentCloudChat(address) && cloudChatEpoch(address) === epoch

  return {
    available,
    isCurrent,
    options: queryOptions({
      queryKey: available && address
        ? [...cloudRunHistoryKey(address.org, address.scope, address.sessionId), settings.baseUrl, settings.apiBaseUrl, epoch]
        : ["den", "cloud-chat-runs", null],
      queryFn: async ({ signal }) => {
        signal.throwIfAborted()
        if (!address || !identity || !client || !isCurrent()) return null
        try {
          const { conversation, runs } = await client.getCloudChatRuns(address.org, address.sessionId, signal)
          signal.throwIfAborted()
          if (!isCurrent() || conversation.createdBy !== identity.principalId || conversation.organizationId !== address.org
            || conversation.nativeSessionId !== address.sessionId) return null
          return runs
        } catch (error) {
          signal.throwIfAborted()
          if (!isCurrent() || (error instanceof DenApiError && [401, 403, 404, 410].includes(error.status))) return null
          throw error
        }
      },
      gcTime: 0,
      staleTime: 1_000,
      retry: false,
      networkMode: "always",
    }),
  }
}
