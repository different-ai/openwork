import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"

import { createDenClient, readDenSettings } from "@/app/lib/den"
import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider"
import { useOrgFeatureState } from "@/react-app/domains/cloud/use-org-feature"
import { useAutomationsDenContext } from "@/react-app/domains/automations/use-automations"

const FEATURE_STALE_MS = 30_000

export function useCloudChatAccess(scope: string | null) {
  const context = useAutomationsDenContext()
  const identity = useDenAuth().verifiedIdentity
  const active = !!scope && context.ready && identity?.organizationId === context.organizationId
  const flag = useOrgFeatureState("cloudChats", { active, memberScope: scope ?? undefined })
  return { ...context, enabled: active && flag.resolved && flag.enabled, checking: active && flag.isLoading }
}

type DesktopFeatureKey = "onboardingImprovement" | "providerAudience" | "compactChatActivity" | "remoteSessionLiveSync" | "sideQuestions" | "parentSideChats" | "sideChatActions" | "singleSlotSidePane" | "conversationMentions" | "dictationPushToTalk" | "assistantProseClipboard" | "composerPasteLinks" | "unifiedFileActions" | "officeVisualReview" | "computers" | "desktopEarlyComposer"

export function useDesktopFeature(key: DesktopFeatureKey | "reuseThreadViewport"): boolean {
  return useDesktopFeatureState(key).enabled
}

export function useDesktopFeatureState(key: DesktopFeatureKey | "resumeDesktopSession" | "reuseThreadViewport") {
  const denAuth = useDenAuth()
  const context = useAutomationsDenContext()
  const baseUrl = readDenSettings().baseUrl
  const deploymentClient = useMemo(() => createDenClient({ baseUrl }), [baseUrl])
  const organization = useOrgFeatureState(key)
  const deployment = useQuery({
    queryKey: ["den", "deployment-features", baseUrl],
    queryFn: () => deploymentClient.getDeploymentFeatures(),
    enabled: !context.ready && denAuth.status === "signed_out",
    staleTime: FEATURE_STALE_MS,
    refetchInterval: FEATURE_STALE_MS,
    refetchIntervalInBackground: true,
    retry: false,
    select: (features) => features[key] === true,
  })
  return context.ready
    ? { enabled: organization.enabled, checking: organization.isLoading }
    : {
        enabled: denAuth.status === "signed_out" && !deployment.isError && deployment.data === true,
        checking: denAuth.status === "checking" || (denAuth.status === "signed_out" && deployment.isLoading),
      }
}
