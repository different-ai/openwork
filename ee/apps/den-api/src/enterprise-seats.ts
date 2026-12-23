import { createHash } from "node:crypto"
import type Stripe from "stripe"

export function enterpriseMinimum(value: string | undefined) {
  if (!value || !/^[1-9]\d*$/.test(value)) return null
  const minimum = Number(value)
  return minimum <= 2147483647 ? minimum : null
}

type Contract = {
  organizationId: string
  customerId: string
  subscriptionId: string
  itemId: string
  priceId: string
  selfServePrices: readonly (string | undefined)[]
  revision: number
}

function approvedItem(subscription: Stripe.Subscription, contract: Contract) {
  const { metadata, latest_invoice: invoice } = subscription
  const item = subscription.items.data[0]
  const price = item?.price
  const minimum = enterpriseMinimum(metadata.minimum_users)
  if (subscription.id !== contract.subscriptionId || subscription.customer !== contract.customerId
    || metadata.org_id !== contract.organizationId || !["enterprise", "openwork_enterprise"].includes(metadata.subscription_type ?? "")
    || !minimum || metadata.seat_sync_price_id !== contract.priceId || contract.selfServePrices.includes(contract.priceId)
    || subscription.status !== "active" || subscription.collection_method !== "charge_automatically"
    || subscription.cancel_at_period_end || subscription.cancel_at || subscription.pending_update || subscription.pause_collection
    || subscription.schedule || subscription.billing_thresholds || !invoice || typeof invoice === "string" || invoice.status !== "paid"
    || subscription.items.has_more || subscription.items.data.length !== 1 || !item || item.id !== contract.itemId
    || !item.quantity || item.billing_thresholds || price?.id !== contract.priceId || price.billing_scheme !== "per_unit"
    || price.transform_quantity || !price.unit_amount || price.recurring?.usage_type !== "licensed"
    || price.recurring.interval !== "month" || price.recurring.interval_count !== 1) return null
  return { item, minimum }
}

export async function reconcileEnterpriseSeats(input: Contract & {
  stripe: Stripe
  countJoined: () => Promise<number>
  stillEligible: () => Promise<boolean>
}) {
  if (!await input.stillEligible()) return null
  const subscriptions = await input.stripe.subscriptions.list({
    customer: input.customerId, status: "all", limit: 100, expand: ["data.latest_invoice"],
  })
  if (subscriptions.has_more) return null
  const current = subscriptions.data.find((row) => row.id === input.subscriptionId)
  if (!current) return null
  const approved = approvedItem(current, input)
  if (!approved) return null
  const { item, minimum } = approved
  const joined = await input.countJoined()
  if (!Number.isSafeInteger(joined) || joined < 0) return null
  const quantity = Math.max(minimum, joined)
  if (quantity !== item.quantity) {
    const conflict = subscriptions.data.some((row) => row.id !== current.id
      && !["canceled", "incomplete_expired"].includes(row.status)
      && !["web", "openwork_web", "inference"].includes(row.metadata.subscription_type ?? ""))
    if (conflict) return null
    const sessions = await input.stripe.checkout.sessions.list({ customer: input.customerId, status: "open", limit: 1 })
    if (sessions.data.length || sessions.has_more || !await input.stillEligible() || joined !== await input.countJoined()) return null
    const transition = [current.id, item.id, item.current_period_end, item.quantity, quantity, input.revision]
    const key = createHash("sha256").update(JSON.stringify(transition)).digest("hex")
    const updated = await input.stripe.subscriptionItems.update(item.id, {
      quantity, proration_behavior: "none", payment_behavior: "error_if_incomplete",
    }, { idempotencyKey: `enterprise-seats:${key}` })
    if (updated.id !== item.id || updated.quantity !== quantity) throw new Error("enterprise_seat_quantity_mismatch")
  }
  return { minimum_quantity: minimum, quantity }
}
