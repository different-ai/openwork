import { LIFECYCLE_EMAIL_KINDS } from "../policy.js"
import type { LifecycleCampaign } from "./types.js"

// Placeholder: sends nothing until the campaign is implemented.
export const onboardingFirstTaskCampaign: LifecycleCampaign = {
  kind: LIFECYCLE_EMAIL_KINDS.onboardingFirstTask,
  topic: "onboarding",
  feature: "onboardingEmails",
  run: async () => 0,
}
