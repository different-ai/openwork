import type Stripe from "stripe"

export async function preparePlanCheckout(stripe: Stripe, input: {
  customer: string
  organizationId: string
  orgMemberId: string
  quantity: number
  priceId: string
  successUrl: string
  cancelUrl: string
  assertNoSubscription: () => Promise<void>
}) {
  let latestId: string | undefined
  let existing: Stripe.Checkout.Session | undefined
  for await (const session of stripe.checkout.sessions.list({ customer: input.customer, limit: 100 })) {
    if (session.metadata?.org_id !== input.organizationId
      || !["seat", "seats", "enterprise", "openwork_enterprise"].includes(session.metadata.subscription_type ?? "")) continue
    latestId ??= session.id
    if (session.status !== "open") continue
    if (existing) return null
    existing = session
  }
  await input.assertNoSubscription()
  if (existing) {
    if (existing.mode !== "subscription" || existing.client_reference_id !== input.organizationId
      || existing.metadata?.created_by_org_member_id !== input.orgMemberId || existing.metadata.openwork_product !== "openwork_plan") return null
    const items = await stripe.checkout.sessions.listLineItems(existing.id, { limit: 2 })
    const item = items.data[0]
    if (existing.url && existing.success_url === input.successUrl && existing.cancel_url === input.cancelUrl
      && !items.has_more && items.data.length === 1 && item?.price?.id === input.priceId && item.quantity === input.quantity) {
      return { url: existing.url }
    }
    const expired = await stripe.checkout.sessions.expire(existing.id).catch(() => null)
    if (expired?.status !== "expired") return null
  }
  return { idempotencyKey: `openwork-plan:${input.organizationId}:${latestId ?? "initial"}` }
}
