import { hashKey, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"

import { createElement, lazy, Suspense, useCallback, useMemo, useSyncExternalStore } from "react"
import { createDenClient, getOrganizationFeatureContext, isDenSessionSnapshotCurrent, readDenSettings, type DenClient, type DenOrganizationContext } from "@/app/lib/den"
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events"
import { readOrgSelectionPending } from "@/app/lib/den-sign-in-intent"
import { useDenAuth } from "@/react-app/kernel/den-auth-context"
import { createOrganizationScope, organizationAccessKey, type OrganizationSession } from "@/react-app/infra/organization-session"
export type { OrganizationSession } from "@/react-app/infra/organization-session"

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
    structuralSharing: false,
    staleTime: ORG_FEATURE_STALE_MS,
    retry: false,
  })
  return features[name] === true
}

async function readCurrentFeatures(client: DenClient, organizationId: string) {
  const settings = readDenSettings()
  if (!settings.authToken || settings.activeOrgId !== organizationId) return client.getOrgFeatures(organizationId)
  const read = (snapshot: typeof settings) => createDenClient({ ...snapshot, token: snapshot.authToken }).getOrgFeatures(organizationId)
  try {
    const features = await read(settings)
    if (isDenSessionSnapshotCurrent(settings)) return features
  } catch (error) {
    if (isDenSessionSnapshotCurrent(settings)) throw error
  }
  const current = readDenSettings()
  if (current.activeOrgId !== organizationId || !current.authToken) throw new DOMException("Organization changed", "AbortError")
  return read(current)
}

function useOrgFeaturesQuery(options: OrgFeatureOptions) {
  const context = useAutomationsDenContext()
  useOrgFeatureInvalidation(ORG_FEATURES_QUERY_PREFIX)
  const allowed = options.active !== false && context.ready && Boolean(context.client && context.organizationId)
    && (!options.desktopOnly || isDesktopRuntime())
  const query = useQuery({
    queryKey: orgFeaturesQueryKey(context.organizationId, options.memberScope),
    queryFn: () => {
      if (!context.client || !context.organizationId) throw new Error("Organization is not ready")
      return readCurrentFeatures(context.client, context.organizationId)
    },
    enabled: allowed,
    structuralSharing: false,
    staleTime: ORG_FEATURE_STALE_MS,
    retry: false,
    refetchInterval: orgFeatureRefetchInterval,
    refetchIntervalInBackground: false,
  })
  return { query, allowed, context }
}

export function useOrgFeatureState(name: string, options: OrgFeatureOptions = {}) {
  const { query, allowed } = useOrgFeaturesQuery(options)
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

function subscribeOrganizationSettings(changed: () => void) {
  const refresh = () => changed()
  window.addEventListener(denSettingsChangedEvent, refresh)
  window.addEventListener(denSessionUpdatedEvent, refresh)
  window.addEventListener("storage", refresh)
  window.addEventListener("focus", refresh)
  return () => {
    window.removeEventListener(denSettingsChangedEvent, refresh)
    window.removeEventListener(denSessionUpdatedEvent, refresh)
    window.removeEventListener("storage", refresh)
    window.removeEventListener("focus", refresh)
  }
}

const invitationVisits = new WeakMap<QueryClient, { match: () => boolean; key: string; visit: object }>()

function invitationVisit(cache: QueryClient, context: DenOrganizationContext) {
  const key = hashKey([context.organization.id, context.currentMember.id, context.currentMember.userId, context.currentMember.role,
    context.currentMember.isOwner, context.currentMember.permissions, context.features, context.deploymentCapabilities.deployment, context.orgMode])
  const previous = invitationVisits.get(cache)
  if (previous?.key === key && previous.match()) return previous.visit
  const snapshot = readDenSettings()
  const visit = {}
  invitationVisits.set(cache, { match: () => isDenSessionSnapshotCurrent(snapshot), key, visit })
  return visit
}

const noVerification = () => null
const noSubscription = () => () => {}
const OrganizationVerificationDialog = lazy(() => import("./organization-verification-dialog"))

export function useOrganizationSession(options: { active?: boolean } = {}) {
  const auth = useDenAuth()
  const queryClient = useQueryClient()
  const settings = readDenSettings()
  useSyncExternalStore(subscribeOrganizationSettings,
    () => isDenSessionSnapshotCurrent(settings) && !readOrgSelectionPending().pending, () => false)
  const organizationId = settings.activeOrgId
  const principalId = auth.verifiedIdentity?.principalId
  const active = options.active !== false && auth.status === "signed_in" && Boolean(settings.authToken && organizationId
    && principalId && principalId === auth.user?.id && auth.verifiedIdentity?.organizationId === organizationId)
    && !readOrgSelectionPending().pending
  const { query, allowed, context: { client } } = useOrgFeaturesQuery({ active })
  const candidate = allowed && query.isSuccess && query.data.organizationSetting
    ? getOrganizationFeatureContext(query.data, settings) : null
  const context = candidate && candidate.currentMember.userId === principalId ? candidate : null
  const organizationSlug = context?.organization.slug
  const orgMode = context?.orgMode
  const accessKey = useMemo(() => context && organizationAccessKey(context), [context])
  const refresh = useCallback(async () => { if (allowed) await query.refetch({ cancelRefetch: false }) }, [allowed, query.refetch])
  const scope = useMemo(() => {
    if (!client || !accessKey || !organizationId || !principalId) return null
    const key = orgFeaturesQueryKey(organizationId)
    return createOrganizationScope({
      client, settings, organizationId, organizationSlug, accessKey,
      current: () => {
        const state = queryClient.getQueryState<Record<string, boolean>>(key)
        const source = state?.status === "success" && state.data?.organizationSetting
          ? getOrganizationFeatureContext(state.data, settings) : null
        return source !== null && source.orgMode === orgMode && organizationAccessKey(source) === accessKey
      },
      denied: status => {
        if (status === 401) void auth.refresh()
        void refresh()
      },
    })
  }, [accessKey, client, organizationId, organizationSlug, orgMode, principalId, queryClient, auth.refresh, refresh, settings.baseUrl, settings.apiBaseUrl, settings.authToken])
  const pending = useSyncExternalStore(scope?.subscribe ?? noSubscription, scope?.getVerification ?? noVerification, noVerification)
  const session = useMemo<OrganizationSession | null>(() => {
    if (!scope || !context || !auth.user || !client) {
      invitationVisits.delete(queryClient)
      return null
    }
    return {
      scopeKey: scope.scopeKey,
      invitationVisit: invitationVisit(queryClient, context),
      organizationId: context.organization.id,
      principalId: context.currentMember.userId,
      memberId: context.currentMember.id,
      user: auth.user,
      context,
      ...client.baseUrls,
      fetch: scope.fetch,
      isCurrent: scope.isCurrent,
      readOrganization: scope.readOrganization,
    }
  }, [scope, context, auth.user, client, queryClient])
  return {
    session,
    refresh,
    isLoading: auth.status === "checking" || (allowed && query.isPending),
    isError: auth.status === "unavailable" || (allowed && (query.isError || Boolean(query.data?.organizationSetting && !context))),
    verification: pending && session ? createElement(Suspense, { fallback: null },
      createElement(OrganizationVerificationDialog, { pending, key: session.scopeKey })) : null,
  }
}
