import assert from "node:assert/strict"
import { test } from "node:test"
import Stripe from "stripe"
import { contractInput, prepareContract, issueContract } from "../src/contract-checkout.js"

function fixture() {
  const terms = contractInput.parse({ customerId: "cus_example", priceId: "price_contract", portalId: "bpc_closed", end: "2099-01-01", minimum: 8, interval: "month", collection: "card" })
  const input = { terms, joined: 4, organizationId: "org_example", excludedPrices: ["price_team"] }
  const requests: URLSearchParams[] = []
  const price = { active: true, metadata: { openwork_product: "enterprise_contract" }, unit_amount: 1500, currency: "usd", billing_scheme: "per_unit", recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } }
  const stripe = new Stripe("test", { httpClient: Stripe.createFetchHttpClient(async (url, init) => {
    const path = new URL(String(url)).pathname
    if (init?.method === "POST") {
      assert.match(new Headers(init.headers).get("idempotency-key") ?? "", /^enterprise-contract:/)
      requests.push(new URLSearchParams(String(init.body)))
      return Response.json({ url: "https://example.invalid/payment", id: "sub_example" })
    }
    if (path.includes("/configurations/")) return Response.json({ id: terms.portalId, active: true, features: { subscription_cancel: { enabled: false }, subscription_update: { enabled: false }, invoice_history: { enabled: true }, payment_method_update: { enabled: true } } })
    if (path.includes("/prices/")) return Response.json(price)
    if (path.includes("/customers/")) return Response.json({ email: "billing@example.invalid", balance: 0, metadata: { org_id: input.organizationId } })
    return Response.json({ data: [] })
  }) })
  return { requests, stripe, input, price }
}

test("a card quote is read-only, uses the floor and issues only a hosted checkout", async () => {
  const { stripe, input, requests } = fixture()
  const preview = await prepareContract(stripe, input)
  assert.ok(preview)
  assert.equal(requests.length, 0)
  assert.equal(preview.quote.quantity, 8)
  await issueContract(stripe, preview, "https://example.invalid")
  assert.equal(requests[0].get("mode"), "subscription")
  assert.equal(requests[0].get("subscription_data[metadata][minimum_users]"), "8")
  assert.equal(requests[0].get("subscription_data[metadata][subscription_type]"), "enterprise")
})

test("annual invoice uses joined people and never automatically debits a saved card", async () => {
  const { stripe, input, requests, price } = fixture()
  input.terms.collection = "invoice"
  input.joined = 14
  input.terms.interval = "year"
  assert.equal(await prepareContract(stripe, input), null)
  price.recurring.interval = "year"
  const preview = await prepareContract(stripe, input)
  assert.ok(preview)
  await issueContract(stripe, preview, "https://example.invalid")
  assert.equal(requests[0].get("collection_method"), "send_invoice")
  assert.equal(requests[0].get("items[0][quantity]"), "14")
  assert.equal(requests[0].get("days_until_due"), "30")
})

test("reject standard card prices, unapproved prices and changed quotes", async () => {
  const { stripe, input, requests, price } = fixture()
  const preview = await prepareContract(stripe, input)
  input.joined = 20
  assert.notEqual((await prepareContract(stripe, input))?.confirmation, preview?.confirmation)
  assert.equal(await prepareContract(stripe, { ...input, excludedPrices: [input.terms.priceId] }), null)
  price.metadata.openwork_product = "openwork_plan"
  assert.equal(await prepareContract(stripe, input), null)
  assert.equal(requests.length, 0)
})
