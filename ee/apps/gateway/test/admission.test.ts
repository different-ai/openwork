import assert from "node:assert/strict"
import { test } from "node:test"
import { Hono } from "hono"
import { createGatewayBearerKey } from "@openwork-ee/utils/gateway-bearer-key"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { GATEWAY_GRANT_HEADER } from "@openwork/types/den/gateway"
import { autoRouterModelId } from "@openwork/types/den/auto-router"
import { cursorModelName, smartRouterToolName } from "@openwork/types/den/gateway-cursor"
import type { SmartSelector } from "../src/auto-router/selector.js"
import type { GatewayAdmissionFacts, GatewayAdmissionPolicy } from "../src/admission.js"
import type { GatewayCredential, GatewayDependencies, GatewayProvider } from "../src/gateway.js"
import type { OrgContextEnv } from "../src/middleware/org-context.js"
import type { GatewayMemberAccessRow } from "../src/provider-access.js"
import type { GatewayRequestLogRow } from "../src/request-log.js"

// env.ts validates at import. All lookups, request logs and upstream calls are local fixtures.
delete process.env.TYPESAFE_API_KEY
process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const { createProviderCatalog, createGatewayModelAlias } = await import("@openwork-ee/gateway-catalog")
const { createMemoryReasoningStore, isJsonObject } = await import("@openwork-ee/gateway-protocols")
const { gatewayAuth } = await import("../src/middleware/gateway-auth.js")
const { gatewayPathPrefix, registerGatewayRoutes } = await import("../src/gateway.js")

const organizationId = createDenTypeId("organization")
const orgMembershipId = createDenTypeId("member")
const gatewayProviderId = createDenTypeId("inferenceProvider")
const accessGrantId = createDenTypeId("inferenceProviderAccess")
const groupId = createDenTypeId("gatewayModelGroup")
const setId = createDenTypeId("gatewayCredentialSet")
const modelId = "claude-opus-5-5"
const now = new Date("2026-10-01T00:00:00Z")
const provider: GatewayProvider = {
  id: gatewayProviderId, organization_id: organizationId, provider_id: "anthropic", status: "active",
  provider_config: { npm: "@ai-sdk/anthropic" }, settings: { privateSetting: "private-setting" },
}
const row = {
  provider: { id: gatewayProviderId, provider_id: "anthropic", name: "Anthropic", litellmKeySource: null },
  grant: { id: accessGrantId, gateway_provider_id: gatewayProviderId, model_group_id: groupId, credential_set_id: setId,
    audience_key: "organization", org_membership_id: null, team_id: null, created_at: now },
  group: { id: groupId, gateway_provider_id: gatewayProviderId, name: "Default", description: null, profile: null,
    status: "active", created_at: now, updated_at: now },
  credentialSet: { id: setId, gateway_provider_id: gatewayProviderId, name: "Default", created_by_org_membership_id: null,
    credential_mode: "org", oauth_client_id: null, oauth_client_secret: "private-client", oauth_tenant_id: null,
    aws_sso: null, status: "active", created_at: now, updated_at: now },
  model: { id: createDenTypeId("inferenceProviderModel"), gateway_provider_id: gatewayProviderId, model_id: modelId,
    name: "Claude Opus", model_config: { id: modelId, name: "Claude Opus", reasoning: true }, created_at: now },
} satisfies GatewayMemberAccessRow
const credential: GatewayCredential = {
  id: createDenTypeId("inferenceProviderCredential"), kind: "api_key", secret: "private-provider-key", expires_at: null, status: "active",
}
const direct = { path: `${gatewayPathPrefix}/${gatewayProviderId}/messages`, model: modelId }
const translated = { path: "/api/v1/cursor/chat/completions", model: cursorModelName({ name: row.model.name, modelId: row.model.id }) }
const headers = { authorization: `Bearer ${createGatewayBearerKey().value}`, "content-type": "application/json", "x-private": "private-header" }

function router(options: Partial<GatewayDependencies> = {}) {
  const api = new Hono<OrgContextEnv>()
  const sent: Request[] = []
  const logs: GatewayRequestLogRow[] = []
  let credentialReads = 0
  const gatewayKeyId = createDenTypeId("gatewayApiKey")
  api.use("*", gatewayAuth({ findActiveGatewayKey: async () => ({
    source: "api_key", id: gatewayKeyId, organization_id: organizationId, org_membership_id: orgMembershipId, lastUsedAt: null,
  }) }))
  registerGatewayRoutes(api, {
    loadGatewayProvider: async () => provider,
    loadGatewayAccess: async () => [row],
    loadMemberGatewayAccess: async () => [row],
    loadProviderCredential: async () => { credentialReads++; return credential },
    catalog: createProviderCatalog({ anthropic: { npm: "@ai-sdk/anthropic", env: [] } }),
    autoRouterReasoning: createMemoryReasoningStore(),
    autoRouterRoutingConfigured: false,
    checkUsage: async () => null,
    insertRequestLog: async () => {},
    updateRequestLog: async (log) => { logs.push(log); return true },
    reporter: { request: () => {}, handledError: () => {} },
    fetch: async (input, init) => {
      const request = new Request(input, init)
      sent.push(request)
      const body: unknown = await request.clone().json()
      if (isJsonObject(body) && body.max_tokens === 32_000) {
        return Response.json({ error: { message: "max_tokens: 32000 > 8192, which is the maximum allowed number of output tokens for this model" } }, { status: 400 })
      }
      return Response.json({ id: "msg_1", type: "message", role: "assistant", model: modelId, content: [{ type: "text", text: "OK" }],
        stop_reason: "end_turn", usage: { input_tokens: 12, output_tokens: 1 } })
    },
    ...options,
  })
  const send = (route = direct, extra: Record<string, unknown> = {}, init: RequestInit = {}) => api.request(route.path, {
    method: "POST", headers,
    body: JSON.stringify({ model: route.model, messages: [{ role: "user", content: "private-prompt" }], max_tokens: 256, ...extra }),
    ...init,
  })
  return { api, send, sent, logs, get credentialReads() { return credentialReads } }
}

function policy(evaluate: GatewayAdmissionPolicy["evaluate"]): GatewayAdmissionPolicy {
  return { id: "fixture", version: 1, evaluate }
}

async function expectError(response: Response, status: number, code: string) {
  assert.equal(response.status, status)
  const body: unknown = await response.json()
  assert.ok(isJsonObject(body) && isJsonObject(body.error))
  assert.equal(body.error.code, code)
  assert.doesNotMatch(JSON.stringify(body), /private-/)
}

test("direct and translated calls expose only frozen, resolved metadata and pass through normal authentication", async () => {
  const seen: GatewayAdmissionFacts[] = []
  const app = router({ admissionPolicies: [policy((facts) => { seen.push(facts); return "pass" })] })
  const native = await app.send(direct, { metadata: { note: "private-metadata" } })
  const chat = await app.send(translated)
  assert.equal(native.status, 200)
  assert.equal(chat.status, 200)
  assert.match(await native.text(), /"type":"message"/)
  assert.match(await chat.text(), /"object":"chat.completion"/)
  const expected = { organizationId, orgMembershipId, gatewayProviderId, providerId: "anthropic", modelId,
    accessGrantId, protocol: "anthropic_messages", stream: false, retry: false }
  assert.deepEqual(seen, [expected, expected])
  assert.ok(seen.every(Object.isFrozen))
  assert.equal(app.sent.length, 2)
  for (const request of app.sent) {
    assert.equal(request.url, "https://api.anthropic.com/v1/messages")
    assert.equal(request.headers.get("x-api-key"), credential.secret)
    assert.equal(request.headers.has("authorization"), false)
    const body: unknown = await request.json()
    assert.ok(isJsonObject(body))
    assert.equal(body.model, modelId)
  }
})

const denied = "openwork_gateway_admission_denied"
const refusals: { name: string; code: string; evaluate: GatewayAdmissionPolicy["evaluate"] }[] = [
  { name: "ask", code: "openwork_gateway_approval_required", evaluate: () => "ask" },
  { name: "deny", code: denied, evaluate: () => "deny" },
  { name: "policy failure", code: denied, evaluate: async () => { throw new Error("private-exception") } },
]
for (const { name, code, evaluate } of refusals) {
  test(`${name} blocks direct and translated streams before credential lookup or dispatch`, async () => {
    const app = router({ admissionPolicies: [policy(evaluate)] })
    for (const route of [direct, translated]) {
      const response = await app.send(route, { stream: true })
      await expectError(response, 403, code)
      assert.equal(response.headers.get("x-openwork-error-code"), code)
      assert.ok(response.headers.get("x-openwork-request-id"))
    }
    assert.equal(app.credentialReads, 0)
    assert.equal(app.sent.length, 0)
    assert.deepEqual(app.logs.map(log => [log.outcome, log.error_code, log.gateway_provider_credential_id]),
      [["rejected", code, null], ["rejected", code, null]])
  })
}

test("a pass cannot grant access or override a host denial", async () => {
  let calls = 0
  const admissionPolicies = [policy(() => { calls++; return "pass" })]
  const app = router({ admissionPolicies })
  await expectError(await app.send(direct, {}, { headers: {} }), 401, "missing_api_key")
  await expectError(await app.send(direct, { model: "unlisted" }), 403, "model_access_denied")
  await expectError(await app.send(direct, {}, { headers: { ...headers, [GATEWAY_GRANT_HEADER]: "invalid" } }), 403, "invalid_gateway_selection")
  const missing = router({ admissionPolicies, loadGatewayProvider: async () => null })
  await expectError(await missing.send(), 404, "provider_not_found")
  assert.equal(calls, 0)
  assert.equal(app.credentialReads, 0)
  assert.equal(app.sent.length, 0)

  const limited = router({ admissionPolicies, checkUsage: async () => Response.json({ error: { code: "budget" } }, { status: 429 }) })
  await expectError(await limited.send(translated), 429, "budget")
  assert.equal(limited.sent.length, 0)
  let reads = 0
  const revoked = router({ admissionPolicies, loadGatewayAccess: async () => ++reads === 1 ? [row] : [] })
  await expectError(await revoked.send(), 403, "gateway_selection_revoked")
  assert.equal(revoked.sent.length, 0)
  assert.equal(calls, 2)
})

test("registration snapshots policies per instance and leaves model listing alone", async () => {
  const policies = [policy(() => "deny")]
  const blocked = router({ admissionPolicies: policies })
  policies.length = 0
  const normal = router()
  assert.equal((await blocked.api.request(`${gatewayPathPrefix}/${gatewayProviderId}/models`, { headers })).status, 200)
  await expectError(await blocked.send(translated), 403, denied)
  assert.equal(blocked.sent.length, 0)
  const response = await normal.send(translated)
  assert.equal(response.status, 200)
  assert.match(await response.text(), /"object":"chat.completion"/)
  assert.equal(normal.sent.length, 1)
})

test("a provider refusal cannot trigger a second credentialed send without fresh admission", async () => {
  const attempts: boolean[] = []
  const app = router({ admissionPolicies: [policy(({ retry }) => {
    attempts.push(retry)
    return retry ? "deny" : "pass"
  })] })
  await expectError(await app.send(translated, { max_tokens: 32_000 }), 403, denied)
  assert.deepEqual(attempts, [false, true])
  assert.equal(app.sent.length, 1)
  assert.equal(app.sent[0]?.headers.get("x-api-key"), credential.secret)
  assert.deepEqual(app.logs.map(log => log.error_code), [denied])

  const normal = router()
  const response = await normal.send(translated, { max_tokens: 32_000 })
  assert.equal(response.status, 200)
  await response.text()
  assert.equal(normal.sent.length, 2)
  const retried: unknown = await normal.sent[1]?.json()
  assert.ok(isJsonObject(retried))
  assert.equal(retried.max_tokens, 8192)
})

test("a pass on retry cannot outlive a revoked grant", async () => {
  let revoked = false
  const app = router({
    admissionPolicies: [policy(({ retry }) => { if (retry) revoked = true; return "pass" })],
    loadGatewayAccess: async () => revoked ? [] : [row],
  })
  await expectError(await app.send(direct, { max_tokens: 32_000 }), 403, "gateway_selection_revoked")
  assert.equal(app.sent.length, 1)
})

test("client cancellation during admission stops the policy and never reads a credential", async () => {
  const controller = new AbortController()
  let cancelled = false
  const app = router({ admissionPolicies: [policy((_, signal) => {
    signal.addEventListener("abort", () => { cancelled = true })
    controller.abort()
    return "pass"
  })] })
  await expectError(await app.send(translated, {}, { signal: controller.signal }), 502, "request_cancelled")
  assert.ok(cancelled)
  assert.equal(app.credentialReads, 0)
  assert.equal(app.sent.length, 0)
})

const modelRefusal = "openwork_gateway_model_denied"
const alias = createGatewayModelAlias({ modelGroupId: groupId, credentialSetId: setId, gatewayProviderModelId: row.model.id })
const listings = [`${gatewayPathPrefix}/${gatewayProviderId}/models`, "/api/v1/models", "/api/v1/cursor/models",
  "/api/v1/claude-code/v1/models", "/api/v1/codex/models"]

test("the same model restriction governs five listings, the raw model, a previously copied alias and translated calls", async () => {
  let allowed = true
  const facts: unknown[] = []
  const app = router({
    modelAccessPolicies: [{ id: "model", version: 1, evaluate(input) {
      facts.push(input)
      return allowed ? "pass" : "deny"
    } }],
  })
  for (const path of listings) {
    const response = await app.api.request(path, { headers })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal((body.data ?? body.models).length, 1, path)
  }
  allowed = false
  for (const path of listings) {
    const response = await app.api.request(path, { headers })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("cache-control"), "no-store")
    const body = await response.json()
    assert.deepEqual(body.data ?? body.models, [], path)
  }
  for (const route of [direct, { ...direct, model: alias }, translated]) {
    await expectError(await app.send(route), 403, modelRefusal)
  }
  assert.equal(app.credentialReads, 0)
  assert.equal(app.sent.length, 0)
  assert.deepEqual(app.logs.map(log => log.error_code), Array(3).fill(modelRefusal))
  for (const entry of facts) {
    assert.ok(Object.isFrozen(entry))
    assert.deepEqual(entry, { organizationId, orgMembershipId, gatewayProviderId, keySource: "api_key", modelId })
  }
  allowed = true
  assert.equal((await app.send({ ...direct, model: alias })).status, 200)
  assert.equal(app.sent.length, 1)
})

test("a blocked model cannot populate a Smart router or send a prompt to its classifier", async () => {
  const smart = { id: createDenTypeId("autoRouter"), name: "Writing",
    models: [{ id: "one", providerId: gatewayProviderId, modelId, tasks: ["Writing"] }] }
  let classifications = 0
  const app = router({
    autoRouterRoutingConfigured: true,
    loadMemberAutoRouters: async () => [smart],
    loadAutoRouterConfig: async () => smart,
    askJev: async () => { classifications++; return { tasks: new Map(), thinking: null, model: null } },
    modelAccessPolicies: [{ version: 1, id: "hidden", evaluate: () => "ask" }],
  })
  const listed = await app.api.request("/api/v1/models", { headers })
  assert.deepEqual((await listed.json()).data, [])
  const response = await app.send({ path: "/api/v1/chat/completions", model: autoRouterModelId(smart.id) })
  assert.equal(response.status, 403)
  assert.equal(classifications, 0)
  assert.equal(app.credentialReads, 0)
  assert.equal(app.sent.length, 0)
})

test("late model changes stop the first dispatch or the output-cap retry even without an admission rule", async () => {
  for (const stopAt of [2, 3]) {
    let calls = 0
    const app = router({
      modelAccessPolicies: [{ id: "closed", version: 1, evaluate: () => ++calls >= stopAt ? "deny" : "pass" }],
    })
    await expectError(await app.send(direct, { max_tokens: 32_000 }), 403, modelRefusal)
    assert.equal(app.sent.length, stopAt - 2)
    assert.deepEqual(app.logs.map(log => log.error_code), [modelRefusal])
  }
})

test("model decisions are scoped, de-duplicate grants, and fail closed on errors or stale access", async () => {
  const other = { ...row, model: { ...row.model, id: createDenTypeId("inferenceProviderModel"), model_id: "other", name: "Other" } }
  const seen: string[] = []
  const app = router({
    loadMemberGatewayAccess: async () => [row, other, row],
    modelAccessPolicies: [{ version: 1, id: "subset", evaluate: facts => {
      seen.push(facts.modelId)
      if (facts.modelId === modelId) throw new Error("private-error")
      return "pass"
    } }],
  })
  const result = await app.api.request("/api/v1/models", { headers })
  const models = (await result.json()).data
  assert.equal(models.length, 1)
  assert.equal(models[0].openwork.upstream_model_id, "other")
  assert.deepEqual(seen, [modelId, "other"])
  await expectError(await app.send(), 403, modelRefusal)
  const revoked = router({
    loadGatewayAccess: async (_, consistency) => consistency === "primary" ? [] : [row],
    modelAccessPolicies: [{ version: 1, id: "observe", evaluate: () => "pass" }],
  })
  await expectError(await revoked.send(), 403, "gateway_selection_revoked")
  assert.equal(revoked.sent.length, 0)
})

test("one catalog deadline cancels outstanding decisions and never publishes a partial list", async () => {
  const other = { ...row, model: { ...row.model, id: createDenTypeId("inferenceProviderModel"), model_id: "slow" } }
  let aborted = false
  const app = router({
    loadMemberGatewayAccess: async () => [row, other],
    modelAccessPolicies: [{ version: 1, id: "slow", evaluate: (facts, signal) => {
      if (facts.modelId === modelId) return "pass"
      return new Promise<"pass">(resolve => {
        signal.addEventListener("abort", () => { aborted = true; resolve("pass") }, { once: true })
      })
    } }],
  })
  const listed = await app.api.request("/api/v1/models", { headers })
  assert.equal(aborted, true)
  assert.deepEqual((await listed.json()).data, [])
  assert.equal(app.credentialReads, 0)
})

const localRouter = { id: createDenTypeId("autoRouter"), name: "Writing",
  models: [{ id: "standard", providerId: gatewayProviderId, modelId, tasks: ["private-topic"] },
    { id: "small", providerId: gatewayProviderId, modelId: "small-model", tasks: [] }] }
const small = { ...row, model: { ...row.model, id: createDenTypeId("inferenceProviderModel"), model_id: "small-model", name: "Small" } }
const smartRequest = { path: "/api/v1/chat/completions", model: autoRouterModelId(localRouter.id) }
const localSelector: SmartSelector = { version: 1, organizationId, routerId: localRouter.id, revision: "one", select: () => "small" }
function localApp(select: SmartSelector["select"], options: Partial<GatewayDependencies> = {}) {
  let classified = 0
  const app = router({
    autoRouterRoutingConfigured: true,
    smartSelectors: [{ ...localSelector, select }],
    loadMemberAutoRouters: async () => [localRouter],
    loadAutoRouterConfig: async () => localRouter,
    loadMemberGatewayAccess: async () => [row, small],
    loadGatewayAccess: async () => [row, small],
    askJev: async () => { classified++; return null },
    ...options,
  })
  return { ...app, reads: () => app.credentialReads, classifications: () => classified }
}

test("local Smart selects an authorized non-first model and pins tool continuations without prompt or classifier access", async () => {
  const seen: Parameters<SmartSelector["select"]>[0][] = []
  const app = localApp(facts => { seen.push(facts); return "small" })
  const first = await app.send(smartRequest, { tools: [{ type: "function", function: { name: "private-tool" } }] })
  assert.equal(first.status, 200)
  assert.equal(first.headers.get("x-openwork-auto-reason"), "extension")
  assert.equal(first.headers.get("x-openwork-auto-model"), "small-model")
  const continued = await app.send(smartRequest, { messages: [{ role: "user", content: "private-prompt" }, { role: "assistant", content: "partial" }] })
  assert.equal(continued.status, 200)
  assert.equal(continued.headers.get("x-openwork-auto-reason"), "turn")
  assert.equal(app.classifications(), 0)
  assert.deepEqual(seen, [{ promptLength: 14, hasTools: true, stream: false, candidates: [
    { routeId: "standard", inferenceProviderId: gatewayProviderId, modelId },
    { routeId: "small", inferenceProviderId: gatewayProviderId, modelId: "small-model" },
  ] }])
  assert.ok(seen.every(facts => Object.isFrozen(facts) && Object.isFrozen(facts.candidates) && facts.candidates.every(Object.isFrozen)))
  assert.equal(app.sent.length, 2)
  for (const sent of app.sent) {
    assert.equal((await sent.json()).model, "small-model")
    assert.equal(sent.headers.get("x-api-key"), credential.secret)
  }
})

test("only the bound existing Smart router can run without a default classifier; explicit disable and unrelated organizations stay off", async () => {
  const other = { ...localRouter, name: "Elsewhere", id: createDenTypeId("autoRouter") }
  const name = smartRouterToolName({ routerName: localRouter.name, routerId: localRouter.id })
  const paths = ["/api/v1/models", "/api/v1/cursor/models", "/api/v1/claude-code/v1/models", "/api/v1/codex/models"]
  for (const mode of ["matched", "disabled", "foreign"]) {
    const app = localApp(localSelector.select, {
      autoRouterRoutingConfigured: mode === "disabled" ? false : undefined,
      loadMemberAutoRouters: async () => [localRouter, other],
      smartSelectors: [{ ...localSelector, organizationId: mode === "foreign" ? createDenTypeId("organization") : organizationId }],
    })
    for (const path of paths) {
      const body = await (await app.api.request(path, { headers })).text()
      assert.equal(body.includes(path === paths[0] ? smartRequest.model : name), mode === "matched", path)
      assert.equal(body.includes("Elsewhere"), false)
      assert.equal(body.includes(smartRouterToolName({ routerName: other.name, routerId: other.id })), false)
    }
    assert.equal((await app.send(smartRequest)).status, mode === "matched" ? 200 : 404)
    assert.equal((await app.send({ ...translated, model: name })).status, mode === "matched" ? 200 : 404)
    assert.equal((await app.send({ ...smartRequest, model: autoRouterModelId(other.id) })).status, 404)
    assert.equal(app.sent.length, mode === "matched" ? 2 : 0)
    assert.equal(app.classifications(), 0)
  }
})

test("invalid, failed, timed out or cancelled Smart selectors never fall through to Jev or a provider", async () => {
  let expired = false
  const stop = new AbortController()
  const choices: SmartSelector["select"][] = [() => "unknown", () => null, () => { throw new Error("private-error") },
    (_, signal) => new Promise(resolve => signal.addEventListener("abort", () => { expired = true; resolve("standard") })),
    () => { stop.abort(); return "small" }]
  for (const select of choices) {
    const app = localApp(select)
    const res = await app.send(smartRequest, {}, { signal: stop.signal })
    await expectError(res, 503, "auto_router_no_decision")
    assert.equal(app.classifications(), 0)
    assert.equal(app.reads(), 0)
    assert.equal(app.sent.length, 0)
  }
  assert.equal(expired, true)
  assert.throws(() => router({ smartSelectors: [localSelector, localSelector] }), /Duplicate/)
  assert.throws(() => router({ smartSelectors: [{ ...localSelector, revision: "" }] }), /Invalid/)
})

test("Smart selectors cannot restore a hidden model, switch a continuation or route after assignment revocation", async () => {
  const visible: string[] = []
  const blocked = localApp(({ candidates }) => { visible.push(...candidates.map(c => c.routeId)); return "small" }, {
    modelAccessPolicies: [{ version: 1, id: "no-small", evaluate: f => f.modelId === "small-model" ? "deny" : "pass" }],
  })
  await expectError(await blocked.send(smartRequest), 503, "auto_router_no_decision")
  assert.deepEqual(visible, ["standard"])
  assert.equal(blocked.reads(), 0)
  const missing = localApp(localSelector.select)
  await expectError(await missing.send(smartRequest, { messages: [{ role: "assistant", content: "partial" }] }), 503, "auto_router_no_decision")
  assert.equal(missing.sent.length, 0)
  const denied = localApp(localSelector.select, { admissionPolicies: [policy(() => "deny")] })
  assert.equal((await denied.send(smartRequest)).status, 403)
  assert.equal(denied.reads(), 0)
  for (const at of [2, 3, 4]) {
    let checks = 0
    const app = localApp(localSelector.select, { loadAutoRouterConfig: async input => {
      assert.equal(input.consistency, "primary")
      return ++checks < at ? localRouter : null
    } })
    assert.equal((await app.send(smartRequest, { max_tokens: 32_000 })).status, 403)
    assert.equal(app.sent.length, at === 4 ? 1 : 0)
    if (at === 2) assert.equal(app.reads(), 0)
  }
})
