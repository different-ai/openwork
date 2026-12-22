import { test } from "node:test"
import assert from "node:assert/strict"
import Stripe from "stripe"
import { adoptionQuote, contractDigest, contractPlan } from "../src/enterprise-contract.js"
import { resolveOrganizationPlanState } from "../src/organization-plan.js"

const input = { organizationId: "org_example", subscriptionId: "sub_example", customerId: "cus_example", itemId: "si_example", priceId: "price_agreement", selfServePrices: ["price_card"] }
function fixture() {
  const subscription = {
    id: input.subscriptionId, status: "active", customer: input.customerId, collection_method: "charge_automatically", latest_invoice: { status: "paid", id: "in_example" },
    metadata: { org_id: input.organizationId, subscription_type: "enterprise", minimum_users: "10", commitment_end: "2099-01-01", contract_portal_id: "bpc_example" },
    items: { data: [{ id: input.itemId, quantity: 12, price: { id: input.priceId, currency: "usd", unit_amount: 1900, recurring: { usage_type: "licensed", interval: "month", interval_count: 1 }, billing_scheme: "per_unit" } }] },
  }
  const plans = [subscription]
  const stripe = new Stripe("test", { httpClient: Stripe.createFetchHttpClient(async (url, init) => {
    assert.equal(init?.method, "GET")
    const path = new URL(String(url)).pathname
    if (path.includes("/configurations/")) return Response.json({ id: "bpc_example", active: true, features: { subscription_cancel: { enabled: false }, subscription_update: { enabled: false }, invoice_history: { enabled: true }, payment_method_update: { enabled: true } } })
    if (path.includes("/customers/")) return Response.json({ metadata: { org_id: input.organizationId } })
    if (path.includes("/subscriptions/")) return Response.json(subscription)
    return Response.json({ data: path.endsWith("/subscriptions") ? plans : [] })
  }) })
  return { subscription, stripe, plans }
}

test("adoption previews use only reads and reject another plan or an unpaid invoice", async () => {
  const { subscription, stripe, plans } = fixture()
  const preview = await adoptionQuote(stripe, input)
  assert.equal(preview?.quantity, 12)
  assert.equal(preview?.minimum, 10)
  assert.equal(await adoptionQuote(stripe, { ...input, selfServePrices: [input.priceId] }), null)
  assert.equal(await adoptionQuote(stripe, { ...input, organizationId: "org_other" }), null)
  plans.push({ ...subscription, id: "sub_other" })
  assert.equal(await adoptionQuote(stripe, input), null)
  plans.pop()
  subscription.latest_invoice.status = "open"
  assert.equal(await adoptionQuote(stripe, input), null)
})

test("adoption retains the Enterprise membership limit and cannot be confused with a card plan", () => {
  const plan = { tier: "enterprise", source: "stripe", seats: 50, contractRef: contractDigest(input.subscriptionId) } as const
  assert.equal(contractPlan(plan), true)
  assert.equal(contractPlan({ tier: "enterprise", source: "stripe" }), false)
  const state = resolveOrganizationPlanState({ plan, metadata: { plan }, users: 15, gateEnabled: true, paidBy: "none", today: "2030-01-01" })
  assert.equal(state.userLimit, 50)
  assert.equal(state.contracted, true)
})
