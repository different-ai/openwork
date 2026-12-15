import type Stripe from "stripe"
import { z } from "zod"
import { confirmSingleCustomer, contractDigest } from "./enterprise-contract.js"
import { requireContractPortal } from "./contract-portal.js"
import { normalizePlanEndDate, utcDate, MAX_PLAN_USERS } from "./organization-plan.js"

export const contractInput = z.object({
  customerId: z.string().regex(/^cus_[a-zA-Z0-9]+$/).max(100),
  priceId: z.string().regex(/^price_[a-zA-Z0-9]+$/).max(100),
  portalId: z.string().regex(/^bpc_[a-zA-Z0-9]+$/).max(100),
  minimum: z.number().int().min(1).max(MAX_PLAN_USERS),
  end: z.string().refine((value) => Boolean(normalizePlanEndDate(value)) && value > utcDate(new Date())),
  interval: z.enum(["month", "year"]), collection: z.enum(["card", "invoice"]),
  confirm: z.string().length(64).optional(),
}).strict()

type Terms = z.infer<typeof contractInput>

export async function prepareContract(stripe: Stripe, input: {
  organizationId: string; joined: number; terms: Terms; excludedPrices: (string | undefined)[]
}) {
  const { terms, organizationId } = input
  if (input.excludedPrices.includes(terms.priceId)) return null
  const price = await stripe.prices.retrieve(terms.priceId)
  if (!price.active || price.metadata.openwork_product !== "enterprise_contract" || price.currency !== "usd" || !price.unit_amount
    || price.billing_scheme !== "per_unit" || price.transform_quantity || price.recurring?.usage_type !== "licensed"
    || price.recurring.interval !== terms.interval || price.recurring.interval_count !== 1) return null
  const customer = await stripe.customers.retrieve(terms.customerId)
  if (customer.deleted || customer.metadata.org_id !== organizationId || !customer.email || customer.balance !== 0) return null
  if (!await confirmSingleCustomer(stripe, terms.customerId, organizationId)) return null
  await requireContractPortal(stripe, terms.portalId)
  const pending = await stripe.invoiceItems.list({ customer: terms.customerId, pending: true, limit: 1 })
  if (pending.data.length) return null
  const quantity = Math.max(input.joined, terms.minimum)
  const quote = { ...terms, confirm: undefined, quantity, unitAmount: price.unit_amount, email: customer.email, organizationId }
  const confirmation = contractDigest(quote)
  return { quote, confirmation }
}

export async function issueContract(stripe: Stripe, preview: NonNullable<Awaited<ReturnType<typeof prepareContract>>>, webUrl: string) {
  const { quote, confirmation } = preview
  const metadata = { org_id: quote.organizationId, subscription_type: "enterprise", minimum_users: String(quote.minimum),
    commitment_end: quote.end, contract_portal_id: quote.portalId, openwork_product: "enterprise_contract" }
  const item = { price: quote.priceId, quantity: quote.quantity }
  const options = { idempotencyKey: `enterprise-contract:${confirmation}` }
  if (quote.collection === "invoice") {
    const subscription = await stripe.subscriptions.create({ customer: quote.customerId, collection_method: "send_invoice",
      days_until_due: 30, items: [item], metadata }, options)
    return { subscriptionId: subscription.id }
  }
  const session = await stripe.checkout.sessions.create({ customer: quote.customerId, mode: "subscription", payment_method_types: ["card"],
    line_items: [item], client_reference_id: quote.organizationId, metadata, subscription_data: { metadata },
    success_url: `${webUrl}/dashboard/billing`, cancel_url: `${webUrl}/dashboard/billing` }, options)
  if (!session.url) throw new Error("contract_checkout_missing")
  return { url: session.url }
}
