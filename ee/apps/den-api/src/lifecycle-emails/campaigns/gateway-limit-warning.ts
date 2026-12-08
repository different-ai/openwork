import { LIFECYCLE_EMAIL_KINDS } from "../policy.js"
import type { LifecycleCampaign } from "./types.js"

// Placeholder: sends nothing until the campaign is implemented.
export const gatewayLimitWarningCampaign: LifecycleCampaign = {
  kind: LIFECYCLE_EMAIL_KINDS.gatewayLimitWarning,
  topic: "usage_alerts",
  feature: "usageAlertEmails",
  run: async () => 0,
}
