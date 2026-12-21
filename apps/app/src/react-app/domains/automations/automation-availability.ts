import type { AutomationExecutionTarget } from "@openwork/types/automations"

import { isDesktopRuntime } from "@/app/lib/runtime-env"
import { useCurrentOrgFeatures } from "@/react-app/infra/org-feature-query"
import { useAutomationsDenContext } from "./use-automations"
import { useDesktopConfig } from "@/react-app/domains/cloud/desktop-config-provider"

export function useAutomationDeploymentEnabled() {
  const { config, loading } = useDesktopConfig()
  return !loading && config.automationsEnabled === true
}

export function useDesktopAutomationsEnabled() {
  const { config, loading } = useDesktopConfig()
  return !loading && config.automationsEnabled === true && config.desktopAutomationsEnabled !== false
}

export function automationCreationPlacement(): AutomationExecutionTarget {
  return isDesktopRuntime() ? "desktop" : "cloud"
}

export function useAutomationSimpleReview(active: boolean) {
  const context = useAutomationsDenContext()
  const enabled = active && context.ready
  const query = useCurrentOrgFeatures(context, { enabled, staleTime: 30_000, select: features => features.automationSimpleReview === true })
  return enabled && query.isSuccess && query.data === true
}
