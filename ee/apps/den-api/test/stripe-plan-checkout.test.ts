import assert from "node:assert/strict"
import { test } from "node:test"
import Stripe from "stripe"
import { preparePlanCheckout } from "../src/stripe-plan-checkout.js"

function fixture() {
  const input = {
    organizationId: "org_example", orgMemberId: "member_example", customer: "cus_example", priceId: "price_enterprise",
    quantity: 4, successUrl: "https://example.invalid/success", cancelUrl: "https://example.invalid/cancel",
    assertNoSubscription: async () => {},
  }
  const session = {
    id: "cs_example", mode: "subscription", status: "open", client_reference_id: input.organizationId,
    success_url: input.successUrl, cancel_url: input.cancelUrl, url: "https://example.invalid/checkout",
    metadata: { org_id: input.organizationId, subscription_type: "seat", created_by_org_member_id: input.orgMemberId, openwork_product: "openwork_plan" },
  }
  const sessions = [session]
  const requests: string[] = []
  const stripe = new Stripe("test", {
    httpClient: Stripe.createFetchHttpClient(async (url) => {
      const path = new URL(String(url)).pathname
      requests.push(path)
      if (path === "/v1/checkout/sessions") return Response.json({ data: sessions })
      if (path === "/v1/checkout/sessions/cs_example/line_items") return Response.json({ data: [{ price: { id: "price_enterprise" }, quantity: 4 }] })
      assert.equal(path, "/v1/checkout/sessions/cs_example/expire")
      return Response.json({ status: session.status === "open" ? "expired" : session.status })
    }),
  })
  return { input, sessions, session, requests, stripe }
}

test("a repeated Enterprise checkout returns the original link, never another admin's link", async () => {
  const { input, session, stripe, requests } = fixture()
  assert.deepEqual(await preparePlanCheckout(stripe, input), { url: session.url })
  input.orgMemberId = "member_other"
  assert.equal(await preparePlanCheckout(stripe, input), null)
  assert.equal(requests.some((path) => path.endsWith("/expire")), false)
})

test("parallel starts share an organization key, even if the requested plans differ", async () => {
  const { input, sessions, stripe } = fixture()
  sessions.length = 0
  const [a, b] = await Promise.all([preparePlanCheckout(stripe, input), preparePlanCheckout(stripe, { ...input, priceId: "price_team" })])
  assert.ok(a?.idempotencyKey)
  assert.equal(a.idempotencyKey, b?.idempotencyKey)
})

test("a changed quote must expire the previous checkout before receiving a new key", async () => {
  const { input, stripe, requests } = fixture()
  input.quantity++
  assert.ok((await preparePlanCheckout(stripe, input))?.idempotencyKey)
  assert.ok(requests.at(-1)?.endsWith("/expire"))
})

test("a legacy setup link is not reused or expired by a new plan checkout", async () => {
  const { input, session, stripe, requests } = fixture()
  session.mode = "setup"
  assert.equal(await preparePlanCheckout(stripe, input), null)
  assert.deepEqual(requests, ["/v1/checkout/sessions"])
})

test("a plan checkout on a later page still blocks another buyer", async () => {
  const { input, session } = fixture()
  const stripe = new Stripe("test", {
    httpClient: Stripe.createFetchHttpClient(async (url) => {
      const cursor = new URL(String(url)).searchParams.get("starting_after")
      if (!cursor) return Response.json({ data: [{ id: "cs_web", metadata: { subscription_type: "web" } }], has_more: true })
      assert.equal(cursor, "cs_web")
      return Response.json({ data: [session], has_more: false })
    }),
  })
  input.orgMemberId = "member_other"
  assert.equal(await preparePlanCheckout(stripe, input), null)
})

test("payment winning the expiry race blocks a replacement", async () => {
  const { input, session, stripe } = fixture()
  input.quantity++
  input.assertNoSubscription = async () => { session.status = "complete" }
  assert.equal(await preparePlanCheckout(stripe, input), null)
})

test("an ongoing subscription or ambiguous plan checkouts never supply a new checkout", async () => {
  const { input, sessions, session, stripe } = fixture()
  input.assertNoSubscription = async () => { throw new Error("existing subscription") }
  await assert.rejects(preparePlanCheckout(stripe, input), /existing subscription/)
  sessions.push({ ...session, id: "cs_other" })
  assert.equal(await preparePlanCheckout(stripe, input), null)
})
