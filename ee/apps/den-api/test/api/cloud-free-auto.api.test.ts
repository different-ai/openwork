import assert from "node:assert/strict"
import { test } from "node:test"
import { Hono } from "hono"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, InferenceFreeUsageBucketTable as Bucket } from "@openwork-ee/den-db/schema"
import { freeInferenceDigest } from "@openwork-ee/utils/free-inference-digest"
import { createGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { CLOUD_CHAT_FREE_GRANT_HEADER, MEMBER_FREE_RESPONSES_PATH } from "@openwork/free-auto"
import { freeInferenceWindow, INFERENCE_FREE_MODEL_ID } from "@openwork/types/den/inference"
import { CLOUD_FREE_MODEL_ID } from "../../src/remote-sessions/cloud-free-id.js"
import { bootDen, field, summary } from "./harness.js"

test("an eligible Web member without providers can use Free Auto through the authenticated Cloud callback", async t => {
  const alias = createGatewayModelAlias({ modelGroupId: createDenTypeId("gatewayModelGroup"), gatewayProviderModelId: createDenTypeId("inferenceProviderModel"), credentialSetId: createDenTypeId("gatewayCredentialSet") })
  const service = "cloud-test-service"
  const settings = {
    INFERENCE_FREE_ENABLED: "true", INFERENCE_FREE_OPENAI_API_KEY: "fixture-only",
    ANONYMOUS_ACCOUNTING_IDENTITY_KEY: "fixture-accounting-identity-key-000000",
    WORKBOT_FREE_GRANT_SECRET: "fixture-hosted-grant-key-0000000000000000",
  }
  const den = await bootDen({ env: { ...settings, DEN_DEPLOYMENT: "cloud", GATEWAY_ENABLED: "true",
    GATEWAY_PUBLIC_BASE_URL: "https://gateway.example.test", GATEWAY_PROXY_BASE_URL: "https://gateway.example.test",
    OPENWORK_CHAT_DEN_TOKEN: service, OPENWORK_CHAT_MODEL_ID: alias } })
  t.after(() => den.close())
  const { db } = await import("../../src/db.js")
  const { orgId, owner } = await den.createOrg(await den.signUp("Chat member"), "Empty workspace")
  const verify = (emailVerified: boolean) => db.update(AuthUserTable).set({ emailVerified }).where(eq(AuthUserTable.id, normalizeDenTypeId("user", owner.userId)))
  await verify(true)
  assert.equal((await den.setFeature(orgId, "cloudChats", true)).status, 200)
  const web = (enabled: boolean) => den.asPlatformAdmin("PUT", `/v1/admin/organizations/${orgId}/openwork-web-access`, { enabled, reason: "Cloud chat fixture" })
  assert.equal((await web(true)).status, 200)
  const composer = () => den.request(owner.token, "GET", "/v1/cloud/chats/composer", { orgId })
  const options = await composer()
  assert.equal(options.status, 200, summary(options))
  assert.equal(field(options.body, "modelId"), CLOUD_FREE_MODEL_ID)
  assert.deepEqual(field(options.body, "models"), [{ id: CLOUD_FREE_MODEL_ID, name: "Free Auto", provider: "OpenWork", protocol: "openai-responses", variants: [] }])

  const { readAutoConfig } = await import("../../../gateway/src/free/shared/config.js")
  const { createFreeMemberHandler } = await import("../../../gateway/src/free/member/handler.js")
  const { createFreeAllowanceStore } = await import("../../../gateway/src/free/shared/allowance.js")
  const { findMemberFreePrincipal, readFreePrincipalDefaultPinned } = await import("../../../gateway/src/free/shared/principal.js")
  const { inferenceAuth } = await import("../../../gateway/src/middleware/inference-auth.js")
  const { findActiveInferenceKey } = await import("../../../gateway/src/keys.js")
  const { client } = await import("../../../gateway/src/db.js")
  t.after(async () => { if ("end" in client) await client.end() })
  const config = readAutoConfig(settings)
  let calls = 0
  const store = createFreeAllowanceStore(config, "member", db)
  const handler = createFreeMemberHandler({ config, store,
    requireDesktop: () => true, findMember: key => findMemberFreePrincipal(key, db),
    defaultPinned: principal => readFreePrincipalDefaultPinned(principal, db), fetch: async () => {
      calls++
      return Response.json({ id: "resp_fixture", object: "response", model: config.upstreamModel, status: "completed", output: [], usage: { input_tokens: 3, output_tokens: 2 } })
    } })
  const gateway = new Hono()
  gateway.post(MEMBER_FREE_RESPONSES_PATH, inferenceAuth({ findActiveInferenceKey }), c => {
    const auth = c.get("inference")
    assert.equal(auth.kind, "models")
    return handler(c, auth.key)
  })
  t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
    assert.equal(new URL(url).pathname, MEMBER_FREE_RESPONSES_PATH)
    assert.equal(JSON.parse(String(init.body)).model, INFERENCE_FREE_MODEL_ID)
    assert.ok(new Headers(init.headers).has(CLOUD_CHAT_FREE_GRANT_HEADER))
    return gateway.request(url, init)
  })
  const send = () => den.app.request("/v1/internal/cloud-chats/responses", { method: "POST",
    headers: { authorization: `Bearer ${service}`, "x-openwork-chat-owner": `${orgId}:${owner.userId}`, "content-type": "application/json" },
    body: JSON.stringify({ model: CLOUD_FREE_MODEL_ID, input: "hello" }) })
  const reply = await send()
  assert.equal(reply.status, 200, await reply.clone().text())
  assert.equal(reply.headers.has(CLOUD_CHAT_FREE_GRANT_HEADER), false)
  assert.equal((await reply.json()).status, "completed")
  const denied = t.mock.method(store, "admit", async () => ({ ok: false, code: "anonymous_limit_exceeded" }))
  const limit = await send()
  assert.equal(limit.status, 429)
  assert.equal(limit.headers.get("x-openwork-error-code"), "free_allowance_exhausted")
  assert.equal(limit.headers.get("x-openwork-usage-state"), "blocked")
  assert.equal(limit.headers.get("x-should-retry"), "false")
  assert.equal((await limit.json()).error.code, "free_allowance_exhausted")
  const { env } = await import("../../src/env.js")
  const identity = freeInferenceDigest("member", owner.userId)
  const { start, end } = freeInferenceWindow(new Date())
  await db.insert(Bucket).values({
    id: freeInferenceDigest("free", ["usage", "member", identity, "weekly", start.toISOString()].join(":")),
    identity_hash: identity, window_start_at: start, window_end_at: end,
    limit_amount: env.inferenceFree.weeklyLimitAmount, used_amount: env.inferenceFree.weeklyLimitAmount,
  }).onDuplicateKeyUpdate({ set: { used_amount: env.inferenceFree.weeklyLimitAmount } })
  assert.equal(field((await composer()).body, "modelId"), CLOUD_FREE_MODEL_ID)
  const preflight = await send()
  assert.equal(preflight.status, 429)
  assert.equal(preflight.headers.get("x-openwork-limit-reset-at"), end.toISOString())
  assert.equal(preflight.headers.get("x-should-retry"), "false")
  assert.equal((await preflight.json()).error.code, "free_allowance_exhausted")
  assert.equal(denied.mock.callCount(), 1, "an exhausted personal allowance must stop before gateway dispatch")
  await verify(false)
  assert.equal((await composer()).status, 409)
  assert.equal((await send()).status, 403)
  await verify(true)
  assert.equal((await web(false)).status, 200)
  assert.equal((await send()).status, 403)
  assert.equal(calls, 1)
  assert.equal((await den.setFeature(orgId, "chatModelDefaults", true)).status, 200)
  const member = den.as(owner, orgId)
  const model = { providerId: "openwork", modelId: CLOUD_FREE_MODEL_ID }
  const saved = await member("PUT", "/v1/me/chat-model", { model })
  assert.equal(saved.status, 200, summary(saved))
  const desktop = await member("GET", "/v1/me/desktop-config")
  assert.deepEqual(field(desktop.body, "defaultModel"), { providerID: "openwork", modelID: CLOUD_FREE_MODEL_ID, source: "personal" })
  assert.equal((await composer()).status, 403)
  assert.equal((await web(true)).status, 200)
  const restored = await composer()
  assert.equal(field(restored.body, "modelId"), CLOUD_FREE_MODEL_ID)
  assert.equal(field(restored.body, "start", "source"), "personal")
  assert.equal((await send()).status, 429, "saving the default must not reset the exhausted allowance")
  assert.equal(denied.mock.callCount(), 1)
  assert.equal(calls, 1)
})
