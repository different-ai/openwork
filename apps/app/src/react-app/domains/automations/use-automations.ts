import { useCallback, useMemo, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { AutomationRun } from "@openwork/types/automations"

import { createDenClient, DenApiError, readDenSettings, type DenClient } from "@/app/lib/den"
import type { OpenworkServerClient } from "@/app/lib/openwork-server"
import { toast } from "@/components/ui/sonner"
import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider"
import { useDesktopRestriction } from "@/react-app/domains/cloud/desktop-config-provider"
import { dispatchAutomationsStateChanged } from "./automation-events"
import { automationModelOptions, type AutomationProviderCatalog } from "./automation-model-options"
import { createLocalAutomationsClient, LOCAL_AUTOMATIONS_OWNER, localAutomationsQueryRoot, type AutomationsClient } from "./local-automations-client"

export const ACTIVE_RUN_STATUSES = new Set<AutomationRun["status"]>(["queued", "claimed", "running"])
export const AUTOMATIONS_FAST_POLL_MS = 10_000
export const AUTOMATIONS_SLOW_POLL_MS = 60_000

export function describeAutomationError(error: unknown) {
  if (error instanceof DenApiError) {
    if (error.status === 401 || error.status === 403) return "Sign in to the selected Den organization to access Automations."
    if (error.status === 404) return "This Automation is no longer available."
    return error.message
  }
  return error instanceof Error ? error.message : "Automations could not be loaded."
}

export type AutomationsDenContext = {
  client: DenClient | null
  organizationId: string | null
  ready: boolean
  queryRoot: readonly ["den", "automations", string | null]
}

export type AutomationsContext = {
  client: AutomationsClient | null
  organizationId: string | null
  ready: boolean
  queryRoot: readonly (string | null)[]
}

export function useLocalAutomationsContext(server: OpenworkServerClient | null): AutomationsContext | null {
  const denAuth = useDenAuth()
  const active = denAuth.status !== "checking" && !denAuth.isSignedIn
  return useMemo(() => active && server ? {
    client: createLocalAutomationsClient(server),
    organizationId: LOCAL_AUTOMATIONS_OWNER,
    ready: true,
    queryRoot: localAutomationsQueryRoot(server),
  } : null, [active, server])
}

export function useAutomationsDenContext(): AutomationsDenContext {
  const denAuth = useDenAuth()
  const settings = readDenSettings()
  const organizationId = settings.activeOrgId?.trim() || null
  const token = settings.authToken?.trim() || null
  const client = useMemo(
    () => token ? createDenClient({ baseUrl: settings.baseUrl, token }) : null,
    [settings.baseUrl, token],
  )
  const queryRoot = useMemo(() => ["den", "automations", organizationId] as const, [organizationId])
  return { client, organizationId, ready: denAuth.isSignedIn && Boolean(client && organizationId), queryRoot }
}

export function useAutomationListQuery(context: AutomationsContext) {
  return useQuery({
    queryKey: [...context.queryRoot, "list"],
    queryFn: () => context.client!.listAutomations(context.organizationId!, { limit: 100 }),
    enabled: context.ready,
    refetchInterval: AUTOMATIONS_SLOW_POLL_MS,
  })
}

export function useAutomationSharingEnabled(context: AutomationsDenContext) {
  return context.ready
}

export function useAutomationArchiveRestoreEnabled(context: AutomationsContext) {
  return context.ready
}

export function useSharedAutomationsQuery(context: AutomationsDenContext, enabled: boolean) {
  const auth = useDenAuth()
  return useQuery({
    queryKey: [...context.queryRoot, "shared", auth.verifiedIdentity?.principalId],
    queryFn: () => context.client!.listSharedAutomations(context.organizationId!),
    enabled: context.ready && enabled,
    refetchInterval: AUTOMATIONS_SLOW_POLL_MS,
  })
}

export function useAutomationSharingQuery(context: AutomationsDenContext, automationId: string, enabled: boolean) {
  const auth = useDenAuth()
  return useQuery({
    queryKey: [...context.queryRoot, "sharing", automationId, auth.verifiedIdentity?.principalId],
    queryFn: () => context.client!.getAutomationSharing(context.organizationId!, automationId),
    enabled: context.ready && enabled,
  })
}

export function useAutomationSharingContextQuery(context: AutomationsDenContext, enabled: boolean) {
  const auth = useDenAuth()
  return useQuery({
    queryKey: [...context.queryRoot, "sharing-context", auth.verifiedIdentity?.principalId],
    queryFn: () => context.client!.getAutomationSharingContext(context.organizationId!),
    enabled: context.ready && enabled && auth.verifiedIdentity?.organizationId === context.organizationId,
  })
}

export function useAutomationDetailQuery(context: AutomationsContext, automationId: string | null) {
  return useQuery({
    queryKey: [...context.queryRoot, "detail", automationId],
    queryFn: () => context.client!.getAutomation(context.organizationId!, automationId!),
    enabled: context.ready && Boolean(automationId),
  })
}

export function useAutomationRunsQuery(context: AutomationsContext, automationId: string | null) {
  return useQuery({
    queryKey: [...context.queryRoot, "runs", automationId],
    queryFn: () => context.client!.listAutomationRuns(context.organizationId!, automationId!, { limit: 100 }),
    enabled: context.ready && Boolean(automationId),
    refetchInterval: (queryState) => queryState.state.data?.items.some((run) => ACTIVE_RUN_STATUSES.has(run.status))
      ? AUTOMATIONS_FAST_POLL_MS
      : AUTOMATIONS_SLOW_POLL_MS,
  })
}

export function useAutomationActions(context: AutomationsContext) {
  const queryClient = useQueryClient()
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const refresh = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: context.queryRoot })
    dispatchAutomationsStateChanged()
  }, [context.queryRoot, queryClient])
  const act = useCallback(async (key: string, action: () => Promise<void>, success: string) => {
    setBusyAction(key)
    try {
      await action()
      await refresh()
      toast.success(success)
      return true
    } catch (error) {
      toast.error(describeAutomationError(error))
      return false
    } finally {
      setBusyAction(null)
    }
  }, [refresh])
  return { busyAction, setBusyAction, refresh, act }
}

export function useAutomationModelChoices(context: AutomationsDenContext, providerCatalog?: AutomationProviderCatalog) {
  const zenModelRestricted = useDesktopRestriction("allowZenModel")
  const providersQuery = useQuery({
    queryKey: [...context.queryRoot, "models"],
    queryFn: () => context.client!.listOrgLlmProviders(context.organizationId!),
    enabled: context.ready,
  })
  const desktop = useMemo(
    () => automationModelOptions(providersQuery.data ?? [], { includeFreeStarter: !zenModelRestricted, catalog: providerCatalog }),
    [providerCatalog, providersQuery.data, zenModelRestricted],
  )
  const desktopOtherWorkspace = useMemo(
    () => automationModelOptions(providersQuery.data ?? [], { includeFreeStarter: !zenModelRestricted, desktopWideCatalog: providerCatalog }),
    [providerCatalog, providersQuery.data, zenModelRestricted],
  )
  const cloud = useMemo(() => automationModelOptions(providersQuery.data ?? [], { includeFreeStarter: false }), [providersQuery.data])
  return { desktop, desktopOtherWorkspace, cloud, providersQuery }
}
