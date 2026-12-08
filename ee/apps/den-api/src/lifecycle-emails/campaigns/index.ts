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

/** The most emails one campaign sends in one sweep. */
export const CAMPAIGN_BATCH_SIZE = 25

/**
 * Every automated campaign, in the order a sweep runs them. Order matters:
 * with the two-day frequency cap, an earlier campaign wins when a person is
 * due for two emails at once. Warnings come first, then onboarding in the order
 * of its steps, then nudges and announcements.
 */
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

/** Runs every campaign once. One campaign failing never stops the others. */
export async function runLifecycleCampaigns(now = new Date()): Promise<Record<string, number>> {
  const sent: Record<string, number> = {}
  for (const campaign of LIFECYCLE_CAMPAIGNS) {
    try {
      sent[campaign.kind] = await campaign.run({ now, budget: CAMPAIGN_BATCH_SIZE })
    } catch (error) {
      sent[campaign.kind] = 0
      logger.error("lifecycle campaign failed", { kind: campaign.kind, error })
      captureException(error, { component: "lifecycle_emails", kind: campaign.kind })
    }
  }
  return sent
}
