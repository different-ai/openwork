import assert from "node:assert/strict"
import { test } from "node:test"
import Stripe from "stripe"
import { enterpriseMinimum, reconcileEnterpriseSeats } from "../src/enterprise-seats.js"

function fixture() {
  const writes: number[] = []
  const keys: string[] = []
  const requests: string[] = []
  const price = { id: "price_contract", billing_scheme: "per_unit", unit_amount: 1500, recurring: { usage_type: "licensed", interval: "month", interval_count: 1 } }
  const item = { id: "si_example", price, quantity: 10, current_period_end: 1800000000 }
  const subscription = {
    id: "sub_example", customer: "cus_example", status: "active", collection_method: "charge_automatically",
    latest_invoice: { status: "paid" }, items: { data: [item] },
    metadata: { org_id: "org_example", subscription_type: "enterprise", minimum_users: "10", seat_sync_price_id: price.id },
  }
  const subscriptions = { data: [subscription], has_more: false }
  const state = { enabled: true, openCheckout: false, badResponse: false }
  const stripe = new Stripe("test", {
    httpClient: Stripe.createFetchHttpClient(async (url, init) => {
      const path = new URL(String(url)).pathname
      requests.push(path)
      if (path === "/v1/subscriptions") {
        assert.equal(init?.method, "GET")
        return Response.json(subscriptions)
      }
      if (path === "/v1/checkout/sessions") {
        assert.equal(init?.method, "GET")
        return Response.json({ data: state.openCheckout ? [{ id: "cs_open" }] : [] })
      }
      assert.equal(path, "/v1/subscription_items/si_example")
      const body = new URLSearchParams(String(init?.body))
      assert.deepEqual([...body.keys()].sort(), ["payment_behavior", "proration_behavior", "quantity"])
      assert.equal(body.get("proration_behavior"), "none")
      assert.equal(body.get("payment_behavior"), "error_if_incomplete")
      const key = new Headers(init?.headers).get("idempotency-key")
      assert.ok(key?.startsWith("enterprise-seats:"))
      if (key) keys.push(key)
      item.quantity = Number(body.get("quantity"))
      writes.push(item.quantity)
      return Response.json(state.badResponse ? { ...item, quantity: 0 } : item)
    }),
  })
  const contract = {
    stripe, organizationId: "org_example", customerId: "cus_example", subscriptionId: "sub_example", itemId: item.id,
    priceId: price.id, selfServePrices: ["price_team", "price_enterprise"], revision: 1,
    stillEligible: async () => state.enabled,
  }
  const sync = (joined: number) => reconcileEnterpriseSeats({ ...contract, countJoined: async () => joined })
  return { sync, contract, subscription, subscriptions, state, writes, keys, requests, item }
}

test("link, replay, add and remove update only the existing item without proration", async () => {
  const { sync, writes, keys } = fixture()
  assert.deepEqual(await sync(12), { minimum_quantity: 10, quantity: 12 })
  await sync(12)
  await sync(13)
  await sync(3)
  await sync(0)
  assert.deepEqual(writes, [12, 13, 10])
  assert.equal(new Set(keys).size, 3)
})

test("no rollout or overlapping local plan means no Stripe calls", async () => {
  const { sync, state, requests } = fixture()
  state.enabled = false
  assert.equal(await sync(20), null)
  assert.deepEqual(requests, [])
})

test("missing and malformed minimums never authorize a change", () => {
  for (const value of [undefined, "", "0", "-5", "2.5", "3x", "1e5", "2147483648"]) assert.equal(enterpriseMinimum(value), null)
})

test("self-serve Enterprise uses seat metadata and never enters contract sync even if a minimum exists", async () => {
  const { subscription, item, contract, sync, writes } = fixture()
  Object.assign(subscription.metadata, { subscription_type: "seat", plan_tier: "enterprise", pricing_model: "per_person" })
  await sync(20)
  subscription.metadata.subscription_type = "enterprise"
  contract.priceId = item.price.id = subscription.metadata.seat_sync_price_id = "price_enterprise"
  await sync(20)
  assert.deepEqual(writes, [])
})

for (const [name, patch] of Object.entries({
  canceled: { status: "canceled" }, trial: { status: "trialing" }, delinquent: { status: "past_due" },
  unpaid: { latest_invoice: { status: "open" } }, missingInvoice: { latest_invoice: null }, wrongCustomer: { customer: "cus_other" },
  scheduled: { schedule: "sched_example" }, canceling: { cancel_at_period_end: true }, ending: { cancel_at: 1800000000 },
  pending: { pending_update: {} }, paused: { pause_collection: {} }, invoiced: { collection_method: "send_invoice" },
})) {
  test(`skip ${name} subscription`, async () => {
    const { subscription, sync, writes } = fixture()
    Object.assign(subscription, patch)
    assert.equal(await sync(20), null)
    assert.deepEqual(writes, [])
  })
}

test("skip mismatched, unapproved, multi-item, transformed or metered prices", async () => {
  const { sync, subscription, item, writes } = fixture()
  subscription.metadata.org_id = "org_other"
  await sync(20)
  subscription.metadata.org_id = "org_example"
  subscription.metadata.seat_sync_price_id = ""
  await sync(20)
  subscription.metadata.seat_sync_price_id = item.price.id
  subscription.items.data.push(item)
  await sync(20)
  subscription.items.data.pop()
  item.price.recurring.usage_type = "metered"
  await sync(20)
  item.price.recurring.usage_type = "licensed"
  Object.assign(item.price, { transform_quantity: { divide_by: 10 } })
  await sync(20)
  assert.deepEqual(writes, [])
})

test("another ongoing plan, incomplete customer history, or an open checkout blocks writes", async () => {
  const { subscriptions, subscription, state, sync, writes } = fixture()
  subscriptions.data.push({ ...subscription, id: "sub_other", status: "past_due", metadata: { ...subscription.metadata, subscription_type: "seat" } })
  await sync(20)
  subscriptions.data.pop()
  subscriptions.has_more = true
  await sync(20)
  subscriptions.has_more = false
  state.openCheckout = true
  await sync(20)
  assert.deepEqual(writes, [])
})

test("skip stale membership snapshots and rollout changes while preparing a write", async () => {
  const { contract, writes } = fixture()
  let count = 12
  await reconcileEnterpriseSeats({ ...contract, countJoined: async () => count++ })
  let eligible = true
  await reconcileEnterpriseSeats({ ...contract, stillEligible: async () => eligible, countJoined: async () => { eligible = false; return 13 } })
  assert.deepEqual(writes, [])
})

test("simultaneous retries of one transition use the same Stripe idempotency key", async () => {
  const { sync, keys } = fixture()
  await Promise.all([sync(12), sync(12)])
  assert.equal(keys.length, 2)
  assert.equal(new Set(keys).size, 1)
})

test("an ambiguous update is not recorded as successful or charged again on replay", async () => {
  const { sync, state, writes } = fixture()
  state.badResponse = true
  await assert.rejects(sync(12), /enterprise_seat_quantity_mismatch/)
  assert.deepEqual(await sync(12), { minimum_quantity: 10, quantity: 12 })
  assert.deepEqual(writes, [12])
})
