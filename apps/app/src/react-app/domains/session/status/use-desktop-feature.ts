import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider"
import { useOrgFeatureState } from "@/react-app/domains/cloud/use-org-feature"
import { useAutomationsDenContext } from "@/react-app/domains/automations/use-automations"
import { useDeploymentFeatures } from "@/react-app/domains/session/status/use-deployment-feature"

export function useCloudChatAccess(scope: string | null) {
  const context = useAutomationsDenContext()
  const identity = useDenAuth().verifiedIdentity
  const active = !!scope && context.ready && identity?.organizationId === context.organizationId
  const flag = useOrgFeatureState("cloudChats", { active, memberScope: scope ?? undefined })
  return { ...context, enabled: active && flag.resolved && flag.enabled, checking: active && flag.isLoading }
}

type DesktopFeatureKey = "browserAddressSearch" | "chatAndProjects" | "onboardingImprovement" | "providerAudience" | "compactChatActivity" | "inlineQuestionFlow" | "remoteSessionLiveSync" | "parentSideChats" | "conversationMentions" | "dictationPushToTalk" | "assistantProseClipboard" | "composerPasteLinks" | "unifiedFileActions" | "browserMemorySaver" | "idleBrowserThrottling" | "browserPhonePasskeys" | "officeVisualReview" | "computers"

export function useDesktopFeature(key: DesktopFeatureKey): boolean {
  const denAuth = useDenAuth()
  const context = useAutomationsDenContext()
  const organization = useOrgFeatureState(key)
  const deployment = useDeploymentFeatures((features) => features[key] === true, !context.ready && denAuth.status === "signed_out")
  return context.ready ? organization.enabled : denAuth.status === "signed_out" && !deployment.isError && deployment.data === true
}
