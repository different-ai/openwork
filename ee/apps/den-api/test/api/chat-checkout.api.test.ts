import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { after, test } from "node:test"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { chatSetupSchema, type ChatOffer } from "@openwork/types/den/billing-plans"
import { redirectStripeSdk, startFakeStripe, type FakeStripeSession } from "../../../../../evals/packages/labs/src/fake-stripe.mjs"
import { bootDen, field, summary, text, type Call } from "./harness.js"

const web = "https://chat.example.test"
const checkout = "/v1/billing/stripe/checkout"
const gatewayKey = randomUUID()
const secretKey = "sk_test_openwork_chat_checkout_local_fixture"
const prices = [
  { id: "price_web", unitAmount: 5000, nickname: "Cloud computer" },
  { id: "price_models", unitAmount: 1000, nickname: "OpenWork Models" },
  { id: "price_team", unitAmount: 1000, nickname: "Team plan" },
]
const stripe = await startFakeStripe({ secretKey, prices })
after(() => stripe.close())
await redirectStripeSdk({ sdkRoot: new URL("../../node_modules/stripe/", import.meta.url), port: stripe.port, secretKey })
const den = await bootDen({ env: {
  DEN_OPENWORK_WEB_ENABLED: "true", DEN_DEPLOYMENT: "cloud", DEN_GATEWAY_ORIGIN: web, DEN_GATEWAY_KEY: gatewayKey,
  DEN_FEATURE_CLOUD_CHATS: "true", DEN_FEATURE_COMPUTERS: "true", DEN_PLAN_GATING_ENABLED: "true",
  PROVISIONER_MODE: "daytona", DAYTONA_API_KEY: "local-only", DAYTONA_API_URL: "http://127.0.0.1:9",
  STRIPE_SECRET_KEY: secretKey, STRIPE_OPENWORK_WEB_PRICE_ID: prices[0].id,
  STRIPE_INFERENCE_PRICE_ID: prices[1].id, STRIPE_SEAT_PRICE_ID: prices[2].id,
  OPENROUTER_MANAGEMENT_API_KEY: "local-only", GATEWAY_ENABLED: "true",
  GATEWAY_PUBLIC_BASE_URL: "http://127.0.0.1:9", GATEWAY_PROXY_BASE_URL: "http://127.0.0.1:9",
} })
after(() => den.close())

type Caller = ReturnType<typeof den.as>
function expectStatus(result: Call, status = 200) {
  assert.equal(result.status, status, summary(result))
  return result.body
}
async function setup(as: Caller) {
  const body = expectStatus(await as("GET", "/v1/billing/web?offers=true"))
  return chatSetupSchema.parse(field(body, "billing", "stripe", "web", "setup"))
}
async function quote(as: Caller, product: ChatOffer["product"]) {
  const offer = (await setup(as)).offers.find(row => row.product === product)
  assert.ok(offer)
  return { type: product, chatCheckout: { ...offer, reference: randomUUID() } }
}
function session(result: Call) {
  const id = text(field(expectStatus(result), "sessionId"), "checkout")
  const entry = stripe.state().sessions.find(item => item.id === id)
  assert.ok(entry)
  return entry
}
function receipt(item: FakeStripeSession, intent = "check") {
  return { sessionId: item.id, intent, receiptContext: {
    kind: item.metadata.subscription_type === "web" ? "web" : "models", returnTo: null, chatReference: item.metadata.chat_return,
  } }
}
function sync(as: Caller, item: FakeStripeSession, intent = "check") {
  return as("POST", `${checkout}/sync`, receipt(item, intent))
}
const workspace = async (name: string) => {
  const org = await den.createOrg(await den.signUp(name), name)
  return { ...org, as: den.as(org.owner, org.orgId) }
}

test("the server quotes eligible people, refuses edited totals and ties cancellation to the original buyer and workspace", async () => {
  const { owner, orgId, as } = await workspace("Shared review")
  const admin = await den.newMember(owner, orgId, "Billing reviewer", "admin")
  const second = den.as(admin, orgId)
  const another = await den.createOrg(owner, "Other review")
  const order = await quote(as, "web")
  const offer = order.chatCheckout
  assert.equal(offer.quantity, 2)
  for (const change of [{ quantity: 1 }, { unitAmount: 99 }, { otherMonthlyTotal: 1 }]) {
    expectStatus(await as("POST", checkout, { ...order, chatCheckout: { ...offer, ...change } }), 409)
  }
  expectStatus(await as("POST", checkout, { ...order, type: "inference" }), 400)
  expectStatus(await as("POST", checkout, { ...order, returnTo: "desktop" }), 400)
  assert.equal(stripe.state().sessions.some(row => row.client_reference_id === orgId), false)
  const [item, retry] = (await Promise.all([as("POST", checkout, order), as("POST", checkout, order)])).map(session)
  assert.equal(retry.id, item.id)
  assert.equal(item.amount_total, 10000)
  assert.equal(item.success_url, `${web}/?checkout_ref=${offer.reference}&return=web&session_id={CHECKOUT_SESSION_ID}`)
  assert.equal(item.cancel_url, `${web}/?checkout_ref=${offer.reference}&return=web&checkout=canceled`)
  expectStatus(await second("POST", checkout, order), 409)
  expectStatus(await sync(second, item, "withdraw"), 404)
  expectStatus(await sync(den.as(owner, another.orgId), item, "withdraw"), 404)
  const cancel = receipt(item, "withdraw")
  for (const change of [{ kind: "models" }, { chatReference: randomUUID() }, { returnTo: "desktop" }]) {
    const body = { ...cancel, receiptContext: { ...cancel.receiptContext, ...change } }
    expectStatus(await as("POST", `${checkout}/sync`, body), 404)
  }
  assert.deepEqual(expectStatus(await sync(as, item)), { synced: false, state: "open" })
  assert.deepEqual(expectStatus(await sync(as, item, "withdraw")), { synced: false, state: "expired" })
  assert.deepEqual(expectStatus(await sync(as, item, "claim")), { synced: false, state: "expired" })
  const next = session(await second("POST", checkout, await quote(second, "web")))
  assert.notEqual(next.id, item.id)
  assert.deepEqual(expectStatus(await sync(as, item)), { synced: false, state: "superseded" })
  expectStatus(await as("POST", `/v1/members/${admin.memberId}/role`, { role: "member" }))
  assert.equal(stripe.state().sessions.find(row => row.id === next.id)?.status, "expired")
  const token = text(field(expectStatus(await den.signIn(admin.email)), "token"), "member token")
  const member = den.as({ ...admin, token, cookie: "" }, orgId)
  assert.deepEqual((await setup(member)).offers, [])
  expectStatus(await member("POST", checkout, order), 403)
  expectStatus(await sync(member, next), 403)
})

test("a paid checkout is claimed once, the second purchase charges only its product, and invitations recheck the monthly increase", async t => {
  const { as, orgId } = await workspace("Two products")
  let providerCalls = 0
  const request = globalThis.fetch
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return request(input, init)
    assert.equal(url.href, "https://openrouter.ai/api/v1/keys")
    providerCalls++
    return Response.json({ key: `fixture-${randomUUID()}`, data: { hash: `fixture-${providerCalls}` } })
  })
  const start = await setup(as)
  assert.equal(start.invitations?.additionalMonthly, 0)
  const computer = session(await as("POST", checkout, await quote(as, "web")))
  assert.equal(computer.amount_total, 5000)
  stripe.complete(computer.id)
  const claims = await Promise.all([sync(as, computer, "claim"), sync(as, computer, "claim")])
  assert.deepEqual(claims.map(call => field(expectStatus(call), "claimed")).sort(), [false, true])
  assert.equal(providerCalls, 0)
  const invite = (additionalMonthly: number) => as("POST", "/v1/invitations", {
    email: "review@example.test", role: "member", chatQuote: { additionalMonthly },
  })
  assert.equal(field(expectStatus(await invite(0), 409), "error"), "quote_changed")
  const order = await quote(as, "inference")
  assert.equal(order.chatCheckout.otherMonthlyTotal, 5000)
  const models = session(await as("POST", checkout, order))
  assert.deepEqual(models.lineItems, [{ price: prices[1].id, quantity: 1 }])
  assert.equal(models.amount_total, 1000)
  const subscription = stripe.complete(models.id).subscription
  assert.ok(subscription)
  stripe.setSubscriptionStatus(subscription, "incomplete")
  assert.deepEqual(expectStatus(await sync(as, models, "claim")), { synced: false, state: "pending" })
  expectStatus(await as("POST", checkout, order), 409)
  assert.equal(providerCalls, 0)
  stripe.setSubscriptionStatus(subscription, "active")
  assert.deepEqual(expectStatus(await sync(as, models, "claim")), { synced: true, state: "confirmed", claimed: true })
  assert.deepEqual(expectStatus(await sync(as, models, "claim")), { synced: true, state: "confirmed", claimed: false })
  assert.equal(providerCalls, 1)
  assert.equal(stripe.state().subscriptions.filter(row => row.metadata.org_id === orgId).length, 2)
  const final = await setup(as)
  assert.deepEqual(final.offers, [])
  assert.equal(final.invitations?.additionalMonthly, 6000)
  assert.equal(field(expectStatus(await invite(5000), 409), "error"), "quote_changed")
  expectStatus(await invite(6000), 201)
  assert.equal(field(expectStatus(await invite(6000), 409), "error"), "invitation_exists")
  assert.equal((await setup(as)).invitations?.people, 2)
})

test("passive reads cannot create a computer, including after a successful payment", async () => {
  const { orgId, owner, as } = await workspace("Passive checks")
  const { db } = await import("../../src/db.js")
  const { WorkerTable } = await import("@openwork-ee/den-db/schema")
  const { eq } = await import("@openwork-ee/den-db/drizzle")
  const workers = () => db.$primary.select({ id: WorkerTable.id }).from(WorkerTable)
    .where(eq(WorkerTable.org_id, normalizeDenTypeId("organization", orgId)))
  const probe = () => den.request(owner.token, "GET", "/v1/cloud/gateway/resolve", {
    orgId, headers: { "x-openwork-gateway-key": gatewayKey, "x-openwork-gateway-passive": "1" },
  })
  expectStatus(await probe(), 403)
  expectStatus(await as("GET", "/v1/cloud/instance"), 403)
  const item = session(await as("POST", checkout, await quote(as, "web")))
  expectStatus(await probe(), 403)
  stripe.complete(item.id)
  assert.equal(field(expectStatus(await sync(as, item)), "state"), "confirmed")
  for (const result of await Promise.all([probe(), probe()])) {
    const body = expectStatus(result)
    assert.equal(field(body, "status"), "failed")
    assert.equal(field(body, "url"), null)
  }
  assert.deepEqual(await workers(), [])
})

test("an abandoned lease is recoverable and a former owner cannot overwrite the replacement checkout", async () => {
  const { orgId } = await workspace("Interrupted checkout")
  const { client } = await import("../../src/db.js")
  const { withProductBilling, currentCheckouts, CheckoutPendingError } = await import("../../src/product-billing.js")
  const org = normalizeDenTypeId("organization", orgId)
  assert.ok("getConnection" in client)
  await withProductBilling(org, "web", async first => {
    await first.save({ quantity: 1 })
    await client.execute("UPDATE org_product_checkout SET lease_until = CURRENT_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE organization_id = ? AND product = 'web'", [orgId])
    await withProductBilling(org, "web", async second => {
      assert.notEqual(first.current.leaseOwner, second.current.leaseOwner)
      assert.equal(second.current.quantity, 1)
      await second.save({ quantity: 2 })
      await assert.rejects(first.save({ quantity: 3 }), CheckoutPendingError)
    })
  })
  const [current] = await currentCheckouts(org)
  assert.equal(current.quantity, 2)
  assert.equal(current.leaseOwner, null)
  assert.equal(current.leaseUntil, null)
})
