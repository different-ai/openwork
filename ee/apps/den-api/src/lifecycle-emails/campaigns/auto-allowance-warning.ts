import { LIFECYCLE_EMAIL_KINDS } from "../policy.js"
import type { LifecycleCampaign } from "./types.js"

// Placeholder: sends nothing until the campaign is implemented.
export const autoAllowanceWarningCampaign: LifecycleCampaign = {
  kind: LIFECYCLE_EMAIL_KINDS.autoAllowanceWarning,
  topic: "usage_alerts",
  feature: "usageAlertEmails",
  run: async () => 0,
}
