import assert from "node:assert/strict"
import { test } from "node:test"
import Stripe from "stripe"
import { contractPortal } from "../src/contract-portal.js"

const input = { subscriptionId: "sub_example", organizationId: "org_example", customer: "cus_example" }
function fixture() {
  const metadata = { org_id: input.organizationId, subscription_type: "enterprise", commitment_end: "2030-06-30", contract_portal_id: "bpc_locked" }
  const features = { subscription_cancel: { enabled: false }, subscription_update: { enabled: false }, invoice_history: { enabled: true }, payment_method_update: { enabled: true } }
  const stripe = new Stripe("test", { httpClient: Stripe.createFetchHttpClient(async (url) => {
    if (new URL(String(url)).pathname.startsWith("/v1/subscriptions/")) return Response.json({ metadata, customer: input.customer })
    return Response.json({ id: metadata.contract_portal_id, active: true, is_default: false, features })
  }) })
  return { stripe, metadata, features }
}

test("protect through the final commitment day, then restore normal portal access", async () => {
  const { stripe } = fixture()
  assert.equal(await contractPortal(stripe, input, "2030-06-30"), "bpc_locked")
  assert.equal(await contractPortal(stripe, input, "2030-07-01"), undefined)
})

test("never fall back to a cancelable or editable portal during a commitment", async () => {
  const { stripe, features, metadata } = fixture()
  for (const feature of Object.values(features)) {
    feature.enabled = !feature.enabled
    await assert.rejects(contractPortal(stripe, input, "2030-01-01"), /contract_portal_unavailable/)
    feature.enabled = !feature.enabled
  }
  metadata.contract_portal_id = ""
  await assert.rejects(contractPortal(stripe, input, "2030-01-01"))
  metadata.commitment_end = ""
  assert.equal(await contractPortal(stripe, input), undefined)
  await assert.rejects(contractPortal(stripe, { ...input, customer: "cus_other" }))
})
