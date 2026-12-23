import assert from "node:assert/strict"
import { test } from "node:test"
import { alertEnterprisePaymentFailure } from "../src/enterprise-payment-alert.js"

function fixture() {
  const sent: string[] = []
  const keys = new Set<string>()
  const input = {
    webhook: "https://hooks.slack.com/services/example/example/example",
    invoice: { id: "in_example", status: "open", amount_remaining: 1000, livemode: false }, latestInvoiceId: "in_example",
    cache: {
      async claim(key: string) { if (keys.has(key)) return false; keys.add(key); return true },
      async release(key: string) { keys.delete(key) },
    },
    async send(_url: string, init: RequestInit) { sent.push(String(init.body)); return new Response("ok") },
  }
  return { input, sent }
}

test("parallel delivery produces one test-mode invoice link without customer information", async () => {
  const { input, sent } = fixture()
  await Promise.all([alertEnterprisePaymentFailure(input), alertEnterprisePaymentFailure(input)])
  assert.equal(sent.length, 1)
  assert.match(sent[0], /test\/invoices\/in_example/)
  assert.doesNotMatch(sent[0], /1000|hooks\.slack/)
})

test("stale failures, paid invoices and zero balances do not notify", async () => {
  const { input, sent } = fixture()
  await alertEnterprisePaymentFailure({ ...input, latestInvoiceId: "in_newer" })
  await alertEnterprisePaymentFailure({ ...input, invoice: { ...input.invoice, status: "paid" } })
  await alertEnterprisePaymentFailure({ ...input, invoice: { ...input.invoice, amount_remaining: 0 } })
  assert.equal(sent.length, 0)
})

test("delivery failures release the claim and never propagate the destination", async () => {
  const { input, sent } = fixture()
  await assert.rejects(alertEnterprisePaymentFailure({ ...input, send: async () => { throw new Error(input.webhook) } }), { message: "billing_alert_delivery_failed" })
  await alertEnterprisePaymentFailure(input)
  assert.equal(sent.length, 1)
})
