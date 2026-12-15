import { useQuery, type QueryClient } from "@tanstack/react-query"

import type { DenClient } from "@/app/lib/den"

import { isDesktopRuntime } from "@/app/lib/runtime-env"
import { useAutomationsDenContext } from "@/react-app/domains/automations/use-automations"
import {
  ORG_FEATURE_STALE_MS,
  orgFeatureRefetchInterval,
  useOrgFeatureInvalidation,
} from "@/react-app/infra/org-feature-polling"

export type OrgFeatureOptions = {
  desktopOnly?: boolean
  active?: boolean
  memberScope?: string
}

const ORG_FEATURES_QUERY_PREFIX = ["den", "org-features"] as const

function orgFeaturesQueryKey(organizationId: string | null, memberScope?: string) {
  return memberScope ? [...ORG_FEATURES_QUERY_PREFIX, organizationId, memberScope] : [...ORG_FEATURES_QUERY_PREFIX, organizationId]
}

export async function readVerifiedMemberOrgFeature(queryClient: QueryClient, member: {
  client: DenClient
  organizationId: string
  memberScope: string
}, name: string): Promise<boolean> {
  const features = await queryClient.fetchQuery({
    queryKey: orgFeaturesQueryKey(member.organizationId, member.memberScope),
    queryFn: () => member.client.getOrgFeatures(member.organizationId),
    staleTime: ORG_FEATURE_STALE_MS,
    retry: false,
  })
  return features[name] === true
}

export function useOrgFeatureState(name: string, options: OrgFeatureOptions = {}) {
  const context = useAutomationsDenContext()
  useOrgFeatureInvalidation(ORG_FEATURES_QUERY_PREFIX)
  const allowed = options.active !== false && context.ready && Boolean(context.client && context.organizationId)
    && (!options.desktopOnly || isDesktopRuntime())
  const query = useQuery({
    queryKey: orgFeaturesQueryKey(context.organizationId, options.memberScope),
    queryFn: () => {
      if (!context.client || !context.organizationId) throw new Error("Organization is not ready")
      return context.client.getOrgFeatures(context.organizationId)
    },
    enabled: allowed,
    staleTime: ORG_FEATURE_STALE_MS,
    retry: false,
    refetchInterval: orgFeatureRefetchInterval,
    refetchIntervalInBackground: false,
  })
  const data = !allowed ? false : query.data === undefined ? undefined : query.data[name] === true
  return {
    enabled: data === true,
    data,
    ready: !allowed || !query.isPending,
    resolved: allowed && query.data !== undefined && !query.isError,
    isLoading: allowed && query.isLoading,
    isError: allowed && query.isError,
  }
}

export function useOrgFeature(name: string, options: OrgFeatureOptions = {}): boolean {
  return useOrgFeatureState(name, options).enabled
}
