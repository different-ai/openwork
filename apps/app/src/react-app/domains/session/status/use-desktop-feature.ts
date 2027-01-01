import { useMemo } from "react"
import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider"
import { useOrgFeatureState } from "@/react-app/domains/cloud/use-org-feature"
import { useAutomationsDenContext } from "@/react-app/domains/automations/use-automations"
import { useDeploymentFeatures } from "@/react-app/domains/session/status/use-deployment-feature"

export function useCloudChatAccess(scope: string | null) {
  const context = useAutomationsDenContext()
  const identity = useDenAuth().verifiedIdentity
  const active = !!scope && context.ready && identity?.organizationId === context.organizationId
  const flag = useOrgFeatureState("cloudChats", { active, memberScope: scope ?? undefined })
  const enabled = active && flag.resolved && flag.enabled
  const checking = active && flag.isLoading
  const { client, organizationId, ready, queryRoot } = context
  return useMemo(() => ({ client, organizationId, ready, queryRoot, enabled, checking }), [client, organizationId, ready, queryRoot, enabled, checking])
}

type DesktopFeatureKey = "chatModelDefaults" | "modelCredentialHealth" | "browserAddressSearch" | "chatAndProjects" | "onboardingImprovement" | "localConnectorSharing" | "compactChatActivity" | "inlineQuestionFlow" | "remoteSessionLiveSync" | "parentSideChats" | "conversationMentions" | "dictationPushToTalk" | "assistantProseClipboard" | "composerPasteLinks" | "browserPhonePasskeys" | "officeVisualReview" | "preloadRecentChats" | "computers" | "taskOutcomeFeedback" | "firstLaunchIntro"

export function useDesktopFeature(key: DesktopFeatureKey): boolean {
  return useResolvedDesktopFeature(key) === true
}

export function useResolvedDesktopFeature(key: DesktopFeatureKey): boolean | undefined {
  const denAuth = useDenAuth()
  const context = useAutomationsDenContext()
  const organization = useOrgFeatureState(key)
  const deployment = useDeploymentFeatures((features) => features[key] === true, !context.ready && denAuth.status === "signed_out")
  if (context.ready) return organization.data ?? (organization.isError ? false : undefined)
  if (denAuth.status !== "signed_out") return undefined
  return deployment.isError ? false : deployment.data
}
