import { env } from "../../env.js"
import { appLogger } from "../../observability/logger.js"
import { captureException } from "../../observability/runtime.js"
import { onboardingFirstTaskCampaign } from "./onboarding-first-task.js"
import { onboardingConnectCampaign } from "./onboarding-connect.js"
import { onboardingUpgradeCampaign } from "./onboarding-upgrade.js"
import { autoAllowanceWarningCampaign } from "./auto-allowance-warning.js"
import { gatewayLimitWarningCampaign } from "./gateway-limit-warning.js"
import { usageSpikeCampaign } from "./usage-spike.js"
import { habitNudgeCampaign } from "./habit-nudge.js"
import { featureRecapCampaign } from "./feature-recap.js"
import type { LifecycleCampaign } from "./types.js"

export type { LifecycleCampaign, LifecycleCampaignContext, LifecycleDeliveryOutcome } from "./types.js"
export { deliverLifecycleEmail, type LifecycleDelivery } from "./deliver.js"

const logger = appLogger.child({ component: "lifecycle_emails" })

export const CAMPAIGN_BATCH_SIZE = 25

export const LIFECYCLE_CAMPAIGNS: readonly LifecycleCampaign[] = [
  autoAllowanceWarningCampaign,
  gatewayLimitWarningCampaign,
  usageSpikeCampaign,
  onboardingFirstTaskCampaign,
  onboardingConnectCampaign,
  onboardingUpgradeCampaign,
  habitNudgeCampaign,
  featureRecapCampaign,
]

export async function runLifecycleCampaigns(
  now = new Date(),
  hooks: { afterOnboardingConnect?: () => Promise<void> } = {},
): Promise<Record<string, number>> {
  const cloud = env.features.deployment === "cloud"
  const sent: Record<string, number> = {}
  for (const campaign of LIFECYCLE_CAMPAIGNS) {
    if (cloud) {
      try {
        sent[campaign.kind] = await campaign.run({ now, budget: CAMPAIGN_BATCH_SIZE })
      } catch (error) {
        sent[campaign.kind] = 0
        logger.error("lifecycle campaign failed", { kind: campaign.kind, error })
        captureException(error, { component: "lifecycle_emails", kind: campaign.kind })
      }
    }
    if (campaign === onboardingConnectCampaign) await hooks.afterOnboardingConnect?.()
  }
  return sent
}
