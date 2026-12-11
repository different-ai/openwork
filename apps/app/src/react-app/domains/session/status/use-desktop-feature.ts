import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider"
import { useOrgFeatureState } from "@/react-app/domains/cloud/use-org-feature"
import { useAutomationsDenContext } from "@/react-app/domains/automations/use-automations"
import { useDeploymentFeatures } from "@/react-app/domains/session/status/use-deployment-feature"

type DesktopFeatureKey = "remoteSessionLiveSync" | "sideQuestions" | "parentSideChats" | "sideChatActions" | "singleSlotSidePane" | "conversationMentions" | "dictationPushToTalk" | "assistantProseClipboard" | "composerPasteLinks" | "unifiedFileActions" | "computers"

export function useDesktopFeature(key: DesktopFeatureKey): boolean {
  const denAuth = useDenAuth()
  const context = useAutomationsDenContext()
  const organization = useOrgFeatureState(key)
  const deployment = useDeploymentFeatures((features) => features[key] === true, !context.ready && denAuth.status === "signed_out")
  return context.ready ? organization.enabled : denAuth.status === "signed_out" && !deployment.isError && deployment.data === true
}
