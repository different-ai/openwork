import type { FeatureKey } from "@openwork/features"
import type { LifecycleEmailTopic } from "../policy.js"

/**
 * One automated email: who is due, and what they get. `run` finds the people
 * who are due right now and hands each one to `deliverLifecycleEmail`, which
 * applies the rules every campaign shares (opt-outs, the frequency cap,
 * onboarding suppression, at-most-once).
 */
export type LifecycleCampaign = {
  /** Ledger kind, from LIFECYCLE_EMAIL_KINDS. Also the key in logs. */
  kind: string
  /** The topic a person opts out of to stop this email. */
  topic: LifecycleEmailTopic
  /** The feature that turns this campaign on for an organization. */
  feature: FeatureKey
  /** Sends to the people who are due. Returns how many were sent, never more than `budget`. */
  run: (context: LifecycleCampaignContext) => Promise<number>
}

export type LifecycleCampaignContext = {
  now: Date
  /** The most emails this campaign may send in this sweep. */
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
