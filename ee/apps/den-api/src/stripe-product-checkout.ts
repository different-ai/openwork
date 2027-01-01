import Stripe from "stripe"
import { CheckoutPendingError, type BillingProduct, type ProductBilling } from "./product-billing.js"

export type ProductQuote = {
  product: BillingProduct
  organizationId: ProductBilling["current"]["organizationId"]
  orgMemberId: NonNullable<ProductBilling["current"]["memberId"]>
  customer: string
  quantity: number
  priceId: string
  successUrl: string
  cancelUrl: string
  metadata: Stripe.MetadataParam
}

function matchesBuyer(session: Stripe.Checkout.Session, quote: ProductQuote) {
  return session.mode === "subscription" && session.customer === quote.customer
    && session.client_reference_id === quote.organizationId && session.metadata?.org_id === quote.organizationId
    && session.metadata.created_by_org_member_id === quote.orgMemberId
    && session.metadata.openwork_product === quote.metadata.openwork_product
    && session.metadata.subscription_type === quote.product
}

async function matchesQuote(stripe: Stripe, session: Stripe.Checkout.Session, quote: ProductQuote) {
  if (session.status !== "open" || !session.url || !matchesBuyer(session, quote)
    || session.success_url !== quote.successUrl || session.cancel_url !== quote.cancelUrl) return false
  const items = await stripe.checkout.sessions.listLineItems(session.id, { limit: 2 })
  return !items.has_more && items.data.length === 1 && items.data[0]?.price?.id === quote.priceId
    && items.data[0].quantity === quote.quantity
}

export async function expireCheckout(stripe: Stripe, session: Stripe.Checkout.Session) {
  if (session.status === "expired") return
  if (session.status !== "open") throw new CheckoutPendingError()
  const expired = await stripe.checkout.sessions.expire(session.id).catch(() => null)
  if (expired?.id !== session.id || expired.status !== "expired") throw new CheckoutPendingError()
}

export async function prepareProductCheckout(
  stripe: Stripe,
  billing: ProductBilling,
  quote: ProductQuote,
  recheck: () => Promise<void>,
) {
  let previous: string | undefined
  let open: Stripe.Checkout.Session | undefined
  for await (const session of stripe.checkout.sessions.list({ customer: quote.customer, limit: 100 })) {
    if (session.metadata?.org_id !== quote.organizationId || session.metadata.subscription_type !== quote.product) continue
    previous ??= session.id
    if (session.status !== "open") continue
    if (open) throw new CheckoutPendingError()
    open = session
  }
  if (billing.current.sessionId && billing.current.sessionId !== previous && billing.current.expiresAt) {
    const tracked = await stripe.checkout.sessions.retrieve(billing.current.sessionId)
    if (tracked.status === "open" && tracked.id !== open?.id) throw new CheckoutPendingError()
  }
  await recheck()
  if (open) {
    if (!matchesBuyer(open, quote)) throw new CheckoutPendingError()
    if (!await matchesQuote(stripe, open, quote)) {
      await expireCheckout(stripe, open)
      await recheck()
      open = undefined
    }
  }
  const session = open ?? await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: quote.customer,
    allow_promotion_codes: true,
    line_items: [{ price: quote.priceId, quantity: quote.quantity }],
    success_url: quote.successUrl,
    cancel_url: quote.cancelUrl,
    client_reference_id: quote.organizationId,
    metadata: quote.metadata,
    subscription_data: { metadata: quote.metadata },
  }, { idempotencyKey: `openwork-product:${quote.product}:${quote.organizationId}:${previous ?? "initial"}` })
    .catch((error: unknown) => {
      if (error instanceof Stripe.errors.StripeIdempotencyError
        || (error instanceof Stripe.errors.StripeError && error.code === "idempotency_key_in_use")) throw new CheckoutPendingError()
      throw error
    })
  if (!open && !await matchesQuote(stripe, session, quote)) throw new CheckoutPendingError()
  await billing.save({
    sessionId: session.id,
    customerId: quote.customer,
    memberId: quote.orgMemberId,
    quantity: quote.quantity,
    expiresAt: new Date((session.expires_at ?? session.created + 86_400) * 1000),
    claimedAt: null,
  })
  return session
}
