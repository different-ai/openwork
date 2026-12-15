import { createHash } from "node:crypto"
import type Stripe from "stripe"
import { z } from "zod"
import { enterpriseMinimum } from "./enterprise-seats.js"
import { normalizePlanEndDate, utcDate } from "./organization-plan.js"
import { requireContractPortal } from "./contract-portal.js"

export const adoptionInput = z.object({
  subscriptionId: z.string().regex(/^sub_[a-zA-Z0-9_]+$/).max(255),
  confirm: z.string().length(64).optional(),
}).strict()

export function contractDigest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

export function contractPlan(value: unknown) {
  const plan = z.object({ tier: z.enum(["enterprise", "free"]), source: z.literal("stripe"), contractRef: z.string().length(64), paymentSuspended: z.boolean().optional() }).safeParse(value)
  return plan.success && (plan.data.tier === "enterprise" || plan.data.paymentSuspended === true)
}

export async function confirmSingleCustomer(stripe: Stripe, customerId: string, organizationId: string, allowedId?: string) {
  const customer = await stripe.customers.retrieve(customerId)
  if (customer.deleted || customer.metadata.org_id !== organizationId) return false
  for await (const row of stripe.subscriptions.list({ customer: customerId, status: "all", limit: 100 })) {
    if (row.id === allowedId || ["canceled", "incomplete_expired"].includes(row.status)) continue
    if (!["web", "openwork_web", "inference"].includes(row.metadata.subscription_type ?? "")) return false
  }
  const open = await stripe.checkout.sessions.list({ customer: customerId, status: "open", limit: 1 })
  return !open.has_more && open.data.length === 0
}

export async function adoptionQuote(stripe: Stripe, input: {
  organizationId: string; subscriptionId: string; customerId: string; itemId: string; priceId: string; selfServePrices: (string | undefined)[]
}) {
  const subscription = await stripe.subscriptions.retrieve(input.subscriptionId, { expand: ["latest_invoice"] })
  const { metadata, latest_invoice: invoice } = subscription
  const minimum = enterpriseMinimum(metadata.minimum_users)
  const end = normalizePlanEndDate(metadata.commitment_end)
  const item = subscription.items.data[0]
  const price = item?.price
  if (!minimum || subscription.customer !== input.customerId || metadata.org_id !== input.organizationId
    || !["enterprise", "openwork_enterprise"].includes(metadata.subscription_type ?? "")
    || subscription.status !== "active" || subscription.cancel_at_period_end || subscription.cancel_at || subscription.pause_collection
    || subscription.schedule || subscription.pending_update || !invoice || typeof invoice === "string" || invoice.status !== "paid"
    || !item || item.id !== input.itemId || subscription.items.has_more || subscription.items.data.length !== 1
    || !item.quantity || item.quantity < minimum || !price?.unit_amount || price.id !== input.priceId || input.selfServePrices.includes(price.id)
    || price.billing_scheme !== "per_unit" || price.transform_quantity || price.recurring?.usage_type !== "licensed"
    || !["month", "year"].includes(price.recurring.interval) || price.recurring.interval_count !== 1
    || !end || end < utcDate(new Date())) return null
  await requireContractPortal(stripe, metadata.contract_portal_id)
  if (!await confirmSingleCustomer(stripe, input.customerId, input.organizationId, input.subscriptionId)) return null
  return { minimum, quantity: item.quantity, priceId: price.id, unitAmount: price.unit_amount, currency: price.currency,
    interval: price.recurring.interval, end, collection: subscription.collection_method, invoice: invoice.id }
}
