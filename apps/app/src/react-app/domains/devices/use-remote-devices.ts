import { useEffect } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { ComputerAccessSetting, ListedComputer } from "@openwork/types/den/computers"
import type { RemoteDeviceRegisterRequest } from "@openwork/types/den/remote-devices"

import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events"
import type { AutomationsDenContext } from "@/react-app/domains/automations/use-automations"
import { useComputerConnectionStore } from "./computer-connection-store"
import { t } from "@/i18n"

const DEVICES_STALE_MS = 30_000
const DEVICES_REFRESH_MS = 60_000

export const remoteDevicesQueryKey = (organizationId: string | null) => ["den", "remote-devices", organizationId] as const

const clientScopes = new WeakMap<object, number>()
let nextClientScope = 0
export function remoteDevicesContextQueryKey(context: AutomationsDenContext) {
  const client = context.client
  if (client && !clientScopes.has(client)) clientScopes.set(client, ++nextClientScope)
  return [...remoteDevicesQueryKey(context.organizationId), client ? clientScopes.get(client)! : null] as const
}

function ready(context: AutomationsDenContext) {
  if (!context.client || !context.organizationId) throw new Error(t("devices.sign_in_to_your_organization_first"))
  return { client: context.client, organizationId: context.organizationId }
}

export function useRemoteDevicesQuery(context: AutomationsDenContext) {
  const queryClient = useQueryClient()
  const active = context.ready
  const organizationId = context.organizationId
  useEffect(() => {
    if (!active) return
    const queryKey = remoteDevicesContextQueryKey(context)
    const refresh = () => { void queryClient.invalidateQueries({ queryKey }) }
    const focus = () => { if (document.visibilityState === "visible") void queryClient.refetchQueries({ queryKey, exact: true, stale: true }) }
    window.addEventListener(denSessionUpdatedEvent, refresh)
    window.addEventListener(denSettingsChangedEvent, refresh)
    window.addEventListener("focus", focus)
    const unsubscribeConnection = useComputerConnectionStore.subscribe(refresh)
    return () => {
      unsubscribeConnection()
      window.removeEventListener(denSessionUpdatedEvent, refresh)
      window.removeEventListener(denSettingsChangedEvent, refresh)
      window.removeEventListener("focus", focus)
    }
  }, [active, organizationId, context.client, queryClient])
  return useQuery({
    queryKey: remoteDevicesContextQueryKey(context),
    queryFn: () => { const { client, organizationId } = ready(context); return client.listRemoteDevices(organizationId) },
    enabled: active,
    staleTime: DEVICES_STALE_MS,
    refetchInterval: DEVICES_REFRESH_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  })
}

const computersQueryKey = (context: AutomationsDenContext) => ["den", "computers", ...remoteDevicesContextQueryKey(context).slice(2)]

export function useComputersQuery(context: AutomationsDenContext, enabled: boolean) {
  return useQuery({
    queryKey: computersQueryKey(context),
    queryFn: () => { const { client, organizationId } = ready(context); return client.listComputers(organizationId) },
    enabled: enabled && context.ready,
    retry: false,
  })
}

export function useSetComputerAccess(context: AutomationsDenContext) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ computerId, setting }: { computerId: string; setting: ComputerAccessSetting }) => {
      const { client, organizationId } = ready(context)
      return client.setComputerAccess(organizationId, computerId, setting)
    },
    onSuccess: (computer) => {
      queryClient.setQueryData<ListedComputer[]>(computersQueryKey(context), current => current?.map(row => row.id === computer.id ? computer : row))
    },
  })
}

export function useRemoteDeviceDetailQuery(context: AutomationsDenContext, deviceId: string, open: boolean) {
  return useQuery({
    queryKey: [...remoteDevicesContextQueryKey(context), "detail", deviceId],
    queryFn: () => { const { client, organizationId } = ready(context); return client.getRemoteDevice(organizationId, deviceId) },
    enabled: open && context.ready,
    staleTime: DEVICES_STALE_MS,
    retry: false,
  })
}

export function useRemoteDeviceMutations(context: AutomationsDenContext) {
  const queryClient = useQueryClient()
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: remoteDevicesQueryKey(context.organizationId) })
  return {
    register: useMutation({
      mutationFn: (input: RemoteDeviceRegisterRequest) => { const { client, organizationId } = ready(context); return client.registerRemoteDevice(organizationId, input) },
      onSuccess,
    }),
    rename: useMutation({
      mutationFn: (input: { deviceId: string; label: string }) => { const { client, organizationId } = ready(context); return client.renameRemoteDevice(organizationId, input.deviceId, input.label) },
      onSuccess,
    }),
    disconnect: useMutation({
      mutationFn: (deviceId: string) => { const { client, organizationId } = ready(context); return client.disconnectRemoteDevice(organizationId, deviceId) },
      onSuccess,
    }),
    remove: useMutation({
      mutationFn: (deviceId: string) => { const { client, organizationId } = ready(context); return client.removeRemoteDevice(organizationId, deviceId) },
      onSuccess,
    }),
  }
}
