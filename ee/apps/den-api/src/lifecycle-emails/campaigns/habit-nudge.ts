import { LIFECYCLE_EMAIL_KINDS } from "../policy.js"
import type { LifecycleCampaign } from "./types.js"

// Placeholder: sends nothing until the campaign is implemented.
export const habitNudgeCampaign: LifecycleCampaign = {
  kind: LIFECYCLE_EMAIL_KINDS.habitNudge,
  topic: "onboarding",
  feature: "usageAlertEmails",
  run: async () => 0,
}
