import type { FeatureKey } from "@openwork/features"
import type { LifecycleEmailTopic } from "../policy.js"

export type LifecycleCampaign = {
  kind: string
  topic: LifecycleEmailTopic
  feature: FeatureKey
  run: (context: LifecycleCampaignContext) => Promise<number>
}

export type LifecycleCampaignContext = {
  now: Date
  budget: number
}

export type LifecycleDeliveryOutcome =
  | "sent"
  | "failed"
  | "skipped_feature_off"
  | "skipped_unsubscribed"
  | "skipped_onboarding"
  | "skipped_frequency_cap"
  | "skipped_already_sent"
