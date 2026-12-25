import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { ORG_FEATURE_STALE_MS, orgFeatureRefetchInterval } from "./org-feature-polling"
import { createDenClient, isDenSessionSnapshotCurrent, readDenSettings, type DenClient } from "@/app/lib/den"
import { t } from "@/i18n"

export const ORG_FEATURES_QUERY_PREFIX = ["den", "org-features"] as const

export function orgFeaturesQueryKey(organizationId: string | null, memberScope?: string) {
  return memberScope ? [...ORG_FEATURES_QUERY_PREFIX, organizationId, memberScope] : [...ORG_FEATURES_QUERY_PREFIX, organizationId]
}

export function readOrgFeatureSnapshot(client: DenClient, organizationId: string) {
  return client.getOrgFeatures(organizationId)
}

export function currentOrgFeatureReader(client: DenClient | null, organizationId: string | null, memberScope?: string) {
  const snapshot = client && organizationId ? readDenSettings() : null
  function changed() {
    return new DOMException(t("app.organization_changed_2"), "AbortError")
  }
  async function readReplacement() {
    if (memberScope) throw changed()
    const current = readDenSettings()
    if (!snapshot || !organizationId || !current.authToken || current.activeOrgId !== organizationId
      || current.apiBaseUrl !== snapshot.apiBaseUrl || current.baseUrl !== snapshot.baseUrl) throw changed()
    const next = createDenClient({ ...current, token: current.authToken })
    const features = await readOrgFeatureSnapshot(next, organizationId)
    if (!isDenSessionSnapshotCurrent(current)) throw changed()
    return features
  }
  return async () => {
    if (!snapshot || !client || !organizationId) throw new Error(t("common.organization_is_not_ready"))
    if (!isDenSessionSnapshotCurrent(snapshot)) return readReplacement()
    try {
      const features = await readOrgFeatureSnapshot(client, organizationId)
      if (isDenSessionSnapshotCurrent(snapshot)) return features
    } catch (error) {
      if (isDenSessionSnapshotCurrent(snapshot)) throw error
    }
    return readReplacement()
  }
}

export function useCurrentOrgFeatures<T = Record<string, boolean>>(context: { client: DenClient | null; organizationId: string | null }, options: {
  enabled: boolean
  memberScope?: string
  staleTime?: number
  poll?: boolean
  select?: (features: Record<string, boolean>) => T
}) {
  const { client, organizationId } = context
  const queryFn = useMemo(() => currentOrgFeatureReader(client, organizationId, options.memberScope), [client, organizationId, options.memberScope])
  return useQuery({
    queryKey: orgFeaturesQueryKey(organizationId, options.memberScope),
    queryFn,
    select: options.select,
    enabled: options.enabled && Boolean(client && organizationId),
    structuralSharing: false,
    staleTime: options.staleTime ?? ORG_FEATURE_STALE_MS,
    retry: false,
    refetchInterval: options.poll ? orgFeatureRefetchInterval : false,
    refetchIntervalInBackground: false,
  })
}
