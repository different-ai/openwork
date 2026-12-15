import assert from "node:assert/strict"
import { test } from "node:test"
import Stripe from "stripe"
import { planChangeConfirmationSchema } from "@openwork/types/den/billing-plans"
import { seatPlanPricing } from "../src/billing-plans.js"
import { applyCardSwitch, hasProtectedEnterprise, matchesCardPrice, quoteCardSwitch } from "../src/stripe-plan-change.js"

const prices = { team: "price_team", enterprise: "price_enterprise" }
const now = Math.floor(Date.now() / 1000)
const item = { id: "si_seats", quantity: 3, current_period_start: now - 3600, current_period_end: now + 3600 }
const change = { customer: "cus_example", subscription: "sub_example", item, priceId: prices.enterprise }

function fixture(total: number, starting_balance: number, amount_due: number, pending = false) {
  const calls: { path: string; params: URLSearchParams }[] = []
  const invoice = { total, starting_balance, amount_due }
  const stripe = new Stripe("test", {
    httpClient: Stripe.createFetchHttpClient(async (url, init) => {
      const path = new URL(String(url)).pathname
      calls.push({ path, params: new URLSearchParams(String(init?.body)) })
      return Response.json(path === "/v1/invoices/create_preview" ? invoice : {
        id: change.subscription, pending_update: pending ? { expires_at: now + 3600 } : null,
      })
    }),
  })
  return { stripe, calls, invoice }
}

test("upgrade uses the balance-adjusted amount and the same timestamp and seats on confirmation", async () => {
  const { stripe, calls } = fixture(2250, -1500, 750)
  const { amounts } = await quoteCardSwitch(stripe, change)
  assert.equal(amounts.amountDueNow, 750)
  assert.equal(amounts.creditAmount, 0)
  const updated = await applyCardSwitch(stripe, change, { plan: "enterprise", ...amounts })
  assert.equal(updated.pending_update, null)
  assert.deepEqual(calls.map(call => call.path), ["/v1/invoices/create_preview", "/v1/invoices/create_preview", "/v1/subscriptions/sub_example"])
  for (const { params } of calls.slice(0, 2)) {
    assert.equal(params.get("subscription_details[proration_date]"), String(amounts.prorationDate))
    assert.equal(params.get("subscription_details[items][0][quantity]"), "3")
  }
  const update = calls[2].params
  assert.equal(update.get("proration_date"), String(amounts.prorationDate))
  assert.equal(update.get("items[0][price]"), prices.enterprise)
  assert.equal(update.get("items[0][quantity]"), "3")
  assert.equal(update.get("proration_behavior"), "always_invoice")
  assert.equal(update.get("payment_behavior"), "pending_if_incomplete")
})

test("downgrade credits only the new balance after outstanding debt", async () => {
  const { stripe, calls } = fixture(-2250, 500, 0)
  const downgrade = { ...change, priceId: prices.team }
  const { amounts } = await quoteCardSwitch(stripe, downgrade)
  assert.equal(amounts.amountDueNow, 0)
  assert.equal(amounts.creditAmount, 1750)
  await applyCardSwitch(stripe, downgrade, { plan: "team", ...amounts })
  assert.equal(calls[2].params.get("items[0][price]"), prices.team)
})

test("pending payment is preserved and a fully covered invoice is not a new credit", async () => {
  const { stripe } = fixture(2250, -3000, 0, true)
  const { amounts } = await quoteCardSwitch(stripe, change)
  assert.equal(amounts.creditAmount, 0)
  assert.equal(amounts.amountDueNow, 0)
  const pending = fixture(2250, 0, 2250, true)
  const updated = await applyCardSwitch(pending.stripe, change, { ...amounts, plan: "enterprise", amountDueNow: 2250 })
  assert.ok(updated.pending_update)
})

test("zero-seat subscriptions cannot be previewed or switched, even with a valid-looking quote", async () => {
  const { stripe, calls } = fixture(0, 0, 0)
  const legacy = { ...change, item: { ...item, quantity: 0 } }
  await assert.rejects(quoteCardSwitch(stripe, legacy), { reason: "no_paid_seats" })
  await assert.rejects(applyCardSwitch(stripe, legacy, { plan: "enterprise", prorationDate: now, people: 1, amountDueNow: 0, creditAmount: 0 }), { reason: "no_paid_seats" })
  assert.equal(calls.length, 0)
})

test("missing, changed, expired and future confirmations never update Stripe", async () => {
  assert.equal(planChangeConfirmationSchema.safeParse({ plan: "enterprise" }).success, false)
  const { stripe, calls, invoice } = fixture(2250, 0, 2250)
  const { amounts } = await quoteCardSwitch(stripe, change)
  for (const override of [{ people: 4 }, { prorationDate: now - 301 }, { prorationDate: now + 3600 }, { creditAmount: 200 }]) {
    await assert.rejects(applyCardSwitch(stripe, change, { plan: "enterprise", ...amounts, ...override }), { reason: "preview_changed" })
  }
  invoice.amount_due = 2400
  await assert.rejects(applyCardSwitch(stripe, change, { plan: "enterprise", ...amounts }), { reason: "preview_changed" })
  assert.ok(calls.every(call => call.path === "/v1/invoices/create_preview"))
})

test("legacy Enterprise stays outside card checkout and switching, even alongside a Team subscription", () => {
  assert.equal(hasProtectedEnterprise({ tier: "team", source: "stripe" }, true), true)
  assert.equal(hasProtectedEnterprise({ tier: "enterprise", source: "manual" }, false), true)
  assert.equal(hasProtectedEnterprise({ tier: "enterprise", source: "grandfathered" }, false), true)
  assert.equal(hasProtectedEnterprise({ tier: "enterprise", source: "stripe" }, false), false)
  assert.equal(hasProtectedEnterprise({ tier: "team", source: "stripe" }, false), false)
})

test("a $20 price is neither a card switch source nor a valid $25 checkout target, even if configured", () => {
  const legacy = {
    unit_amount: 2000, currency: "usd", billing_scheme: "per_unit", transform_quantity: null,
    recurring: { interval: "month", interval_count: 1, usage_type: "licensed", meter: null, trial_period_days: null },
  } as const
  assert.equal(matchesCardPrice(legacy, "enterprise"), false)
  assert.equal(matchesCardPrice(legacy, "team"), false)
  assert.equal(matchesCardPrice({ ...legacy, unit_amount: 2500 }, "enterprise"), true)
  assert.equal(matchesCardPrice({ ...legacy, unit_amount: 1000 }, "team"), true)
})

test("seat summary uses the active card price, or the Team offer without a subscription", () => {
  assert.deepEqual(seatPlanPricing(prices.enterprise, prices), { priceId: prices.enterprise, unitAmount: 2500 })
  assert.deepEqual(seatPlanPricing(prices.team, prices), { priceId: prices.team, unitAmount: 1000 })
  assert.deepEqual(seatPlanPricing(null, prices), { priceId: prices.team, unitAmount: 1000 })
})
