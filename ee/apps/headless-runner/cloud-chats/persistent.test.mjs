import assert from "node:assert/strict"
import test from "node:test"
import { loadModelCatalog, modelOptions } from "./model.mjs"
import { behaviorGrants, persistentGrant, publicVariants } from "./persistent.mjs"

const env = { OPENWORK_CHAT_CATALOG: "1", OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:8789", OPENWORK_CHAT_CELL_DIGEST: "fixture" }
const callback = env.OPENWORK_CHAT_DEN_URL + "/v1/internal/cloud-chats"
const owner = "org_test:usr_test"
const providerID = "openwork-responses"
const id = "gwm_" + ["1", "2", "3"].map(n => n.repeat(26)).join("_")
const gatewayProviderId = "ipr_" + "1".repeat(26)
const pin = "fixture:2:" + "b".repeat(64)
const variant = "ow_persist_" + "b".repeat(24)
const grant = { pin, variant }
const model = { id, name: "Fixture", provider: "openai", protocol: "openai-responses", gatewayProviderId, persistent: grant }
const catalog = { modelId: id, models: [model] }

test("custom model behaviors match native effort values and cap-only choices need no reasoning support", () => {
  const plan = { id: "brief", label: "Brief", protocol: "openai.responses", maxOutputTokens: 128 }
  const capped = { pin, variant: "ow_behavior_" + "c".repeat(24), behaviorId: plan.id, label: plan.label, plan }
  const low = { ...capped, variant: "ow_behavior_" + "d".repeat(24), plan: { ...plan, effort: "low" } }
  const selected = { ...model, behaviors: [capped, low] }
  assert.deepEqual(behaviorGrants({ ...selected, variants: [{ id: "low", effort: "high" }] }), [capped])
  assert.deepEqual(behaviorGrants({ ...selected, variants: [{ id: "quick", effort: "low" }] }), [capped, low])
  const plain = { ...selected, capabilities: { reasoning: false } }
  assert.deepEqual(behaviorGrants(plain), [capped])
  assert.equal(persistentGrant(plain), undefined)
})

test("an explicit catalog grant must identify a compatible Gateway alias and approved release", async t => {
  let data = model
  t.mock.method(globalThis, "fetch", async () => Response.json({ modelId: data.id, models: [data] }))
  for (const change of [
    { id: "gpt-6.3-astra" }, { id: "gwm_alias" }, { protocol: "openai" }, { protocol: "anthropic" }, { gatewayProviderId: undefined },
    { provider: undefined }, { provider: "unsupported" }, { capabilities: { tools: false } }, { capabilities: { reasoning: false } }, { persistent: { pin } }, { persistent: null },
    { persistent: { ...grant, pin: "unapproved" } }, { persistent: { ...grant, pin: pin.replace(":2:", ":4294967296:") } },
    { persistent: { ...grant, variant: "high" } }, { variants: [{ id: variant, effort: "high" }] },
  ]) {
    data = { ...model, ...change }
    assert.equal(persistentGrant(data), undefined)
    const loaded = await loadModelCatalog(env, owner)
    assert.equal(loaded.models[0].id, data.id)
    assert.equal(loaded.models[0].persistent, undefined)
  }
  data = { ...model, persistent: { ...grant, endpoint: "https://untrusted.invalid", token: "untrusted" } }
  assert.deepEqual(await loadModelCatalog(env, owner), catalog)
})

test("a marker in native model settings cannot manufacture a Persistent grant", () => {
  const ordinary = { id: "high", settings: { reasoningEffort: "high" } }
  const selected = { id, providerID, enabled: true, variants: [ordinary, { id: variant, settings: { openworkPersistent: pin } }] }
  const route = { modelID: id, providerID, ...grant }
  for (const routes of [[], undefined, [{ ...route, providerID: "openwork" }], [{ ...route, modelID: "other" }]]) {
    const entry = structuredClone(selected)
    publicVariants(entry, routes)
    assert.deepEqual(entry.variants, [ordinary])
  }
  for (const variants of [[ordinary, { id: variant, disabled: true }], [ordinary, { id: variant }, { id: variant }]]) {
    const entry = { ...selected, variants }
    publicVariants(entry, [route])
    assert.deepEqual(entry.variants, [ordinary])
  }
  const entry = { ...selected, variants: [ordinary, { id: variant, settings: {} }] }
  publicVariants(entry, [route])
  assert.deepEqual(entry, selected)
})

test("the hosted transport binds session, endpoint, model, owner and release on each authenticated request", async t => {
  const target = env.OPENWORK_CHAT_DEN_URL + "/gateway/api/v1/providers/" + gatewayProviderId + "/responses"
  const endpoint = callback + "/responses"
  const sessionID = "ses_test"
  let live = catalog
  let upstream
  const token = "ow_gw_cc_fixture"
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers["x-openwork-chat-owner"] ?? init.headers.get("x-openwork-chat-owner"), owner)
    if (url === callback + "/catalog") return live ? Response.json(live) : new Response(null, { status: 503 })
    if (url === callback + "/gateway-token") return Response.json({ token, expiresAt: Date.now() + 120_000 })
    assert.equal(url, target)
    assert.equal(init.headers.get("authorization"), "Bearer " + token)
    assert.equal(init.headers.get("x-openwork-persistent"), pin)
    upstream = init
    return Response.json({})
  })
  const { fetch, persistent } = modelOptions(env, owner, catalog)
  const headers = { "x-opencode-session-id": sessionID, "x-openwork-persistent": pin }
  const body = { model: id, reasoning: { experimental: { persistent: { deadline: "24h" } } }, store: false, tools: [{ type: "clock" }] }
  const send = (fields = {}, meta = {}) => fetch(endpoint, {
    method: "POST", headers: { ...headers, ...meta }, body: JSON.stringify({ ...body, ...fields }),
  })
  const denied = async (...args) => assert.equal((await send(...args)).status, 403)
  await denied()
  let reloads = 0
  persistent.attach(async () => { reloads++ })
  await Promise.all([persistent.refresh(), persistent.refresh()])
  assert.equal(reloads, 1)
  const [route] = persistent.routes
  await denied()
  const controller = new AbortController()
  assert.ok(await persistent.authorize(route, controller.signal, sessionID))
  await denied({ store: true })
  await denied({ tools: [] })
  await denied({ reasoning: { ...body.reasoning, effort: "high" } })
  await denied({}, { "x-opencode-session-id": "ses_other" })
  await denied({}, { "x-openwork-persistent": pin.replace(":2:", ":3:") })
  assert.equal(upstream, undefined)
  assert.equal((await send()).status, 200)
  assert.equal(upstream.signal.aborted, false)
  live = { ...catalog, models: [{ ...model, gatewayProviderId: "ipr_" + "2".repeat(26) }] }
  assert.equal(await persistent.authorize(route, controller.signal, sessionID), false)
  await persistent.refresh()
  assert.equal(upstream.signal.aborted, true)
  await denied()
  live = catalog
  await persistent.refresh()
  assert.equal(await persistent.authorize(route, controller.signal, sessionID), false)
  controller.abort()
  const replacement = new AbortController()
  assert.ok(await persistent.authorize(route, replacement.signal, sessionID))
  live = null
  assert.equal(await persistent.authorize(route, replacement.signal, sessionID), false)
  await persistent.refresh()
  assert.deepEqual(persistent.routes, [])
  await denied()
  replacement.abort()
})
