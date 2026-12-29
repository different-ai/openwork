import assert from "node:assert/strict"
import { test } from "node:test"
import { Hono } from "hono"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { createGatewayModelAlias, createProviderCatalog } from "@openwork-ee/gateway-catalog"
import { INFERENCE_FREE_MODEL_ID } from "@openwork/types/den/inference"
import { GATEWAY_GRANT_HEADER } from "@openwork/types/den/gateway"
import type { GatewayProvider } from "../src/gateway.js"
import type { InferenceAuthVariables } from "../src/middleware/inference-auth.js"
import type { OrganizationVariables } from "../src/middleware/org-context.js"
import type { GatewayAccessRow } from "../src/provider-access.js"
import type { GatewayRequestLogRow } from "../src/request-log.js"
import type { CheckGatewayUsage } from "../src/usage-limits.js"
import { persistentHeader, persistentRevoked, type PersistentAuthorization } from "../src/persistent-responses.js"

process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const { registerGatewayRoutes, gatewayPathPrefix } = await import("../src/gateway.js")
const { prepareFreeRequest } = await import("../src/free/shared/request.js")
const organizationId = createDenTypeId("organization")
const orgMembershipId = createDenTypeId("member")
const gatewayProviderId = createDenTypeId("inferenceProvider")
const modelGroupId = createDenTypeId("gatewayModelGroup")
const credentialSetId = createDenTypeId("gatewayCredentialSet")
const credentialId = createDenTypeId("inferenceProviderCredential")
const gatewayProviderModelId = createDenTypeId("inferenceProviderModel")
const grantId = createDenTypeId("inferenceProviderAccess")
const alias = createGatewayModelAlias({ modelGroupId, credentialSetId, gatewayProviderModelId })
const modelId = "gpt-6.3-astra"
const endpoint = "https://api.openai.com/v1/responses"
const path = `${gatewayPathPrefix}/${gatewayProviderId}/`
const stamp = new Date("2026-12-07T14:20:00Z")
const pin = { id: "persistent", revision: 3, digest: "a".repeat(64) }
const header = `${pin.id}:${pin.revision}:${pin.digest}`
const expected = { organizationId, orgMembershipId, gatewayProviderId, modelGroupId, credentialSetId, grantId, modelId, endpoint, pin }
const tool = { type: "function", name: "lookup", parameters: { type: "object", properties: {} } }
const clock = { type: "clock" }
const persistent = { deadline: "24h" }
const request = {
  input: "Plan the route", store: false, include: ["reasoning.encrypted_content"],
  reasoning: { summary: "auto", experimental: { persistent } }, tools: [tool, clock],
}
const timing = [
  { type: "reasoning_deadline", id: "rd_1", deadline: "2026-12-08T14:00:00Z", reason: "activated" },
  { type: "current_time_reminder", id: "ctr_1", current_time: "2026-12-07T14:00:00Z" },
  { type: "clock_call", id: "cc_1", call_id: "call_1" },
  { type: "clock_call_output", id: "cco_1", call_id: "call_1", output: "2026-12-07T14:20:00Z" },
]
const completion = {
  id: "resp_fixture", object: "response", status: "completed", model: modelId, output: timing,
  usage: { input_tokens: 1000, output_tokens: 500, total_tokens: 1500, output_tokens_details: { reasoning_tokens: 300 } },
}

function fixture(options: {
  now?: () => Date
  apiKey?: boolean
  upstream?: (request: Request) => Promise<Response> | Response
  checkUsage?: CheckGatewayUsage
  allow?: (input: PersistentAuthorization, count: number) => Promise<boolean> | boolean
  primary?: (row: GatewayAccessRow) => GatewayAccessRow[]
  currentProvider?: (provider: GatewayProvider) => GatewayProvider
} = {}) {
  const row: GatewayAccessRow = {
    grant: { id: grantId, gateway_provider_id: gatewayProviderId, model_group_id: modelGroupId, credential_set_id: credentialSetId, audience_key: "organization", org_membership_id: null, team_id: null, created_at: stamp },
    group: { id: modelGroupId, gateway_provider_id: gatewayProviderId, name: "Default", description: null, profile: null, status: "active", created_at: stamp, updated_at: stamp },
    credentialSet: { id: credentialSetId, gateway_provider_id: gatewayProviderId, created_by_org_membership_id: null, name: "Organization key", credential_mode: "org", oauth_client_id: null, oauth_client_secret: null, oauth_tenant_id: null, aws_sso: null, status: "active", created_at: stamp, updated_at: stamp },
    model: { id: gatewayProviderModelId, gateway_provider_id: gatewayProviderId, model_id: modelId, name: "Astra", created_at: stamp, model_config: { id: modelId, reasoning: true, openworkPersistent: true } },
  }
  const provider: GatewayProvider = {
    id: gatewayProviderId, organization_id: organizationId, provider_id: "openai", status: "active",
    provider_config: { id: "openai", npm: "@ai-sdk/openai", env: [] }, settings: {},
  }
  const sent: Request[] = []
  const authorizations: PersistentAuthorization[] = []
  const admissions: Parameters<CheckGatewayUsage>[0][] = []
  const logs: GatewayRequestLogRow[] = []
  const credentials: string[] = []
  const api = new Hono<{ Variables: InferenceAuthVariables & OrganizationVariables }>()
  api.use("*", async (c, next) => {
    c.set("inference", options.apiKey
      ? { kind: "gateway", organizationId, orgMembershipId, keySource: "api_key", gatewayKeyId: createDenTypeId("gatewayApiKey") }
      : { kind: "gateway", organizationId, orgMembershipId, keySource: "member", gatewayKeyId: createDenTypeId("gatewayKey") })
    c.set("openworkRequestId", "owr_fixture")
    c.set("organization", { id: organizationId, metadata: null })
    await next()
  })
  registerGatewayRoutes(api, {
    fetch: async (url, init) => {
      const outgoing = new Request(url, init)
      sent.push(outgoing)
      return options.upstream ? options.upstream(outgoing) : Response.json(completion)
    },
    loadGatewayProvider: async input => input.consistency === "primary" && options.currentProvider ? options.currentProvider(provider) : provider,
    loadGatewayAccess: async (_, consistency) => consistency === "primary" && options.primary ? options.primary(row) : [row],
    loadProviderCredential: async input => {
      credentials.push(input.subject)
      return { id: credentialId, kind: "api_key", secret: "fixture-key", expires_at: null, status: "active" }
    },
    resolveGatewayModelProvider: async () => gatewayProviderId,
    authorizePersistent: async input => {
      authorizations.push(input)
      if (options.allow) return options.allow(input, authorizations.length)
      return input.endpoint === endpoint && input.pin.id === pin.id && input.pin.revision === pin.revision && input.pin.digest === pin.digest
    },
    reporter: { request: () => {}, handledError: () => {} },
    checkUsage: async input => {
      admissions.push(input)
      return options.checkUsage ? options.checkUsage(input) : null
    },
    insertRequestLog: async () => {},
    updateRequestLog: async row => { logs.push(row); return true },
    catalog: createProviderCatalog({ openai: { npm: "@ai-sdk/openai", env: [] } }),
    now: options.now ?? (() => stamp),
  })
  const post = (body: object = request, opts: { route?: string; pin?: string | null; headers?: Record<string, string>; signal?: AbortSignal } = {}) => api.request(opts.route ?? path + "responses", {
    method: "POST", signal: opts.signal,
    headers: { "content-type": "application/json", authorization: "Bearer gateway-fixture",
      ...(opts.pin === null ? {} : { [persistentHeader]: opts.pin ?? header }), ...opts.headers },
    body: JSON.stringify({ model: alias, ...body }),
  })
  return { post, sent, authorizations, admissions, logs, credentials, provider, row, api }
}

const settle = () => new Promise<void>(resolve => setImmediate(resolve))

test("native and model-routed requests reauthorize the selected account, forward clock and use ordinary Gateway metering", async () => {
  for (const route of [path + "responses", "/api/v1/responses"]) {
    const f = fixture()
    const result = await f.post(request, { route, headers: { [GATEWAY_GRANT_HEADER]: grantId } })
    assert.equal(result.status, 200)
    assert.deepEqual(await result.json(), completion)
    await settle()
    assert.deepEqual(f.authorizations, [expected, expected])
    assert.equal(f.sent.length, 1)
    const outgoing = f.sent[0]
    assert.equal(outgoing.url, endpoint)
    assert.equal(outgoing.headers.has(persistentHeader), false)
    assert.equal(outgoing.headers.has(GATEWAY_GRANT_HEADER), false)
    assert.equal(outgoing.headers.get("authorization"), "Bearer fixture-key")
    assert.equal(outgoing.headers.get("x-openwork-request-id"), "owr_fixture")
    assert.equal(outgoing.redirect, "error")
    assert.deepEqual(await outgoing.json(), { model: modelId, ...request })
    assert.equal(f.admissions.length, 1)
    assert.equal(f.admissions[0]?.modelId, modelId)
    assert.equal(f.admissions[0]?.protocol, "openai_responses")
    assert.equal(f.admissions[0]?.memberId, orgMembershipId)
    assert.equal(f.admissions[0]?.deferred, false)
    assert.equal(f.logs.length, 1)
    assert.equal(f.logs[0]?.access_grant_id, grantId)
    assert.equal(f.logs[0]?.gateway_provider_credential_id, credentialId)
    assert.equal(f.logs[0]?.input_tokens, 1000)
    assert.equal(f.logs[0]?.output_tokens, 500)
    assert.equal(f.logs[0]?.reasoning_tokens, 300)
    assert.equal(f.logs[0]?.cost_micro_usd, 28000)
  }
})

test("stateless continuation keeps original timing, encrypted reasoning, assistant phase and client tools intact", async () => {
  const f = fixture()
  const input = [
    { role: "user", content: request.input }, ...timing,
    { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "opaque" },
    { type: "message", id: "msg_1", role: "assistant", phase: "commentary", content: [{ type: "output_text", text: "Looking up" }] },
    { type: "function_call", call_id: "call_2", id: "fc_1", name: "lookup", arguments: "{}" },
    { type: "function_call_output", call_id: "call_2", output: "ok" },
  ]
  const response = await f.post({ ...request, input })
  assert.equal(response.status, 200)
  await response.text()
  assert.deepEqual(await f.sent[0].json(), { model: modelId, ...request, input })
  assert.deepEqual(f.authorizations, [expected, expected])
})

test("an approved proxy gets only its own selected credential at the exact reviewed path", async () => {
  const upstreamBaseUrl = "https://relay.example.com/customer/openai/v1"
  const url = upstreamBaseUrl + "/responses"
  const f = fixture({ allow: input => input.endpoint === url })
  f.provider.settings = { upstreamBaseUrl }
  const result = await f.post()
  assert.equal(result.status, 200)
  await result.text()
  assert.equal(f.sent[0]?.url, url)
  assert.equal(f.sent[0]?.headers.get("authorization"), "Bearer fixture-key")
  assert.equal(f.sent[0]?.headers.has(persistentHeader), false)
  assert.deepEqual(f.authorizations, [{ ...expected, endpoint: url }, { ...expected, endpoint: url }])
  assert.equal(f.logs[0]?.upstream_host, "relay.example.com")
  const unapproved = fixture()
  unapproved.provider.settings = { upstreamBaseUrl, openworkPersistent: true }
  assert.equal((await unapproved.post()).status, 403)
  assert.deepEqual(unapproved.credentials, [])
  assert.deepEqual(unapproved.sent, [])
})

test("missing or malformed pins, standalone keys, unsupported transports and ungranted releases fail before credentials", async () => {
  const f = fixture()
  for (const pin of [null, "", "true", "persistent:3", header + ", " + header, header.toUpperCase(),
    header.replace(":3:", ":0:"), header.replace(":3:", ":03:"), header.replace(":3:", ":4294967296:"),
    header.replace(":3:", ":2:"), header.replace("persistent", "other"), header.slice(0, -1) + "b"]) {
    assert.equal((await f.post(request, { pin })).status, 403, String(pin))
  }
  for (const route of ["chat/completions", "responses?key=test", "deployments/a/responses", "v1/responses"]) {
    assert.equal((await f.post(request, { route: path + route })).status, 403)
  }
  assert.equal((await f.post(request, { headers: { "openai-beta": "responses_multi_agent=v1" } })).status, 403)
  assert.equal((await f.post(request, { headers: { "openai-project": "another" } })).status, 400)
  assert.equal((await f.post(request, { headers: { [GATEWAY_GRANT_HEADER]: createDenTypeId("inferenceProviderAccess") } })).status, 403)
  assert.deepEqual(f.sent, [])
  assert.deepEqual(f.credentials, [])
  const standalone = fixture({ apiKey: true })
  assert.equal((await standalone.post()).status, 403)
  assert.deepEqual(standalone.authorizations, [])
})

test("an unpinned Persistent field, clock or configuration update cannot activate a native or free route", async () => {
  const f = fixture()
  for (const fields of [
    { reasoning: request.reasoning },
    { reasoning: { experimental: { persistent: null } } },
    { tools: [clock] },
    { openworkPersistent: true },
    { input: [{ type: "configuration_update", reasoning: request.reasoning }] },
    { input: [{ type: "configuration_update", tools: [clock] }] },
    { input: timing },
  ]) {
    assert.equal((await f.post({ input: "prompt", ...fields }, { pin: null })).status, 403)
    assert.throws(() => prepareFreeRequest({ model: INFERENCE_FREE_MODEL_ID, input: "prompt", ...fields }, { upstreamModel: modelId }, "synthetic", "responses"))
  }
  assert.deepEqual(f.sent, [])
  assert.deepEqual(f.authorizations, [])
  assert.deepEqual(f.credentials, [])
})

test("a pin cannot open stored resources, arbitrary hosted tools, malformed configuration or extend the original deadline", async () => {
  const f = fixture()
  for (const override of [
    { reasoning: { ...request.reasoning, effort: "high" } }, { reasoning_effort: "high" },
    { reasoning: { experimental: { persistent: { deadline: "48h" } } } }, { reasoning: {} },
    { reasoning: { experimental: { persistent, multi_agent: true } } },
    { store: true }, { store: undefined }, { previous_response_id: "resp_1" }, { include: [] },
    { multi_agent: true }, { conversation: "conv_1" }, { truncation: "auto" }, { background: true }, { async: true },
    { tools: [tool] }, { tools: [clock, clock] }, { tools: [{ ...clock, timezone: "UTC" }] },
    { input: [{ type: "configuration_update", reasoning: request.reasoning }] },
    { input: [{ ...timing[0], deadline: "2026-12-06T00:00:00Z" }] },
    { input: [...timing, { ...timing[0], deadline: "2026-12-08T14:01:00Z" }] },
    { input: [...timing, timing[3]] }, { input: timing.slice(0, -1) },
  ]) assert.equal((await f.post({ ...request, ...override })).status, 403, JSON.stringify(override))
  for (const override of [
    { tools: [clock, { type: "web_search" }] }, { input: [{ type: "item_reference", id: "item-1" }] },
    { tools: [clock, { type: "namespace", tools: [clock] }] }, { input: [{ type: "reasoning", id: "rs_1" }] },
  ]) assert.equal((await f.post({ ...request, ...override })).status, 400)
  assert.deepEqual(f.sent, [])
  assert.deepEqual(f.credentials, [])
})

test("regular chats retain effort and client tools, catalog client markers confer no privilege", async () => {
  const f = fixture({ allow: () => false })
  const ordinary = { input: "ordinary", reasoning: { effort: "high" }, tools: [{ ...tool, name: "clock" }] }
  const response = await f.post(ordinary, { pin: null })
  assert.equal(response.status, 200)
  await response.text()
  assert.deepEqual(await f.sent[0].json(), { model: modelId, ...ordinary })
  assert.deepEqual(f.authorizations, [])
  assert.equal((await f.post(ordinary)).status, 403)
  assert.equal((await f.post()).status, 403)
  const catalog = await f.api.request(path + "models")
  assert.equal(catalog.status, 200)
  assert.doesNotMatch(await catalog.text(), /openworkPersistent/)
  assert.equal(f.sent.length, 1)
  f.row.group.profile = { model: modelId, options: { reasoning: { effort: "high" } } }
  assert.equal((await f.post()).status, 403)
  assert.equal(f.sent.length, 1)
})

test("disabled, unverifiable or revoked authorization, changed provider and lost grants never reach the upstream", async () => {
  for (const f of [
    fixture({ allow: () => false }),
    fixture({ allow: () => { throw new Error("offline") } }),
    fixture({ allow: (_, count) => count === 1 }),
    fixture({ primary: () => [] }),
    fixture({ primary: row => [{ ...row, model: row.model && { ...row.model, model_config: { reasoning: false } } }] }),
    fixture({ currentProvider: provider => ({ ...provider, settings: { upstreamBaseUrl: "https://other.example.com/v1" } }) }),
  ]) {
    assert.ok([403, 503].includes((await f.post()).status))
    assert.deepEqual(f.sent, [])
  }
  const limit = fixture({ checkUsage: async () => new Response("Budget exceeded", { status: 429 }) })
  assert.equal((await limit.post()).status, 429)
  assert.deepEqual(limit.sent, [])
})

test("upstream failures produce one audited request without replaying the Persistent turn", async () => {
  const f = fixture({ upstream: () => Response.json({ error: { message: "max_output_tokens is too large: 500. This model supports at most 100 output tokens." } }, { status: 400 }) })
  const result = await f.post({ ...request, max_output_tokens: 500 })
  assert.equal(result.status, 400)
  await result.text()
  await settle()
  assert.equal(f.sent.length, 1)
  assert.equal(f.logs[0]?.outcome, "upstream_error")
})

test("cancellation aborts the upstream and settles the original log", async () => {
  const controller = new AbortController()
  const f = fixture({ upstream: outbound => new Promise((_, reject) => {
    outbound.signal.addEventListener("abort", () => reject(outbound.signal.reason), { once: true })
    controller.abort()
  }) })
  await f.post(request, { signal: controller.signal })
  await settle()
  assert.equal(f.sent[0]?.signal.aborted, true)
  assert.equal(f.logs[0]?.outcome, "client_aborted")
  assert.equal(f.logs[0]?.error_code, "request_cancelled")
})

test("the deadline gates dispatch while an admitted step can finish and be metered after the cutoff", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let time = stamp.getTime()
  const cutoff = time + 1000
  const input = [{ role: "user", content: request.input }, { ...timing[0], deadline: new Date(cutoff).toISOString() }]
  let publish!: (text: string) => void
  const f = fixture({
    now: () => new Date(time),
    upstream: () => new Response(new ReadableStream({
      start(stream) {
        publish = text => {
          stream.enqueue(new TextEncoder().encode(text))
          stream.close()
        }
      },
    }), { headers: { "content-type": "text/event-stream" } }),
  })
  const response = await f.post({ ...request, input, stream: true })
  assert.equal(response.status, 200)
  const body = response.text()
  time += 30_000
  t.mock.timers.tick(30_000)
  await settle()
  assert.equal(f.authorizations.length, 3)
  assert.equal(f.sent[0].signal.aborted, false)
  publish("data: " + JSON.stringify({ type: "response.completed", response: completion }) + "\n\n")
  assert.match(await body, /response.completed/)
  await settle()
  assert.equal(f.sent.length, 1)
  assert.equal(f.logs[0]?.reasoning_tokens, 300)
  assert.equal(f.logs[0]?.cost_micro_usd, 28000)
  const late = await f.post({ ...request, input })
  assert.equal(late.status, 403)
  assert.equal(f.sent.length, 1)
})

test("a step expiring during the last authorization never reaches the provider", async () => {
  let time = stamp.getTime()
  const input = [{ role: "user", content: request.input }, { ...timing[0], deadline: new Date(time + 1000).toISOString() }]
  const f = fixture({
    now: () => new Date(time),
    allow: (_, count) => {
      if (count === 2) time += 1000
      return true
    },
  })
  assert.equal((await f.post({ ...request, input })).status, 403)
  assert.equal(f.authorizations.length, 2)
  assert.deepEqual(f.sent, [])
})

test("long streams recheck access and cancel the relay when a flag or release is withdrawn", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let cancelled = false
  const f = fixture({
    allow: (_, count) => count <= 2,
    upstream: () => new Response(new ReadableStream({ cancel() { cancelled = true } }), { headers: { "content-type": "text/event-stream" } }),
  })
  const response = await f.post({ ...request, stream: true })
  assert.equal(response.status, 200)
  assert.equal(f.authorizations.length, 2)
  t.mock.timers.tick(30_000)
  await settle()
  assert.equal(f.authorizations.length, 3)
  assert.equal(f.sent[0]?.signal.reason, persistentRevoked)
  assert.equal(cancelled, true)
  assert.equal(f.logs[0]?.error_code, persistentRevoked)
  assert.equal(f.logs[0]?.outcome, "rejected")
  t.mock.timers.tick(60_000)
  await settle()
  assert.equal(f.authorizations.length, 3)
})
