import type { FeatureKey } from "@openwork/features"
import { organizationFeatureEnabled } from "../../features.js"
import { appLogger } from "../../observability/logger.js"
import {
  isLifecycleUnsubscribed,
  lifecycleEmailRecorded,
  lifecycleUnsubscribeUrl,
  recentlyEmailed,
  releaseLifecycleEmail,
  reserveLifecycleEmail,
  settleLifecycleEmail,
} from "../ledger.js"
import { isOnboarding, normalizeEmailAddress, type LifecycleEmailTopic } from "../policy.js"
import type { LifecycleDeliveryOutcome } from "./types.js"

const logger = appLogger.child({ component: "lifecycle_emails" })

export type LifecycleDelivery = {
  kind: string
  /**
   * Unique per send of this kind. Use the user or organization id for a
   * once-ever email; add the period (such as the week or the limit window) for
   * one that may repeat.
   */
  subjectKey: string
  topic: LifecycleEmailTopic
  recipient: string
  organizationId: string
  /** Left out, the email is not behind a feature: only for emails that were already live before features gated them. */
  feature?: FeatureKey
  now: Date
  /**
   * When the recipient signed up. Given, a behavioral email waits until the
   * person is past onboarding, unless `allowDuringOnboarding` is set.
   */
  userCreatedAt?: Date
  /** For warnings a new person must still get, such as a limit about to be hit. */
  allowDuringOnboarding?: boolean
  /** For warnings that cannot wait two days. They still count toward the cap for later emails. */
  bypassFrequencyCap?: boolean
  /** Sends the email. Gets the opt-out link for the footer and the headers to pass to sendEmail. */
  send: (input: { unsubscribeLink: string; headers: Record<string, string> }) => Promise<void>
}

/**
 * Sends one lifecycle email if every shared rule allows it, and records it.
 * Checks, in order: the feature is on for the organization, the person has not
 * opted out (of everything or of this topic), this exact email was not sent
 * before, the person is not still onboarding (behavioral emails only), and the
 * person got no other lifecycle email in the last two days.
 *
 * A skip for onboarding or the frequency cap records nothing, so the email is
 * considered again on the next sweep.
 */
export async function deliverLifecycleEmail(delivery: LifecycleDelivery): Promise<LifecycleDeliveryOutcome> {
  const recipient = normalizeEmailAddress(delivery.recipient)
  if (!recipient) return "skipped_unsubscribed"
  if (delivery.feature && !(await organizationFeatureEnabled(delivery.organizationId, delivery.feature))) return "skipped_feature_off"
  if (await isLifecycleUnsubscribed(recipient, delivery.topic)) return "skipped_unsubscribed"
  if (await lifecycleEmailRecorded(delivery.kind, delivery.subjectKey)) return "skipped_already_sent"
  if (
    delivery.userCreatedAt
    && !delivery.allowDuringOnboarding
    && delivery.topic !== "onboarding"
    && isOnboarding({ userCreatedAt: delivery.userCreatedAt, now: delivery.now })
  ) return "skipped_onboarding"
  if (!delivery.bypassFrequencyCap && await recentlyEmailed(recipient, delivery.now)) return "skipped_frequency_cap"
  if (!(await reserveLifecycleEmail(delivery.kind, delivery.subjectKey, recipient))) return "skipped_already_sent"

  let skip: "skipped_unsubscribed" | "skipped_frequency_cap" | undefined
  try {
    if (await isLifecycleUnsubscribed(recipient, delivery.topic)) skip = "skipped_unsubscribed"
    else if (!delivery.bypassFrequencyCap && await recentlyEmailed(recipient, delivery.now, undefined, delivery)) {
      skip = "skipped_frequency_cap"
    }
  } catch (error) {
    await releaseLifecycleEmail(delivery.kind, delivery.subjectKey)
    throw error
  }
  if (skip) {
    await releaseLifecycleEmail(delivery.kind, delivery.subjectKey)
    return skip
  }

  try {
    const unsubscribeLink = lifecycleUnsubscribeUrl(recipient, delivery.topic)
    await delivery.send({
      unsubscribeLink,
      headers: {
        "List-Unsubscribe": `<${unsubscribeLink}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    })
  } catch (error) {
    await settleLifecycleEmail(delivery.kind, delivery.subjectKey, { ok: false, error })
    logger.warn("lifecycle email failed", { kind: delivery.kind, subject_key: delivery.subjectKey, error })
    return "failed"
  }
  await settleLifecycleEmail(delivery.kind, delivery.subjectKey, { ok: true })
  return "sent"
}
