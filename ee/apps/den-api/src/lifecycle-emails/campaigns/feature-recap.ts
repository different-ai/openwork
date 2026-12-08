import { LIFECYCLE_EMAIL_KINDS } from "../policy.js"
import type { LifecycleCampaign } from "./types.js"

// Placeholder: sends nothing until the campaign is implemented.
export const featureRecapCampaign: LifecycleCampaign = {
  kind: LIFECYCLE_EMAIL_KINDS.featureRecap,
  topic: "product_updates",
  feature: "featureRecapEmails",
  run: async () => 0,
}
