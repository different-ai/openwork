import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { after, test } from "node:test"
import { Hono } from "hono"
import { createGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { chatSetupSchema, type ChatOffer } from "@openwork/types/den/billing-plans"
import { hasOpenWorkModelsAllowanceHttpMarker, INFERENCE_MODEL_ALIASES, openWorkModelsAllowanceErrorBody } from "@openwork/types/den/inference"
import { redirectStripeSdk, startFakeStripe, type FakeStripeSession } from "../../../../../evals/packages/labs/src/fake-stripe.mjs"
import { bootDen, field, startFakeHttpServer, summary, text, type Call } from "./harness.js"

const web = "https://chat.example.test"
const checkout = "/v1/billing/stripe/checkout"
const gatewayKey = randomUUID()
const service = randomUUID()
const modelId = createGatewayModelAlias({
  modelGroupId: createDenTypeId("gatewayModelGroup"), gatewayProviderModelId: createDenTypeId("inferenceProviderModel"),
  credentialSetId: createDenTypeId("gatewayCredentialSet"),
})
const secretKey = "sk_test_openwork_chat_checkout_local_fixture"
const prices = [
  { id: "price_web", unitAmount: 5000, nickname: "Cloud computer" },
  { id: "price_models", unitAmount: 1000, nickname: "OpenWork Models" },
  { id: "price_team", unitAmount: 1000, nickname: "Team plan" },
]
const stripe = await startFakeStripe({ secretKey, prices })
after(() => stripe.close())
await redirectStripeSdk({ sdkRoot: new URL("../../node_modules/stripe/", import.meta.url), port: stripe.port, secretKey })
const cellToken = randomUUID()
const probes: string[] = []
const cellState = new Map<string, "unavailable" | "legacy" | "fixed" | "invalid">()
const cell = await startFakeHttpServer((req, _body, res) => {
  const scope = String(req.headers["x-openwork-chat-owner"])
  if (req.url !== "/internal/capabilities" || req.method !== "GET" || req.headers.authorization !== `Bearer ${cellToken}`) {
    res.writeHead(401).end()
    return
  }
  probes.push(scope)
  const state = cellState.get(scope)
  res.setHeader("content-type", "application/json")
  if (state === "unavailable") res.writeHead(401).end()
  else if (state === "legacy") res.writeHead(404).end(JSON.stringify({ error: "not_found" }))
  else if (state === "invalid") res.end(JSON.stringify({ ok: true }))
  else res.end(JSON.stringify({ fileContinuation: true, refreshModels: state !== "fixed" }))
})
after(() => cell.close())
const den = await bootDen({ env: {
  DEN_OPENWORK_WEB_ENABLED: "true", DEN_DEPLOYMENT: "cloud", DEN_GATEWAY_ORIGIN: web, DEN_GATEWAY_KEY: gatewayKey,
  DEN_FEATURE_CLOUD_CHATS: "true", DEN_FEATURE_COMPUTERS: "true", DEN_PLAN_GATING_ENABLED: "true",
  PROVISIONER_MODE: "daytona", DAYTONA_API_KEY: "local-only", DAYTONA_API_URL: "http://127.0.0.1:9",
  STRIPE_SECRET_KEY: secretKey, STRIPE_OPENWORK_WEB_PRICE_ID: prices[0].id,
  STRIPE_INFERENCE_PRICE_ID: prices[1].id, STRIPE_SEAT_PRICE_ID: prices[2].id,
  OPENROUTER_MANAGEMENT_API_KEY: "local-only", GATEWAY_ENABLED: "true",
  INFERENCE_FREE_ENABLED: "true", INFERENCE_FREE_OPENAI_API_KEY: "local-only",
  OPENWORK_CHAT_CELL_URL: cell.url, OPENWORK_CHAT_CELL_TOKEN: cellToken,
  OPENWORK_CHAT_MODEL_ID: modelId, OPENWORK_CHAT_DEN_TOKEN: service,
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

test("a worker update, an unavailable account or a fixed model cannot leave an unusable offer in chat", async () => {
  const { owner, orgId, as } = await workspace("Worker readiness")
  const scope = `${orgId}:${owner.userId}`
  const other = await den.newMember(owner, orgId, "Another member", "admin")
  const access = async () => field(expectStatus(await as("GET", "/v1/billing/web?chat=true")), "billing", "stripe", "web")
  const orders = [await quote(as, "web"), await quote(as, "inference")]
  cellState.set(scope, "legacy")
  assert.deepEqual((await setup(as)).offers, [])
  assert.equal((await setup(as)).canResumeFiles, false)
  assert.equal(field(await access(), "chatReady"), true)
  for (const order of orders) expectStatus(await as("POST", checkout, order), 409)
  cellState.set(scope, "fixed")
  assert.deepEqual((await setup(as)).offers.map(item => item.product), ["web"])
  expectStatus(await as("POST", checkout, orders[1]), 409)
  for (const state of ["invalid", "unavailable"] as const) {
    cellState.set(scope, state)
    assert.equal(field(await access(), "chatReady"), false)
    assert.deepEqual((await setup(as)).offers, [])
    expectStatus(await as("POST", checkout, orders[0]), 409)
  }
  assert.equal(stripe.state().sessions.some(item => item.client_reference_id === orgId), false)
  assert.equal((await setup(den.as(other, orgId))).offers.length, 2)
  assert.ok(probes.includes(`${orgId}:${other.userId}`))
  cellState.delete(scope)
  assert.equal(field(await access(), "chatReady"), true)
  const item = session(await as("POST", checkout, orders[0]))
  stripe.complete(item.id)
  cellState.set(scope, "legacy")
  assert.deepEqual(expectStatus(await sync(as, item, "claim")), { synced: false, state: "pending" })
  cellState.delete(scope)
  assert.deepEqual(expectStatus(await sync(as, item, "claim")), { synced: true, state: "confirmed", claimed: true })
})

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

test("pending invitations consume the last free place once and members without permission cannot invite", async () => {
  const { orgId, owner, as } = await workspace("Last free place")
  const member = den.as(await den.newMember(owner, orgId, "Regular member"), orgId)
  assert.equal((await setup(member)).invitations, null)
  const invite = (who: Caller, address: string) => who("POST", "/v1/invitations", {
    email: `${address}@example.test`, role: "member", chatQuote: { additionalMonthly: 0 },
  })
  expectStatus(await invite(member, "unauthorized"), 403)
  const start = (await setup(as)).invitations
  assert.ok(start?.userLimit)
  assert.equal(start.people, 2)
  for (let i = start.people; i < start.userLimit - 1; i++) expectStatus(await invite(as, `pending-${i}`), 201)
  const results = await Promise.all([invite(as, "last"), invite(as, "extra")])
  assert.deepEqual(results.map(result => result.status).sort(), [201, 402])
  const full = (await setup(as)).invitations
  assert.equal(full?.people, start.userLimit)
  assert.equal(full?.billingRequired, true)
  assert.ok(!stripe.state().sessions.some(item => item.client_reference_id === orgId))
})

test("a second checkout waits for a known price and a settled quantity on the existing product", async () => {
  const { orgId, as } = await workspace("Existing subscription")
  const { db } = await import("../../src/db.js")
  const { OrgSubscriptionTable: subscriptions } = await import("@openwork-ee/den-db/schema")
  const { eq } = await import("@openwork-ee/den-db/drizzle")
  const first = session(await as("POST", checkout, await quote(as, "web")))
  const subscription = stripe.complete(first.id).subscription
  assert.ok(subscription)
  assert.equal(field(expectStatus(await sync(as, first)), "state"), "confirmed")
  const second = await quote(as, "inference")
  assert.equal(second.chatCheckout.otherMonthlyTotal, 5000)
  const set = (change: Partial<typeof subscriptions.$inferInsert>) => db.update(subscriptions).set(change)
    .where(eq(subscriptions.stripe_subscription_id, subscription))
  for (const change of [{ stripe_price_id: "price_previous" }, { quantity: 2 }, { payment_failed: true }]) {
    await set({ stripe_price_id: prices[0].id, quantity: 1, payment_failed: false, ...change })
    assert.deepEqual((await setup(as)).offers, [])
    expectStatus(await as("POST", checkout, second), 409)
  }
  assert.equal(stripe.state().sessions.filter(item => item.client_reference_id === orgId).length, 1)
  await set({ payment_failed: false })
  assert.equal((await quote(as, "inference")).chatCheckout.otherMonthlyTotal, 5000)
})

test("a Models-only purchase exposes the paid catalog and routes only eligible chat requests through the metered gateway", async t => {
  const { orgId, owner, as } = await workspace("Chat models")
  const { registerProxyRoutes } = await import("../../../gateway/src/proxy.js")
  const { findActiveInferenceKey, assertOrganizationManagedModelsAllowed, getOpenRouterProviderKey } = await import("../../../gateway/src/keys.js")
  const { ensureUsableBuckets } = await import("../../../gateway/src/limits.js")
  const { client } = await import("../../../gateway/src/db.js")
  t.after(async () => { if ("end" in client) await client.end() })
  const gateway = new Hono()
  const model = "z-ai/glm-5.2"
  const { issueMemberFreeInferenceCredential } = await import("../../src/inference.js")
  const { updateOrganizationMetadata } = await import("../../src/organization-metadata.js")
  const organizationId = normalizeDenTypeId("organization", orgId)
  const memberId = normalizeDenTypeId("member", owner.memberId)
  const userId = normalizeDenTypeId("user", owner.userId)
  const outsider = await den.signUp("Other workspace")
  const requests: string[] = []
  const statuses: number[] = []
  let admissions = 0
  let exhausted = false
  registerProxyRoutes(gateway, {
    findActiveInferenceKey, assertOrganizationManagedModelsAllowed, getOpenRouterProviderKey,
    ensureUsableBuckets: async id => {
      assert.equal(id, orgId)
      admissions++
      if (exhausted) return { ok: false, bucketIds: {}, bucketLimits: {}, limitedBy: "example", windowType: "weekly",
        limitedBucket: { limitAmount: 100, usedAmount: 100, windowEndAt: new Date(Date.now() + 60_000) } }
      return ensureUsableBuckets(id)
    },
    fetch: async (_input, init) => {
      const body = await new Response(init?.body).json()
      requests.push(body.model)
      return Response.json({ id: "example", model: body.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Ready" } }],
        usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } })
    },
    reporter: { request: () => {}, handledError: () => {} },
  })
  const request = globalThis.fetch
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname === "127.0.0.1" && url.pathname === "/api/v1/chat/completions") {
      const response = await gateway.request(url.href, init)
      statuses.push(response.status)
      return response
    }
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return request(input, init)
    if (init?.method === "DELETE" && url.href === "https://openrouter.ai/api/v1/keys/chat-fixture") return Response.json({})
    assert.equal(url.href, "https://openrouter.ai/api/v1/keys")
    return Response.json({ key: `fixture-${randomUUID()}`, data: { hash: "chat-fixture" } })
  })
  const composer = () => as("GET", "/v1/cloud/chats/composer")
  const send = (selected: string, path = "chat/completions", actor = owner.userId) => den.app.request(`/v1/internal/cloud-chats/${path}`, {
    method: "POST", headers: { authorization: `Bearer ${service}`, "x-openwork-chat-owner": `${orgId}:${actor}`, "content-type": "application/json" },
    body: JSON.stringify({ model: selected, ...(path === "responses" ? { input: "Hello" } : { messages: [{ role: "user", content: "Hello" }] }) }),
  })
  expectStatus(await composer(), 409)
  assert.equal((await send(model)).status, 403)
  const before = await issueMemberFreeInferenceCredential({ organizationId, memberId, userId })
  assert.ok("credential" in before)
  const list = () => gateway.request("/api/v1/models", { headers: { authorization: `Bearer ${before.credential.apiKey}` } })
  assert.equal((await list()).status, 403)
  const order = await quote(as, "inference")
  process.env.OPENWORK_CHAT_MODEL_ID = "single-local-model"
  try {
    assert.equal((await setup(as)).offers.some(row => row.product === "inference"), false)
    expectStatus(await as("POST", checkout, order), 409)
  } finally {
    process.env.OPENWORK_CHAT_MODEL_ID = modelId
  }
  const item = session(await as("POST", checkout, order))
  stripe.complete(item.id)
  assert.deepEqual(expectStatus(await sync(as, item, "claim")), { synced: true, state: "confirmed", claimed: true })
  assert.equal((await list()).status, 200, "the gateway still shows the pre-purchase model list")
  const catalog = expectStatus(await composer())
  const models = field(catalog, "models")
  assert.ok(Array.isArray(models))
  assert.deepEqual(models.map(row => row.id), Object.entries(INFERENCE_MODEL_ALIASES).filter(([, m]) => m.enabled).map(([id]) => id))
  assert.ok(models.some(row => row.id === field(catalog, "modelId") && row.protocol === "openai"))
  expectStatus(await den.setFeature(orgId, "chatModelDefaults", true))
  const setDefault = () => as("PUT", "/v1/me/chat-model", { model: { providerId: "openwork", modelId: model } })
  expectStatus(await setDefault())
  const saved = expectStatus(await composer())
  assert.equal(field(saved, "modelId"), model)
  assert.equal(field(saved, "start", "source"), "personal")
  assert.equal((await send("unknown/provider")).status, 403)
  assert.equal((await send(model, "responses")).status, 403)
  assert.equal((await send(model, "chat/completions", outsider.userId)).status, 404)
  await updateOrganizationMetadata(organizationId, metadata => ({ ...metadata, dpaSigned: true }))
  assert.equal((await send(model)).status, 403)
  await updateOrganizationMetadata(organizationId, metadata => ({ ...metadata, dpaSigned: false }))
  assert.equal(admissions, 0)
  const response = await send(model)
  assert.deepEqual(statuses, [200], `Gateway returned ${statuses.join(",")}; admissions ${admissions}, requests ${requests.length}`)
  assert.equal(response.status, 200, await response.clone().text())
  assert.equal((await response.json()).choices[0].message.content, "Ready")
  assert.equal(response.headers.has("authorization"), false)
  assert.equal(admissions, 1)
  assert.deepEqual(requests, [INFERENCE_MODEL_ALIASES[model].upstreamModel])
  exhausted = true
  const refusal = await send(model)
  assert.equal(refusal.status, 429, `Gateway statuses: ${statuses.join(", ")}; admissions: ${admissions}; refusal: ${await refusal.clone().text()}`)
  assert.ok(hasOpenWorkModelsAllowanceHttpMarker(refusal), `Missing allowance headers: ${await refusal.clone().text()}`)
  assert.equal(refusal.headers.get("x-should-retry"), "false")
  assert.equal(refusal.headers.get("x-openwork-limit-window-type"), "weekly")
  assert.equal(refusal.headers.has("x-openwork-limit-bucket-id"), false)
  assert.deepEqual(await refusal.json(), { error: {
    ...openWorkModelsAllowanceErrorBody().error, windowType: "weekly", resetAt: refusal.headers.get("x-openwork-limit-reset-at"),
  } })
  assert.equal(requests.length, 1)
  expectStatus(await as("PATCH", "/v1/inference", { enabled: false }))
  assert.equal((await send(model)).status, 403)
  expectStatus(await setDefault(), 400)
  assert.equal(field(expectStatus(await sync(as, item)), "state"), "pending")
  assert.equal(field(expectStatus(await as("GET", "/v1/inference")), "inference", "enabled"), false)
  assert.equal(admissions, 2)
})

test("a purchase finishing after an admin enables Models keeps the working key and discards only its unused candidate", async t => {
  const { orgId, as } = await workspace("Competing activations")
  const organizationId = normalizeDenTypeId("organization", orgId)
  const { db } = await import("../../src/db.js")
  const { InferenceOrgUpstreamProviderKeyTable: keys } = await import("@openwork-ee/den-db/schema")
  const { eq } = await import("@openwork-ee/den-db/drizzle")
  const item = session(await as("POST", checkout, await quote(as, "inference")))
  stripe.complete(item.id)
  const deleted: string[] = []
  let created = 0
  const request = globalThis.fetch
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return request(input, init)
    assert.equal(url.origin, "https://openrouter.ai")
    if (init?.method === "DELETE") {
      deleted.push(url.pathname)
      return Response.json({})
    }
    assert.equal(url.pathname, "/api/v1/keys")
    const hash = ++created === 1 ? "purchase" : "admin"
    if (hash === "purchase") expectStatus(await as("PATCH", "/v1/inference", { enabled: true }))
    return Response.json({ key: `fixture-${randomUUID()}`, data: { hash } })
  })
  assert.deepEqual(expectStatus(await sync(as, item, "claim")), { synced: true, state: "confirmed", claimed: true })
  assert.deepEqual(expectStatus(await sync(as, item, "claim")), { synced: true, state: "confirmed", claimed: false })
  assert.equal(created, 2)
  assert.deepEqual(deleted, ["/api/v1/keys/purchase"])
  const active = await db.$primary.select({ hash: keys.external_key_hash, status: keys.status }).from(keys)
    .where(eq(keys.organization_id, organizationId))
  assert.deepEqual(active, [{ hash: "admin", status: "active" }])
  assert.equal(field(expectStatus(await as("GET", "/v1/inference")), "inference", "enabled"), true)
})

for (const change of ["admin disable", "policy restriction"] as const) {
  test(`Models provisioning discards the unused provider key after ${change} and blocks a late checkout`, async t => {
    const { orgId, as } = await workspace(`Interrupted provisioning ${change}`)
    const organizationId = normalizeDenTypeId("organization", orgId)
    const { hasActiveInferenceUpstream } = await import("../../src/inference.js")
    const { updateOrganizationMetadata } = await import("../../src/organization-metadata.js")
    const item = session(await as("POST", checkout, await quote(as, "inference")))
    stripe.complete(item.id)
    const calls: string[] = []
    const request = globalThis.fetch
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return request(input, init)
      assert.equal(url.origin, "https://openrouter.ai")
      calls.push(`${init?.method} ${url.pathname}`)
      if (init?.method === "DELETE") return Response.json({})
      if (change === "admin disable") expectStatus(await as("PATCH", "/v1/inference", { enabled: false }))
      else await updateOrganizationMetadata(organizationId, metadata => ({ ...metadata, dpaSigned: true }))
      return Response.json({ key: `fixture-${randomUUID()}`, data: { hash: "interrupted" } })
    })
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await sync(as, item, "claim")
      if (response.status === 403) {
        assert.equal(change, "policy restriction")
        assert.equal(field(response.body, "error"), "managed_models_disabled_for_dpa")
      } else assert.deepEqual(expectStatus(response), { synced: false, state: "pending" })
      assert.equal(await hasActiveInferenceUpstream(organizationId), false)
      assert.equal(field(expectStatus(await as("GET", "/v1/inference")), "inference", "enabled"), false)
      const access = expectStatus(await as("GET", "/v1/billing/web?offers=true"))
      assert.equal(field(access, "billing", "stripe", "web", "memberCanChat"), false)
      assert.equal(field(access, "billing", "stripe", "web", "setup"), undefined)
    }
    assert.deepEqual(calls, ["POST /api/v1/keys", "DELETE /api/v1/keys/interrupted"])
  })
}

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
