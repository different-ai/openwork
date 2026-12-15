import type Stripe from "stripe"
import { z } from "zod"
import { contractDigest, contractPlan } from "./enterprise-contract.js"

const graceState = z.object({ reason: z.string(), starts: z.number().int().positive(), until: z.number().int().positive() })

export function paymentState(subscription: Stripe.Subscription, customer: string, organizationId: string) {
  const { metadata, latest_invoice: invoice } = subscription
  if (subscription.customer !== customer || metadata.org_id !== organizationId || subscription.collection_method !== "charge_automatically"
    || !["enterprise", "openwork_enterprise"].includes(metadata.subscription_type ?? "") || subscription.pause_collection
    || subscription.schedule || subscription.pending_update) return null
  if (subscription.status === "active" && invoice && typeof invoice !== "string" && invoice.customer === customer && invoice.status === "paid") {
    return { days: 0, reason: "paid" }
  }
  if (!/^(?:[1-9]|[1-8][0-9]|90)$/.test(metadata.access_grace_days ?? "")) return null
  const days = Number(metadata.access_grace_days)
  if (subscription.status === "canceled" && subscription.ended_at) return { days, reason: "canceled" }
  if (!invoice || typeof invoice === "string" || invoice.customer !== customer) return null
  if (["past_due", "unpaid"].includes(subscription.status) && invoice.status === "open" && invoice.attempted && invoice.amount_remaining > 0) {
    return { days, reason: contractDigest(invoice.id) }
  }
  return null
}

export function nextContractPlan(plan: Record<string, unknown>, subscriptionId: string, state: ReturnType<typeof paymentState>, enabled: boolean, now: number) {
  if (!contractPlan(plan) || plan.contractRef !== contractDigest(subscriptionId)) return null
  if (!enabled || state?.reason === "paid") {
    if (!plan.paymentGrace && !plan.paymentSuspended) return null
    const { paymentGrace, paymentSuspended, ...rest } = plan
    return { ...rest, tier: "enterprise" }
  }
  if (!state) return null
  const prior = graceState.safeParse(plan.paymentGrace)
  if (plan.paymentSuspended) return null
  if (!prior.success || prior.data.reason !== state.reason) {
    return { ...plan, paymentGrace: { reason: state.reason, starts: now, until: now + state.days * 86400000 } }
  }
  if (now < Math.max(prior.data.until, prior.data.starts + state.days * 86400000)) return null
  return { ...plan, tier: "free", paymentSuspended: true }
}
