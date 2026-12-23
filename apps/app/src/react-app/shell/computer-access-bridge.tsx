import { useMemo, type ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"

import { useAutomationsDenContext } from "@/react-app/domains/automations/use-automations"
import { useSetComputerAccess } from "@/react-app/domains/devices/use-remote-devices"
import { useDesktopFeature } from "@/react-app/domains/session/status/use-desktop-feature"
import { ComputerAccessProvider, type AllowComputerAccess } from "@/react-app/kernel/computer-access"

export function ComputerAccessBridge({ children }: { children: ReactNode }) {
  const context = useAutomationsDenContext()
  const { client, organizationId, ready } = context
  const enabled = useDesktopFeature("computers")
  const { mutateAsync } = useSetComputerAccess(context)
  const queryClient = useQueryClient()
  const allow = useMemo<AllowComputerAccess | null>(() => {
    if (!enabled || !ready || !client || !organizationId) return null
    return async (computerId, folder) => {
      try {
        await mutateAsync({ computerId, setting: { choice: "allow", scope: "whole_vm", folders: [folder] } })
      } catch (error) {
        throw error instanceof Error ? error : new Error(String(error))
      }
      void queryClient.invalidateQueries({ queryKey: ["den", "computers", organizationId] })
    }
  }, [client, enabled, mutateAsync, organizationId, queryClient, ready])
  return <ComputerAccessProvider allow={allow}>{children}</ComputerAccessProvider>
}
