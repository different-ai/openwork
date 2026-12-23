import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useSyncExternalStore } from "react"
import type { CloudChatLiveReply } from "@openwork/types/den/remote-sessions"
import { createDenClient, isDenSessionSnapshotCurrent, type DenSettings } from "@/app/lib/den"
import { isWindowInView, subscribeWindowInView } from "@/react-app/infra/window-in-view"
import { getVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context"
import { cloudChatEpoch, currentCloudChat, type CloudChatAddress } from "./cloud-chat-snapshots"
import { useRemoteThreadStore, type RemoteThreadEntry } from "./remote-thread-store"
import { t } from "@/i18n"

const POLL_GAP_MS = 125
const MAX_UNCHANGED_GAP_MS = 1_000

type LiveSample = CloudChatLiveReply & { pollAfter: number }

function runningTurn(entry: RemoteThreadEntry | undefined, address: CloudChatAddress): number | null {
  const status = entry?.status
  if (!entry || entry.start.cloudChat !== true || entry.start.target !== "cloud"
    || entry.organizationId !== address.org || entry.start.sessionId !== address.sessionId
    || entry.viewers === 0 || entry.stale || entry.checkedAt === null || entry.followedUpAt !== null
    || status?.state !== "running" || status.target !== "cloud" || status.sessionId !== address.sessionId || status.error) return null
  return entry.activeSince ?? entry.firstSeenAt
}

export function useCloudLiveReply({ entry, address, account, enabled }: {
  entry: RemoteThreadEntry
  address: CloudChatAddress | null
  account: DenSettings | null
  enabled: boolean
}): CloudChatLiveReply["reply"] {
  const inView = useSyncExternalStore(subscribeWindowInView, isWindowInView, () => false)
  const queryClient = useQueryClient()
  const identity = getVerifiedDenIdentity()
  const token = account?.authToken?.trim()
  const run = enabled && inView && address ? runningTurn(entry, address) : null
  const epoch = run !== null && address && currentCloudChat(address) ? cloudChatEpoch(address) : null
  const isCurrent = () => Boolean(address && account && token && identity && run !== null && epoch !== null
    && isWindowInView() && getVerifiedDenIdentity() === identity && isDenSessionSnapshotCurrent(account)
    && currentCloudChat(address) && cloudChatEpoch(address) === epoch
    && runningTurn(useRemoteThreadStore.getState().threads[entry.start.key], address) === run)
  const active = isCurrent()
  const query = useQuery({
    queryKey: ["den", "cloud-live-reply", active && address && account
      ? [address.scope, address.org, address.sessionId, account.baseUrl, account.apiBaseUrl, epoch, run] : null],
    enabled: active,
    queryFn: async ({ queryKey, signal }): Promise<LiveSample> => {
      if (!address || !account || !token || !isCurrent()) throw new Error(t("session.cloud_chat_is_no_longer_active"))
      const previous = queryClient.getQueryData<LiveSample>(queryKey)
      const cursor = previous?.cursor ?? "0"
      const client = createDenClient({ baseUrl: account.baseUrl, apiBaseUrl: account.apiBaseUrl, token })
      const sample = await client.getCloudChatLiveReply(address.org, address.sessionId, cursor, signal)
      signal.throwIfAborted()
      if (!isCurrent()) throw new Error(t("session.cloud_chat_is_no_longer_active"))
      return {
        ...sample,
        pollAfter: sample.cursor === cursor
          ? Math.min(MAX_UNCHANGED_GAP_MS, 2 * (previous?.pollAfter ?? POLL_GAP_MS))
          : POLL_GAP_MS,
      }
    },
    gcTime: 0,
    retry: false,
    retryOnMount: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: ({ state }) => active && state.status === "success" && state.fetchStatus === "idle"
      ? state.data?.pollAfter ?? false : false,
  })
  return active && !query.isError ? query.data?.reply ?? null : null
}
