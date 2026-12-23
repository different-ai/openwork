import { test } from "node:test"
import assert from "node:assert/strict"
import Stripe from "stripe"
import { contractDigest } from "../src/enterprise-contract.js"
import { nextContractPlan, paymentState } from "../src/contract-grace.js"

const id = "sub_example"
const plan = { tier: "enterprise", source: "stripe", seats: 70, contractRef: contractDigest(id) }
const start = Date.UTC(2030, 0, 1)
const day = 86400000
const failure = { days: 10, reason: "invoice" }

test("no opt-in, manual grants, self-serve and replaced agreements stay untouched", () => {
  assert.equal(nextContractPlan(plan, id, failure, false, start), null)
  assert.equal(nextContractPlan(plan, "sub_other", failure, true, start), null)
  assert.equal(nextContractPlan({ ...plan, source: "manual" }, id, failure, true, start), null)
  assert.equal(nextContractPlan({ tier: "enterprise", source: "stripe" }, id, failure, true, start), null)
})

test("replays cannot shorten grace, paid invoices and disabling the rollout restore access", () => {
  const pending = nextContractPlan(plan, id, failure, true, start)
  assert.ok(pending)
  assert.equal(nextContractPlan(pending, id, failure, true, start + 9 * day), null)
  assert.equal(nextContractPlan(pending, id, { ...failure, days: 2 }, true, start + 3 * day), null)
  const suspended = nextContractPlan(pending, id, failure, true, start + 10 * day)
  assert.ok(suspended)
  assert.equal(suspended.tier, "free")
  assert.deepEqual(nextContractPlan(suspended, id, { days: 0, reason: "paid" }, true, start + 11 * day), plan)
  assert.deepEqual(nextContractPlan(suspended, id, null, false, start + 11 * day), plan)
})

test("verified open invoice and an explicit policy are both required", async () => {
  const subscription = { customer: "cus_example", collection_method: "charge_automatically", status: "past_due",
    metadata: { org_id: "org_example", subscription_type: "enterprise", access_grace_days: "" },
    latest_invoice: { id: "in_example", customer: "cus_example", status: "open", attempted: true, amount_remaining: 100 } }
  const stripe = new Stripe("test", { httpClient: Stripe.createFetchHttpClient(async () => Response.json(subscription)) })
  const read = async () => paymentState(await stripe.subscriptions.retrieve(id), "cus_example", "org_example")
  assert.equal(await read(), null)
  subscription.metadata.access_grace_days = "10"
  assert.equal((await read())?.days, 10)
  subscription.latest_invoice.status = "paid"
  assert.equal(await read(), null)
  subscription.status = "active"
  assert.equal((await read())?.reason, "paid")
  subscription.status = "canceled"
  Object.assign(subscription, { ended_at: 1000 })
  assert.equal((await read())?.reason, "canceled")
})
