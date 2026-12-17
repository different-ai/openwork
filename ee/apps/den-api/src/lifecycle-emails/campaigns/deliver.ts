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
  subjectKey: string
  topic: LifecycleEmailTopic
  recipient: string
  gate?: { organizationId: string; feature: FeatureKey }
  now: Date
  userCreatedAt?: Date
  allowDuringOnboarding?: boolean
  bypassFrequencyCap?: boolean
  send: (input: { unsubscribeLink: string; headers: Record<string, string> }) => Promise<void>
}

export async function deliverLifecycleEmail(delivery: LifecycleDelivery): Promise<LifecycleDeliveryOutcome> {
  const recipient = normalizeEmailAddress(delivery.recipient)
  if (!recipient) return "skipped_unsubscribed"
  if (delivery.gate && !(await organizationFeatureEnabled(delivery.gate.organizationId, delivery.gate.feature))) return "skipped_feature_off"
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
