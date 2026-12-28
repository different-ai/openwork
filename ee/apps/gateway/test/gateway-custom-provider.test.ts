// Forwarding for custom OpenAI-compatible providers:
// the saved address is the only upstream, it is re-checked on every request,
// and usage is priced from the saved model's cost when it has one.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createTrueFoundryClient, planTrueFoundryCatalog } from "../../den-api/src/llm/truefoundry.js"
import { GATEWAY_EARLY_BUDGET_HEADER, GATEWAY_EARLY_UPSTREAM_READY, PROVIDER_BUDGET_ERROR_CODE, PROVIDER_BUDGET_ERROR_MESSAGE } from "@openwork/types/den/inference"
import { gatewayAccountingUnavailableResponse } from "@openwork/types/den/gateway-usage-limits"
import { Hono } from "hono"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { TRUEFOUNDRY_ROUTE_TARIFF_CHECK_VERSION } from "@openwork-ee/gateway-catalog/truefoundry"
import type { GatewayAccessRow } from "../src/provider-access.js"
import type { GatewayCredential, GatewayProvider } from "../src/provider-credentials.js"
import type { GatewayRequestLogRow } from "../src/request-log.js"
import type { InferenceAuthVariables } from "../src/middleware/inference-auth.js"
import type { OrganizationVariables } from "../src/middleware/org-context.js"
import type { GatewayPriceBinding } from "../src/price-bindings.js"
import type { GatewayChatCodec } from "../src/chat-codecs.js"
import type { GatewayTranscription } from "../src/transcription.js"
import type { GatewayAdmissionPolicy } from "../src/admission.js"

// env.ts validates at import; nothing here touches a database.
process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const { registerGatewayRoutes, gatewayPathPrefix } = await import("../src/gateway.js")
const { createProviderCatalog } = await import("@openwork-ee/gateway-catalog")
const { isGatewayUsageAccountable } = await import("../src/usage-limits.js")

const organizationId = createDenTypeId("organization")
const orgMembershipId = createDenTypeId("member")
const gatewayKeyId = createDenTypeId("gatewayKey")
const providerId = createDenTypeId("inferenceProvider")
const clipRequestId = "0123456789abcdef0123456789abcdef"
const now = new Date("2026-11-05T12:00:00Z")

function provider(settings: Record<string, unknown>): GatewayProvider {
  return {
    id: providerId,
    organization_id: organizationId,
    provider_id: "openwork-custom",
    provider_config: { id: "openwork-custom", name: "Acme AI", npm: "@ai-sdk/openai-compatible", env: ["OPENWORK_CUSTOM_API_KEY"], api: "https://catalog-api.example/v1" },
    settings,
    status: "active",
  }
}

function accessRow(cost: Record<string, number> | null): GatewayAccessRow {
  const groupId = createDenTypeId("gatewayModelGroup")
  const setId = createDenTypeId("gatewayCredentialSet")
  return {
    grant: { id: createDenTypeId("inferenceProviderAccess"), gateway_provider_id: providerId, model_group_id: groupId, credential_set_id: setId, audience_key: "organization", org_membership_id: null, team_id: null, created_at: now },
    group: { id: groupId, gateway_provider_id: providerId, name: "Default", description: null, profile: null, status: "active", created_at: now, updated_at: now },
    credentialSet: { id: setId, gateway_provider_id: providerId, created_by_org_membership_id: null, name: "Organization key", credential_mode: "org", oauth_client_id: null, oauth_client_secret: null, oauth_tenant_id: null, aws_sso: null, status: "active", created_at: now, updated_at: now },
    model: {
      id: createDenTypeId("inferenceProviderModel"), gateway_provider_id: providerId, model_id: "acme-large", name: "Acme Large", created_at: now,
      model_config: { id: "acme-large", name: "Acme Large", tool_call: true, limit: { context: 128_000, output: 8_192 }, ...(cost ? { cost } : {}) },
    },
  }
}

const credential: GatewayCredential = { id: createDenTypeId("inferenceProviderCredential"), kind: "api_key", secret: "sk-custom-fixture-0000000", expires_at: null, status: "active" }

type Harness = { sent: Request[]; logs: GatewayRequestLogRow[]; priced: (boolean | undefined)[] }

type UsageFixture = {
  finalize?: (log: GatewayRequestLogRow) => Promise<boolean>
  lookup?: (log?: GatewayRequestLogRow) => GatewayRequestLogRow | undefined
  transcriptions?: readonly GatewayTranscription[]
  policies?: readonly GatewayAdmissionPolicy[]
  credentialRead?: () => void
  chatCodecs?: readonly GatewayChatCodec[]
  chatBody?: Record<string, unknown>
  block?: boolean
  deny?: boolean
  revoked?: boolean
  abort?: AbortController
  priceBindings?: readonly GatewayPriceBinding[]
  currentCost?: Record<string, number>
  providerId?: string
  selectedModel?: string
  responseModel?: string | null
  reportedCost?: number
  costInUSD?: number
  resolvedModel?: string
  missingTokens?: boolean
  stream?: boolean
  rejectUnpriced?: boolean
  upstream?: () => Response | Promise<Response>
  earlyMs?: number
  loadTrueFoundryEnforcement?: import("../src/gateway.js").GatewayDependencies["loadTrueFoundryEnforcement"]
}

function app(settings: Record<string, unknown>, cost: Record<string, number> | null = null, usage: UsageFixture = {}) {
  const harness: Harness = { sent: [], logs: [], priced: [] }
  const row = accessRow(cost)
  const selectedModel = usage.selectedModel ?? "acme-large"
  if (row.model) row.model.model_id = selectedModel
  if (usage.providerId === "truefoundry") row.credentialSet.credential_mode = "member"
  const api = new Hono<{ Variables: InferenceAuthVariables & OrganizationVariables }>()
  api.use("*", async (c, next) => {
    c.set("inference", { kind: "gateway", organizationId, orgMembershipId, keySource: "member", gatewayKeyId })
    c.set("openworkRequestId", clipRequestId)
    c.set("organization", { id: organizationId, metadata: null })
    await next()
  })
  registerGatewayRoutes(api, {
    fetch: async (input, init) => {
      harness.sent.push(new Request(input, init))
      if (usage.upstream) return usage.upstream()
      const completion = {
        id: "chatcmpl-1", object: "chat.completion",
        ...(usage.responseModel === null ? {} : { model: usage.responseModel ?? selectedModel }),
        choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
        ...(usage.missingTokens ? {} : { usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500, cost: usage.reportedCost, costInUSD: usage.costInUSD } }),
      }
      const headers = new Headers()
      if (usage.resolvedModel !== undefined) headers.set("X-TfY-Resolved-Model", usage.resolvedModel)
      if (usage.stream) return new Response(`data: ${JSON.stringify(completion)}\n\ndata: [DONE]\n\n`, { headers: { ...Object.fromEntries(headers), "content-type": "text/event-stream" } })
      return Response.json(completion, { headers })
    },
    insertRequestLog: async (log) => { harness.logs.push(log) },
    updateRequestLog: async (log) => {
      if (usage.finalize && !await usage.finalize(log)) return false
      harness.logs.push(log)
      return true
    },
    loadTranscriptionLog: async () => usage.lookup ? usage.lookup(harness.logs.at(-1)) : harness.logs.at(-1),
    reporter: { request: () => {}, handledError: () => {} },
    checkUsage: async (input) => {
      harness.priced.push(input.priced)
      if (usage.block) return gatewayAccountingUnavailableResponse()
      return usage.rejectUnpriced && !isGatewayUsageAccountable(input, null) ? gatewayAccountingUnavailableResponse() : null
    },
    loadGatewayProvider: async () => ({ ...provider(settings), provider_id: usage.providerId ?? "openwork-custom" }),
    priceBindings: usage.priceBindings,
    chatCodecs: usage.chatCodecs,
    transcriptions: usage.transcriptions,
    admissionPolicies: usage.deny ? [{ version: 1, id: "deny", evaluate: () => "deny" }] : usage.policies,
    loadGatewayAccess: async (_, consistency) => {
      if (consistency === "primary" && usage.revoked) return []
      if (consistency !== "primary" || !usage.currentCost || !row.model) return [row]
      return [{ ...row, model: { ...row.model, model_config: { ...row.model.model_config, cost: usage.currentCost } } }]
    },
    loadProviderCredential: async () => { usage.credentialRead?.(); return credential },
    // A models.dev entry under the reserved id must not give custom rows an address.
    catalog: createProviderCatalog({ "openwork-custom": { npm: "@ai-sdk/openai-compatible", api: "https://models-dev.example/v1", env: [] } }),
    now: () => now,
    responseStartMs: usage.earlyMs,
    loadTrueFoundryEnforcement: usage.loadTrueFoundryEnforcement,
  })
  const send = () => api.request(`${gatewayPathPrefix}/${providerId}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: usage.abort?.signal,
    body: JSON.stringify({ model: selectedModel, stream: usage.stream, ...(usage.stream ? { stream_options: { include_usage: true } } : {}), messages: [{ role: "user", content: "hi" }], ...usage.chatBody }),
  })
  const post = (body: unknown, path = "extensions/v1/audio/transcriptions", type = "application/json") =>
    api.request(`${gatewayPathPrefix}/${providerId}/${path}`, {
      method: "POST", headers: { "content-type": type, "x-stainless-lang": "private" },
      signal: usage.abort?.signal, body: JSON.stringify(body),
    })
  const receipt = (id = clipRequestId) => api.request(`${gatewayPathPrefix}/${providerId}/extensions/v1/audio/receipts/${id}`)
  return { harness, send, post, receipt, api }
}

async function settled(harness: Harness) {
  for (let attempt = 0; attempt < 50 && !harness.logs.some((log) => log.status !== undefined && log.status !== null); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10))
  return harness.logs.find((log) => log.status !== undefined && log.status !== null)
}

test("a custom provider forwards to its saved address with its own key", async () => {
  const { harness, send } = app({ upstreamBaseUrl: "https://api.acme.example/v1" })
  const response = await send()
  assert.equal(response.status, 200)
  assert.equal(harness.sent.length, 1)
  assert.equal(harness.sent[0]?.url, "https://api.acme.example/v1/chat/completions")
  assert.equal(harness.sent[0]?.headers.get("authorization"), "Bearer sk-custom-fixture-0000000")
  const body: unknown = await harness.sent[0]?.json()
  assert.ok(typeof body === "object" && body !== null && Reflect.get(body, "model") === "acme-large")
})

test("a custom provider without a saved address never falls back to a catalog or config address", async () => {
  const { harness, send } = app({})
  const response = await send()
  assert.equal(response.status, 502)
  assert.equal(harness.sent.length, 0)
})

test("a custom provider's saved address is re-checked on every request", async () => {
  for (const upstreamBaseUrl of ["http://api.acme.example/v1", "https://127.0.0.1/v1", "https://10.0.0.5/v1", "https://localhost/v1"]) {
    const { harness, send } = app({ upstreamBaseUrl })
    const response = await send()
    assert.equal(response.status, 502, upstreamBaseUrl)
    assert.equal(harness.sent.length, 0, upstreamBaseUrl)
  }
  const previous = process.env.GATEWAY_EGRESS_ALLOWED_ORIGINS
  process.env.GATEWAY_EGRESS_ALLOWED_ORIGINS = "http://127.0.0.1:4100"
  try {
    const { harness, send } = app({ upstreamBaseUrl: "http://127.0.0.1:4100/v1" })
    assert.equal((await send()).status, 200)
    assert.equal(harness.sent[0]?.url, "http://127.0.0.1:4100/v1/chat/completions")
  } finally {
    if (previous === undefined) delete process.env.GATEWAY_EGRESS_ALLOWED_ORIGINS
    else process.env.GATEWAY_EGRESS_ALLOWED_ORIGINS = previous
  }
})

test("custom model usage is priced from the saved model's cost", async () => {
  const { harness, send } = app({ upstreamBaseUrl: "https://api.acme.example/v1" }, { input: 2, output: 8 })
  await (await send()).text()
  const log = await settled(harness)
  assert.deepEqual(harness.priced, [true])
  // 1000 input tokens at $2/M + 500 output tokens at $8/M = $0.006.
  assert.equal(log?.cost_micro_usd, 6000)
  assert.equal(log?.input_tokens, 1000)
})

test("custom model usage without a cost is recorded unpriced", async () => {
  const { harness, send } = app({ upstreamBaseUrl: "https://api.acme.example/v1" })
  await (await send()).text()
  const log = await settled(harness)
  assert.deepEqual(harness.priced, [false])
  assert.equal(log?.cost_micro_usd, null)
  assert.equal(log?.input_tokens, 1000)
})

const price: GatewayPriceBinding = {
  version: 1, revision: "rates-1", providerId: "openwork-custom", organizationId, inferenceProviderId: providerId,
  modelId: "acme-large", usdPerMillion: { input: 3, output: 10 },
}
const address = { upstreamBaseUrl: "https://api.acme.example/v1" }

function makeWav(samples = 1600) {
  const bytes = Buffer.alloc(44 + 2 * samples)
  bytes.write("RIFF", 0)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write("WAVEfmt ", 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(16_000, 24)
  bytes.writeUInt32LE(32_000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write("data", 36)
  bytes.writeUInt32LE(bytes.length - 44, 40)
  bytes.writeInt16LE(-300, 44)
  return bytes
}

const audio: GatewayTranscription = {
  version: 1, organizationId, inferenceProviderId: providerId, revision: "clips-1", modelId: "acme-large", priceMicroUsd: 20_000,
}
const input = { model: audio.modelId, wavBase64: makeWav().toString("base64"), language: "en" }
const audioRoute = "extensions/v1/audio/transcriptions"

test("a clip waits for a matching saved charge and the caller can check it without replay", async () => {
  const writing = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<boolean>()
  let reads = 0
  const { post, receipt, harness } = app(address, null, {
    transcriptions: [audio], credentialRead: () => reads++, upstream: () => Response.json({ text: "private" }),
    finalize: async () => { writing.resolve(); return gate.promise },
  })
  let delivered = false
  const pending = Promise.resolve(post(input)).then(r => { delivered = true; return r })
  await writing.promise
  const readsBeforeLookup = reads
  assert.ok(readsBeforeLookup > 0)
  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(delivered, false)
    assert.equal((await receipt()).status, 404)
  } finally { gate.resolve(true) }
  const result = await pending
  assert.equal(result.headers.get("x-openwork-transcription-settlement"), "recorded")
  assert.deepEqual(await result.json(), { text: "private" })
  const read = await receipt()
  assert.equal(read.status, 200)
  assert.equal(read.headers.get("cache-control"), "no-store")
  assert.deepEqual(await read.json(), { requestId: clipRequestId, revision: audio.revision, priceMicroUsd: 20000, outcome: "ok" })
  assert.equal((await receipt("a".repeat(32))).status, 404)
  assert.equal(harness.sent.length, 1)
  assert.equal(reads, readsBeforeLookup)
})

test("a late settlement stays readable after the delivery deadline, without an audio retry", async () => {
  const gate = Promise.withResolvers<boolean>()
  const guard = setTimeout(() => gate.resolve(true), 8000)
  const { post, receipt, harness } = app(address, null, {
    transcriptions: [audio], finalize: () => gate.promise, upstream: () => Response.json({ text: "private" }),
  })
  try {
    const result = await post(input)
    assert.equal(result.status, 502)
    assert.equal((await result.json()).error.code, "transcription_unconfirmed")
    assert.equal((await receipt()).status, 404)
  } finally {
    clearTimeout(guard)
    gate.resolve(true)
  }
  await settled(harness)
  assert.equal((await receipt()).status, 200)
  assert.equal(harness.sent.length, 1)
})

test("missing and contradictory charges withhold the transcript and price", async () => {
  for (const fault of [
    { finalize: async () => false },
    { finalize: async () => { throw new Error("private") } },
    { lookup: () => { throw new Error("private") } },
    { lookup: (row?: GatewayRequestLogRow) => row && { ...row, cost_micro_usd: 1 } },
    { lookup: (row?: GatewayRequestLogRow) => row && { ...row, metadata: { ...row.metadata, gateway_usage_pending: true } } },
  ]) {
    const { post, harness } = app(address, null, {
      transcriptions: [audio], upstream: () => Response.json({ text: "private" }), ...fault,
    })
    const response = await post(input)
    assert.equal(response.status, 502)
    assert.equal(response.headers.get("x-openwork-request-id"), clipRequestId)
    assert.equal(response.headers.get("x-openwork-cost-micro-usd"), null)
    assert.equal(response.headers.get("x-openwork-transcription-settlement"), null)
    assert.doesNotMatch(await response.text(), /private|sk-custom/)
    assert.equal(harness.sent.length, 1)
  }
})

test("a receipt is private to the original caller, selection and grant, including after a bad reply", async () => {
  let changed: Partial<GatewayRequestLogRow> = {}
  const usage: UsageFixture = {
    transcriptions: [audio], upstream: () => Response.json({ malformed: true }),
    lookup: row => row && { ...row, ...changed },
  }
  const { post, receipt, harness } = app(address, null, usage)
  assert.equal((await post(input)).status, 502)
  const log = await settled(harness)
  assert.deepEqual(await (await receipt()).json(), {
    requestId: clipRequestId, revision: audio.revision, priceMicroUsd: 20000, outcome: "upstream_error",
  })
  for (changed of [
    { organization_id: createDenTypeId("organization") }, { org_membership_id: createDenTypeId("member") },
    { gateway_provider_id: createDenTypeId("inferenceProvider") }, { gateway_key_id: createDenTypeId("gatewayKey") },
    { gateway_api_key_id: createDenTypeId("gatewayApiKey") }, { access_grant_id: createDenTypeId("inferenceProviderAccess") },
    { upstream_model: "other" }, { completed_at: null }, { metadata: { ...log?.metadata, cost_source: "upstream" } },
    { metadata: { ...log?.metadata, transcription_revision: "clips-2" } },
  ]) assert.equal((await receipt()).status, 404)
  changed = {}
  usage.revoked = true
  assert.equal((await receipt()).status, 404)
  assert.equal(harness.sent.length, 1)
})

test("disconnect during settlement stops delivery but allows a later read of the charge", async () => {
  const abort = new AbortController()
  const writing = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<boolean>()
  const { post, receipt, harness } = app(address, null, {
    transcriptions: [audio], abort, upstream: () => Response.json({ text: "private" }),
    finalize: async () => { writing.resolve(); return gate.promise },
  })
  const pending = post(input)
  await writing.promise
  abort.abort()
  try {
    const response = await pending
    assert.equal(response.status, 502)
    assert.doesNotMatch(await response.text(), /private/)
  } finally { gate.resolve(true) }
  await settled(harness)
  assert.equal((await receipt()).status, 200)
  assert.equal(harness.sent.length, 1)
})

test("a quoted clip requires the approved destination, revision and exact fee before credential lookup", async () => {
  const quote = { revision: audio.revision, priceMicroUsd: audio.priceMicroUsd, upstreamOrigin: new URL(address.upstreamBaseUrl).origin }
  let reads = 0
  const { post, harness } = app(address, null, {
    transcriptions: [audio], credentialRead: () => reads++, upstream: () => Response.json({ text: "Approved" }),
  })
  for (const change of [{ revision: "clips-2" }, { priceMicroUsd: 1 }, { upstreamOrigin: "https://other.example" },
    { upstreamOrigin: undefined }, { approved: true }]) {
    assert.equal((await post({ ...input, quote: { ...quote, ...change } })).status, 400)
  }
  assert.equal(reads, 0)
  assert.equal(harness.sent.length, 0)
  const response = await post({ ...input, quote })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("x-openwork-transcription-revision"), audio.revision)
  assert.equal(response.headers.get("x-openwork-cost-micro-usd"), String(audio.priceMicroUsd))
  assert.ok(response.headers.get("x-openwork-request-id"))
  assert.equal(harness.sent.length, 1)
  assert.deepEqual([...(await harness.sent[0].formData()).keys()].sort(), ["file", "language", "model"])
})

test("an enabled clip reaches only the saved endpoint, with a host-made form and one attributed fee", async () => {
  const selected = { ...audio }
  const { post, harness } = app(address, null, {
    transcriptions: [selected], rejectUnpriced: true,
    upstream: () => Response.json({ text: "Morning", private: true, usage: { cost: 1 } }, { headers: { "set-cookie": "private" } }),
  })
  selected.priceMicroUsd = 1
  const response = await post(input)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("set-cookie"), null)
  assert.equal(response.headers.get("x-openwork-cost-micro-usd"), "20000")
  assert.deepEqual(await response.json(), { text: "Morning" })
  assert.deepEqual(harness.priced, [true])
  assert.equal(harness.sent.length, 1)
  const [request] = harness.sent
  assert.equal(request.url, `${address.upstreamBaseUrl}/audio/transcriptions`)
  assert.equal(request.headers.get("authorization"), `Bearer ${credential.secret}`)
  assert.equal(request.headers.get("x-stainless-lang"), null)
  assert.equal(request.redirect, "error")
  assert.match(request.headers.get("content-type") ?? "", /^multipart\/form-data; boundary=/)
  const form = await request.formData()
  assert.deepEqual([...form.keys()].sort(), ["file", "language", "model"])
  assert.equal(form.get("model"), audio.modelId)
  assert.equal(form.get("language"), "en")
  const file = form.get("file")
  assert.ok(file instanceof File)
  assert.equal(file.type, "audio/wav")
  assert.equal(file.name, "clip.wav")
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), makeWav())
  const log = await settled(harness)
  assert.equal(log?.cost_micro_usd, 20_000)
  assert.equal(log?.metadata?.cost_source, "transcription_fee")
  assert.equal(log?.metadata?.transcription_revision, "clips-1")
  assert.equal(log?.metadata?.cost_complete, true)
  assert.equal(harness.logs.length, 2)
  assert.ok(log?.access_grant_id)
  assert.equal(log?.gateway_provider_id, providerId)
  assert.equal(log?.org_membership_id, orgMembershipId)
  assert.equal(JSON.stringify(harness.logs).includes(input.wavBase64), false)
  assert.doesNotMatch(JSON.stringify(harness.logs), /Morning|sk-custom/)
})

test("a clip needs a dedicated model, exact grant, valid fee and fresh usage admission", async () => {
  for (const priceMicroUsd of [0, -1, 0.01, 1_000_000_001]) {
    assert.throws(() => app(address, null, { transcriptions: [{ ...audio, priceMicroUsd }] }), /Invalid gateway/)
  }
  assert.throws(() => app(address, null, { transcriptions: [audio, audio] }), /Duplicate binding/)
  for (const usage of [
    { transcriptions: [] }, { transcriptions: [{ ...audio, modelId: "other" }] },
    { transcriptions: [{ ...audio, organizationId: createDenTypeId("organization") }] },
    { transcriptions: [{ ...audio, inferenceProviderId: createDenTypeId("inferenceProvider") }] },
    { providerId: "litellm" }, { chatCodecs: [codec] }, { revoked: true }, { block: true },
    { currentCost: { input: 2, output: 8 } },
  ]) {
    const { post, harness } = app(address, null, { transcriptions: [audio], ...usage })
    assert.ok((await post(input)).status >= 400)
    assert.equal(harness.sent.length, 0)
    assert.ok(harness.logs.every(row => !row.cost_micro_usd))
  }
  let reads = 0
  const { post, send, harness } = app(address, null, { transcriptions: [audio], credentialRead: () => reads++ })
  assert.equal((await send()).status, 403)
  assert.equal((await post(input, "audio/transcriptions")).status, 403)
  assert.equal((await post(input, `${audioRoute}?format=verbose`)).status, 403)
  assert.equal((await post({ ...input, model: "not-granted" })).status, 403)
  assert.equal((await post(input, undefined, "multipart/form-data")).status, 415)
  assert.equal(reads, 0)
  assert.equal(harness.sent.length, 0)
})

test("a policy can refuse transcription without seeing audio or reading a credential", async () => {
  let checks = 0
  let reads = 0
  const { post, harness } = app(address, null, {
    transcriptions: [audio], credentialRead: () => reads++,
    policies: [{ version: 1, id: "audio", evaluate(facts) {
      if (facts.operation === "transcription" && !JSON.stringify(facts).includes(input.wavBase64)) checks++
      return "deny"
    } }],
  })
  assert.equal((await post(input)).status, 403)
  assert.equal(checks, 1)
  assert.equal(reads, 0)
  assert.equal(harness.sent.length, 0)
})

test("only canonical bounded mono PCM16 WAV reaches the transcription provider", async () => {
  const stereo = makeWav()
  stereo.writeUInt16LE(2, 22)
  let reads = 0
  const { post, harness } = app(address, null, {
    transcriptions: [audio], upstream: () => Response.json({ text: "ok" }), credentialRead: () => reads++,
  })
  for (const fields of [
    { wavBase64: "xxxx" }, { wavBase64: input.wavBase64 + "\n" }, { wavBase64: stereo.toString("base64") },
    { wavBase64: makeWav().subarray(0, 60).toString("base64") }, { wavBase64: makeWav(480_001).toString("base64") },
    { language: "English" }, { stream: true }, { temperature: 1 }, { priceMicroUsd: 1 },
  ]) assert.ok((await post({ ...input, ...fields })).status >= 400)
  assert.equal((await post({ ...input, wavBase64: "x".repeat(2 * 1024 ** 2) })).status, 413)
  assert.equal(reads, 0)
  assert.equal(harness.sent.length, 0)
  assert.equal((await post({ ...input, language: undefined, wavBase64: makeWav(480_000).toString("base64") })).status, 200)
})

test("accepted clips retain a fee after invalid replies or cancellation, with no replay", async () => {
  for (const upstream of [
    () => Response.json({ private: "detail" }),
    () => Response.json({ text: credential.secret }),
    () => Response.json({ text: "x".repeat(65536) }),
    () => Response.json({ text: "private" }, { headers: { "cache-control": "no-transform" } }),
    () => new Response("private"),
    () => Response.json({ text: "private" }, { status: 400 }),
  ]) {
    const { post, harness } = app(address, null, { transcriptions: [audio], upstream })
    const response = await post(input)
    assert.equal(response.status, 502)
    assert.doesNotMatch(await response.text(), /private|sk-custom/)
    const log = await settled(harness)
    assert.equal(log?.metadata?.cost_complete, false)
    assert.equal(log?.cost_micro_usd, upstream().status === 200 ? 20_000 : null)
    assert.equal(harness.sent.length, 1)
  }
  for (const early of [true, false]) {
    const abort = new AbortController()
    if (early) abort.abort()
    const { post, harness } = app(address, null, {
      transcriptions: [audio], abort, upstream: () => { abort.abort(); return Response.json({ text: "private" }) },
    })
    assert.ok((await post(input)).status >= 400)
    assert.equal(harness.sent.length, early ? 0 : 1)
    if (!early) {
      const log = await settled(harness)
      assert.equal(log?.outcome, "client_aborted")
      assert.equal(log?.cost_micro_usd, 20_000)
    }
  }
})

const codec: GatewayChatCodec = {
  version: 1, revision: "text-1", organizationId, inferenceProviderId: providerId, modelId: "acme-large",
  encode: input => ({ turns: input.messages.map(message => [message.role, message.content]) }),
  decode(body) {
    if (!body || typeof body !== "object" || !("answer" in body) || typeof body.answer !== "string") throw new Error("private diagnostic")
    return { text: body.answer, inputTokens: 1000, outputTokens: 500, finish: "stop" }
  },
}

test("a model codec replaces the provider JSON contract while the Gateway retains transport and settlement", async () => {
  const selected = { ...codec }
  const { send, harness } = app(address, null, {
    chatCodecs: [selected], priceBindings: [price],
    upstream: () => Response.json({ answer: "hello", private: "internal" }, { headers: { "set-cookie": "internal" } }),
  })
  selected.encode = () => assert.fail("registration changed")
  selected.decode = () => assert.fail("registration changed")
  const response = await send()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("set-cookie"), null)
  const body = await response.text()
  assert.doesNotMatch(body, /internal|private|sk-custom/)
  const { model, choices, usage } = JSON.parse(body)
  assert.deepEqual({ model, choices, usage }, {
    model: "acme-large", choices: [{ index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 },
  })
  assert.equal(harness.sent.length, 1)
  const [request] = harness.sent
  assert.equal(request.url, `${address.upstreamBaseUrl}/chat/completions`)
  assert.equal(request.headers.get("authorization"), `Bearer ${credential.secret}`)
  assert.equal(request.redirect, "error")
  assert.deepEqual(await request.json(), { turns: [["user", "hi"]], model: "acme-large", stream: false })
  const log = await settled(harness)
  assert.equal(log?.metadata?.chat_codec_revision, "text-1")
  assert.equal(log?.metadata?.operator_price_revision, "rates-1")
  assert.equal(log?.cost_micro_usd, 8000)
  assert.equal(log?.metadata?.cost_complete, true)
  assert.equal(harness.logs.length, 2)
})

test("codec selection is exact, unique and independent of grants and budget decisions", async () => {
  assert.throws(() => app(address, null, { chatCodecs: [codec, codec] }), /Duplicate binding/)
  assert.throws(() => app(address, null, { chatCodecs: [{ ...codec, modelId: "untrimmed " }] }), /Invalid gateway/)
  for (const scope of [{ organizationId: createDenTypeId("organization") }, { inferenceProviderId: createDenTypeId("inferenceProvider") }, { modelId: "other" }]) {
    const { send, harness } = app(address, null, { chatCodecs: [{ ...codec, ...scope }] })
    assert.equal((await send()).status, 200)
    assert.deepEqual(await harness.sent[0].json(), { model: "acme-large", messages: [{ role: "user", content: "hi" }] })
  }
  let encoded = 0
  const binding = { ...codec, encode: () => { encoded++; return { text: "content" } } }
  for (const usage of [
    { deny: true }, { block: true }, { revoked: true }, { stream: true }, { providerId: "litellm" },
    { priceBindings: [] }, { currentCost: { input: 2, output: 8 } }, { chatBody: { tools: [] } },
  ]) {
    const { send, harness } = app(address, null, { chatCodecs: [binding], priceBindings: [price], ...usage })
    assert.ok((await send()).status >= 400, JSON.stringify(usage))
    assert.equal(harness.sent.length, 0)
  }
  assert.equal(encoded, 0)
})

test("invalid codecs and unreadable upstream replies never leak errors or replay a paid call", async () => {
  const cost = { input: 2, output: 8 }
  for (const encode of [() => ({ model: "other" }), () => { throw new Error("private") }]) {
    const { send, harness } = app(address, cost, { chatCodecs: [{ ...codec, encode }] })
    const response = await send()
    assert.equal(response.status, 400)
    assert.doesNotMatch(await response.text(), /private/)
    assert.equal(harness.sent.length, 0)
  }
  for (const upstream of [
    () => Response.json({ private: true }),
    () => Response.json({ answer: "private" }, { headers: { "cache-control": "no-transform" } }),
    () => new Response("private", { headers: { "content-type": "text/plain" } }),
    () => Response.json({ answer: "x".repeat(4 * 1024 ** 2) }),
    () => Response.json({ error: { message: "max_tokens: 32000 > 8192, which is the maximum allowed number of output tokens for this model" } }, { status: 400 }),
  ]) {
    const { send, harness } = app(address, cost, { chatCodecs: [codec], chatBody: { max_tokens: 32000 }, upstream })
    const response = await send()
    assert.equal(response.status, 502)
    assert.doesNotMatch(await response.text(), /private|max_tokens/)
    assert.equal(harness.sent.length, 1)
    assert.equal((await settled(harness))?.metadata?.cost_complete, false)
  }
})

test("provider fees take precedence, invalid usage is refused and cancellation skips decoding", async () => {
  for (const outputTokens of [1, -1, 0.1, 2 ** 31]) {
    const binding: GatewayChatCodec = {
      ...codec, decode: () => ({ text: "hello", finish: "stop", inputTokens: 1, outputTokens, costUsd: 0.02 }),
    }
    const { send, harness } = app(address, null, { chatCodecs: [binding], priceBindings: [price] })
    const response = await send()
    assert.equal(response.status, outputTokens === 1 ? 200 : 502)
    assert.equal((await settled(harness))?.cost_micro_usd, outputTokens === 1 ? 20_000 : null)
  }
  const abort = new AbortController()
  let decoded = false
  const { send, harness } = app(address, null, {
    abort, chatCodecs: [{ ...codec, decode: () => { decoded = true; throw new Error() } }], priceBindings: [price],
    upstream() { abort.abort(); return Response.json({ answer: "private" }) },
  })
  assert.ok((await send()).status >= 400)
  assert.equal(harness.sent.length, 1)
  assert.equal(decoded, false)
})

test("a scoped rate is snapshotted for admission and final JSON and streaming estimates", async () => {
  for (const stream of [false, true]) {
    for (const providerId of ["openwork-custom", "litellm"] as const) {
      const binding = structuredClone({ ...price, providerId })
      const { send, harness } = app(address, null, { stream, providerId, priceBindings: [binding], rejectUnpriced: true })
      binding.usdPerMillion.output = 99
      const response = await send()
      assert.equal(response.status, 200)
      await response.text()
      const log = await settled(harness)
      assert.deepEqual(harness.priced, [true])
      assert.equal(log?.cost_micro_usd, 8000)
      assert.equal(log?.metadata?.cost_source, "catalog_estimate")
      assert.equal(log?.metadata?.operator_price_revision, "rates-1")
      assert.equal(harness.sent.length, 1)
    }
  }
})

test("different scopes and partial prices remain unpriced, and a newly saved price invalidates admission", async () => {
  for (const overrides of [
    { inferenceProviderId: createDenTypeId("inferenceProvider") }, { organizationId: createDenTypeId("organization") },
    { modelId: "another-model" }, { providerId: "litellm" as const },
  ]) {
    const { send, harness } = app(address, null, { priceBindings: [{ ...price, ...overrides }], rejectUnpriced: true })
    assert.equal((await send()).status, 503)
    assert.deepEqual(harness.priced, [false])
    assert.equal(harness.sent.length, 0)
  }
  const partial = app(address, { input: 1 }, { priceBindings: [price], rejectUnpriced: true })
  assert.equal((await partial.send()).status, 503)
  assert.equal(partial.harness.sent.length, 0)
  const changed = app(address, null, { priceBindings: [price], currentCost: { input: 5, output: 9 } })
  assert.equal((await changed.send()).status, 403)
  assert.equal(changed.harness.sent.length, 0)
})

test("operator rates never replace a saved price, a reported cost or missing usage", async () => {
  const saved = app(address, { input: 2, output: 8 }, { priceBindings: [price] })
  const reported = app(address, null, { priceBindings: [price], reportedCost: 0.02 })
  const missing = app(address, null, { priceBindings: [price], missingTokens: true })
  for (const [client, expected] of [[saved, 6000], [reported, 20000], [missing, null]] as const) {
    await (await client.send()).text()
    const log = await settled(client.harness)
    assert.equal(log?.cost_micro_usd, expected)
    assert.equal(log?.metadata?.operator_price_revision, undefined)
  }
})

test("duplicate, unsafe or incomplete operator rates fail registration", () => {
  assert.throws(() => app(address, null, { priceBindings: [price, price] }), /Duplicate/)
  for (const input of [-1, 0, Infinity, NaN, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => app(address, null, { priceBindings: [{ ...price, usdPerMillion: { input, output: 1 } }] }), /gateway.price/)
  }
  assert.throws(() => app(address, null, { priceBindings: [JSON.parse(JSON.stringify({ ...price, usdPerMillion: { input: 1 } }))] }), /gateway.price/)
})

test("usage stays attributed to the selected priced model when the provider returns a snapshot", async () => {
  const { harness, send } = app({ upstreamBaseUrl: "https://api.acme.example/v1" }, { input: 2, output: 8 }, { responseModel: "acme-large-2026-01-01" })
  const response = await send()
  assert.equal(response.status, 200)
  await response.text()
  const log = await settled(harness)
  assert.equal(log?.cost_micro_usd, 6000)
  assert.equal(log?.upstream_model, "acme-large")
  assert.equal(log?.metadata?.response_model, "acme-large-2026-01-01")
})

test("provider aliases settle direct usage under the selected model for JSON and streaming responses", async () => {
  const settings = { upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: { trackUsageCosts: true } }
  for (const [providerId, selectedModel, responseModel] of [
    ["truefoundry", "bedrock/claude-sonnet", "bedrock/claude-sonnet"],
    ["truefoundry", "bedrock/claude-sonnet", "claude-sonnet"],
    ["truefoundry", "bedrock/claude-sonnet", "eu.anthropic.claude-sonnet-20260101-v1:0"],
    ["truefoundry", "openai/gpt-large", "gpt-large-2026-01-01"],
    ["litellm", "claude-fast", "gpt-large"],
  ]) {
    for (const stream of [false, true]) {
      const { harness, send } = app(settings, { input: 2, output: 8 }, { providerId, selectedModel, responseModel, stream })
      const response = await send()
      assert.equal(response.status, 200)
      await response.text()
      const log = await settled(harness)
      assert.deepEqual(harness.priced, [true])
      assert.equal(log?.upstream_model, selectedModel)
      assert.equal(log?.metadata?.response_model, responseModel)
      assert.equal(log?.metadata?.cost_source, providerId === "litellm" ? "selected_model_estimate" : "catalog_estimate")
      assert.equal(log?.cost_micro_usd, 6000)
      assert.equal(log?.metadata?.cost_complete, true)
    }
  }
})

test("tracked unpriced routes check admission and keep reported cost, including zero", async () => {
  const settings = { upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: { trackUsageCosts: true } }
  const usage = { providerId: "truefoundry", selectedModel: "routes/fast", responseModel: "gpt-large" }
  const blocked = app(settings, null, { ...usage, rejectUnpriced: true })
  assert.equal((await blocked.send()).status, 503)
  assert.deepEqual(blocked.harness.priced, [false])
  assert.equal(blocked.harness.sent.length, 0)
  for (const reportedCost of [undefined, 0, 0.001]) {
    const { harness, send } = app(settings, null, { ...usage, reportedCost })
    await (await send()).text()
    const log = await settled(harness)
    assert.deepEqual(harness.priced, [false])
    assert.equal(log?.cost_micro_usd, reportedCost === undefined ? null : reportedCost * 1_000_000)
    assert.equal(log?.metadata?.cost_source, reportedCost === undefined ? "unknown" : "upstream")
  }
  const disabled = app({ ...settings, truefoundry: { trackUsageCosts: false } }, { input: 2, output: 8 }, { ...usage, reportedCost: 0.01 })
  await (await disabled.send()).text()
  const log = await settled(disabled.harness)
  assert.deepEqual(disabled.harness.priced, [])
  assert.equal(log?.cost_micro_usd, null)
  assert.equal(log?.metadata?.spend_tracking, "disabled")
})

for (const stream of [false, true]) {
  for (const [label, body, header, costInUSD, expected, source, resolvedModel] of [
    ["alias echo", "routes/chat", undefined, undefined, null, "unknown", undefined],
    ["header beats body", "bedrock/opus", "bedrock/haiku", undefined, 385, "catalog_estimate", "bedrock/haiku"],
    ["integration alias header", "routes/chat", "fast-endpoint", undefined, 385, "catalog_estimate", "fast-endpoint"],
    ["unrecognized header", "bedrock/opus", "unknown-model", undefined, null, "unknown", undefined],
    ["body-only attribution", "haiku", undefined, undefined, 385, "catalog_estimate", undefined],
    ["reported cost only", "routes/chat", undefined, 0.001, 1000, "upstream", undefined],
    ["zero beats estimate", "routes/chat", "bedrock/haiku", 0, 0, "upstream", "bedrock/haiku"],
  ] as const) {
    test(`mixed TrueFoundry settlement (${stream ? "SSE" : "JSON"}, ${label})`, async () => {
      const selectedModel = "routes/chat"
      const pricingTargets = [
        { target: "bedrock/haiku", aliases: ["fast-endpoint"], cost: { input: 0.11, output: 0.55 } },
        { target: "bedrock/opus", cost: { input: 4.4, output: 22 } },
      ]
      const settings = { upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: {
        trackUsageCosts: true, upstream: [{ id: selectedModel, config: { pricingTargets } }],
      } }
      const { harness, send } = app(settings, null, { providerId: "truefoundry", selectedModel, stream, responseModel: body, resolvedModel: header, costInUSD })
      const response = await send()
      assert.equal(response.status, 200)
      await response.text()
      const log = await settled(harness)
      assert.equal(log?.cost_micro_usd, expected)
      assert.equal(log?.metadata?.cost_source, source)
      assert.equal(log?.metadata?.cost_complete, expected !== null)
      assert.equal(log?.metadata?.response_model, body)
      assert.equal(log?.metadata?.resolved_model, resolvedModel)
      assert.deepEqual(harness.priced, [false])
    })
  }
}

for (const failure of [403, "timeout", 200] as const) {
  test(`unverified discovery ${failure} cannot admit a provider-owned alias under a hard limit`, async () => {
    const selectedModel = "routes/gpt-5.4"
    const upstreamBaseUrl = "https://gateway.example.com/v1"
    const controlPlaneUrl = "https://control.example.com"
    const client = createTrueFoundryClient({ controlPlaneUrl, gatewayBaseUrl: upstreamBaseUrl }, async (input) => {
      const url = new URL(String(input))
      if (url.pathname === "/api/svc/v1/users") return Response.json({ data: [{ id: "fixture-user", email: "member@example.invalid" }] })
      if (url.pathname === "/api/svc/v1/personal-access-tokens/for-user") return Response.json({ data: [], pagination: { total: 0 } })
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: selectedModel, owned_by: "routes" }] })
      assert.equal(url.pathname, "/api/svc/v1/provider-integrations")
      if (failure === "timeout") throw new DOMException("fixture timeout", "TimeoutError")
      return failure === 200 ? Response.json({ data: [] }) : new Response(null, { status: failure })
    })
    const staleCost = { input: 2.5, output: 15 }
    const { catalog: upstream } = await planTrueFoundryCatalog(client, "fixture-admin-key", async () => [{
      id: "openai", name: "OpenAI", npm: null, env: [], api: null, doc: null, config: {},
      models: [{ id: "gpt-5.4", name: "GPT-5.4", config: { cost: staleCost } }],
    }], [{ id: selectedModel, name: selectedModel, config: { cost: staleCost } }])
    assert.equal(upstream[0]?.id, selectedModel)
    assert.equal(upstream[0]?.config.cost, undefined)
    const settings = { upstreamBaseUrl, truefoundry: { trackUsageCosts: true, upstream } }
    const { harness, send } = app(settings, staleCost, { providerId: "truefoundry", selectedModel, rejectUnpriced: true })
    const response = await send()
    assert.equal(response.status, 503)
    assert.deepEqual(harness.priced, [false])
    assert.deepEqual(harness.sent, [])
  })
}

for (const stream of [false, true]) {
  test(`single-target TrueFoundry pricing distinguishes verified, echoed, and unverified headers (${stream ? "SSE" : "JSON"})`, async (t) => {
    const selectedModel = "routes/chat"
    const target = "aws-bedrock/eu.anthropic.claude-haiku-5-5"
    const unexpected = "aws-bedrock/eu.anthropic.claude-opus-5-5"
    const cost = { input: 0.11, output: 0.55 }
    const pricingTargets = [{ target, cost }]
    const settings = { upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: {
      trackUsageCosts: true, upstream: [{ id: selectedModel, config: { cost, pricingTargets } }],
    } }
    const warning = t.mock.method(console, "warn", () => {})
    for (const [resolvedModel, costInUSD, expected, source, complete, verified] of [
      [undefined, undefined, 385, "catalog_estimate", true, undefined],
      [target, undefined, 385, "catalog_estimate", true, target],
      [`tenant/providers/${target}`, undefined, 385, "catalog_estimate", true, target],
      [`tenant:${target}`, undefined, 385, "catalog_estimate", true, target],
      [selectedModel, undefined, 385, "catalog_estimate", true, undefined],
      ["chat", undefined, 385, "catalog_estimate", true, undefined],
      [unexpected, undefined, 385, "selected_model_estimate", false, undefined],
      ["", undefined, 385, "selected_model_estimate", false, undefined],
      [unexpected, 0.003, 3000, "upstream", true, undefined],
    ] as const) {
      const { harness, send } = app(settings, cost, { providerId: "truefoundry", selectedModel, stream, resolvedModel, costInUSD, rejectUnpriced: true })
      const response = await send()
      assert.equal(response.status, 200)
      await response.text()
      const log = await settled(harness)
      assert.equal(log?.cost_micro_usd, expected)
      assert.equal(log?.metadata?.cost_source, source)
      assert.equal(log?.metadata?.cost_complete, complete)
      assert.equal(log?.metadata?.resolved_model, verified)
      assert.equal(log?.metadata?.resolved_model_unverified, complete ? undefined : true)
      assert.deepEqual(harness.priced, [true])
    }
    assert.deepEqual(warning.mock.calls.map(({ arguments: [, fields] }) => fields), [
      { stage: "settlement", reason: "resolved_model_unverified", costSource: "selected_model_estimate" },
      { stage: "settlement", reason: "resolved_model_unverified", costSource: "selected_model_estimate" },
    ])
  })
}

test("a fully known mixed route fails hard-limit admission before dispatch", async () => {
  const selectedModel = "routes/production"
  const pricingTargets = [
    { target: "first/model-a", cost: { input: 2, output: 8 } },
    { target: "second/model-b", cost: { input: 4, output: 6 } },
  ]
  const settings = { upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: {
    trackUsageCosts: true, upstream: [{ id: selectedModel, config: { pricingTargets } }],
  } }
  const { harness, send } = app(settings, { input: 2, output: 8 }, { providerId: "truefoundry", selectedModel, rejectUnpriced: true })
  assert.equal((await send()).status, 503)
  assert.deepEqual(harness.priced, [false])
  assert.equal(harness.sent.length, 0)
})

test("an ambiguous bare Claude response stays unpriced, while full target IDs stay exact", async () => {
  const selectedModel = "routes/production"
  const standard = "anthropic/claude-sonnet-5-5"
  const regional = "aws-bedrock/eu.anthropic.claude-sonnet-5-5"
  const pricingTargets = [
    { target: standard, cost: { input: 2, output: 10 } },
    { target: regional, cost: { input: 2.2, output: 11 } },
  ]
  const settings = { upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: {
    trackUsageCosts: true, upstream: [{ id: selectedModel, config: { pricingTargets } }],
  } }
  for (const [responseModel, cost, source] of [
    ["claude-sonnet-5-5", null, "unknown"],
    [standard, 7000, "catalog_estimate"],
    [regional, 7700, "catalog_estimate"],
  ] as const) {
    const { harness, send } = app(settings, null, { providerId: "truefoundry", selectedModel, responseModel })
    const response = await send()
    assert.equal(response.status, 200)
    await response.text()
    const log = await settled(harness)
    assert.equal(log?.cost_micro_usd, cost, responseModel)
    assert.equal(log?.metadata?.cost_source, source)
    assert.equal(log?.metadata?.cost_complete, cost !== null)
    assert.equal(log?.metadata?.response_model, responseModel)
  }
})

for (const [responseModel, regional, input, output] of [
  ["claude-opus-4-6", "aws-bedrock/au.anthropic.claude-opus-4-6-v1", 5, 25],
  ["claude-haiku-4-5-20251001", "aws-bedrock/eu.anthropic.claude-haiku-4-5-20251001-v1:0", 1, 5],
  ["claude-opus-4-6", "vertex/claude-opus-4-6@default", 5, 25],
] as const) {
  test(`bare ${responseModel} cannot rule out ${regional}`, async () => {
    const selectedModel = "routes/production"
    const pricingTargets = [
      { target: `anthropic/${responseModel}`, cost: { input, output } },
      { target: regional, cost: { input: input * 1.1, output: output * 1.1 } },
    ]
    const settings = { upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: {
      trackUsageCosts: true, upstream: [{ id: selectedModel, config: { pricingTargets } }],
    } }
    const { harness, send } = app(settings, null, { providerId: "truefoundry", selectedModel, responseModel })
    const response = await send()
    assert.equal(response.status, 200)
    await response.text()
    const log = await settled(harness)
    assert.equal(log?.cost_micro_usd, null)
    assert.equal(log?.metadata?.cost_source, "unknown")
    assert.equal(log?.metadata?.cost_complete, false)
    assert.equal(log?.metadata?.response_model, responseModel)
  })
}

test("uniform routes settle at the shared catalog rate even when the response is not a target ID", async () => {
  const selectedModel = "routes/claude-sonnet-5-5"
  const cost = { input: 2, output: 8 }
  for (const targetIds of [["first/model-a"], ["first/model-a", "second/model-b"]]) {
    const pricingTargets = targetIds.map((target) => ({ target, cost }))
    const settings = { upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: {
      trackUsageCosts: true, upstream: [{ id: selectedModel, config: { cost, pricingTargets } }],
    } }
    for (const responseModel of [selectedModel, "gpt-5.5"]) {
      const { harness, send } = app(settings, cost, { providerId: "truefoundry", selectedModel, responseModel, rejectUnpriced: true })
      const response = await send()
      assert.equal(response.status, 200)
      await response.text()
      const log = await settled(harness)
      assert.equal(log?.cost_micro_usd, 6000)
      assert.equal(log?.metadata?.cost_source, "catalog_estimate")
    }
  }
})

test("a partially priced alias uses only an identified target or upstream cost", async () => {
  const selectedModel = "routes/production"
  const pricingTargets = [
    { target: "first/model-a", cost: { input: 2, output: 8 } },
    { target: "second/model-b", cost: { input: 4, output: 12 } },
    { target: "third/model-a", cost: null },
  ]
  const settings = { upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: {
    trackUsageCosts: true, upstream: [{ id: selectedModel, config: { pricingTargets } }],
  } }
  for (const [responseModel, reportedCost, expected] of [
    ["first/model-a", undefined, 6000], ["model-b", undefined, 10000],
    ["model-a", undefined, null], [selectedModel, undefined, null],
    ["unknown", undefined, null], ["model-b", 0.012, 12000],
  ] as const) {
    const { harness, send } = app(settings, null, { providerId: "truefoundry", selectedModel, responseModel, reportedCost })
    await (await send()).text()
    const log = await settled(harness)
    assert.deepEqual(harness.priced, [false])
    assert.equal(log?.upstream_model, selectedModel)
    assert.equal(log?.cost_micro_usd, expected, responseModel)
  }
})

test("provider budgets bypass local admission for a mixed route but still record its verified private cost", async () => {
  const selectedModel = "routes/auto"
  const settings = { upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: {
    budgetAuthority: "provider", trackUsageCosts: true, upstream: [{ id: selectedModel, config: {
      routeTariffCheckVersion: TRUEFOUNDRY_ROUTE_TARIFF_CHECK_VERSION,
      pricingTargets: [
        { target: "first/model-a", privatePricing: { cost: { input: 2, output: 8 } } },
        { target: "second/model-b", cost: { input: 4, output: 6 } },
      ],
    } }],
  } }
  for (const stream of [false, true]) {
    const { harness, send } = app(settings, null, { providerId: "truefoundry", selectedModel, resolvedModel: "first/model-a", rejectUnpriced: true, stream })
    const response = await send()
    assert.equal(response.status, 200)
    await response.text()
    assert.equal(harness.sent.length, 1)
    assert.deepEqual(harness.priced, [])
    const log = await settled(harness)
    assert.equal(log?.cost_micro_usd, 6000)
    assert.equal(log?.metadata?.cost_source, "provider_manifest")
    assert.equal(log?.metadata?.cost_complete, true)
  }
})

test("a catalog outage preserves hard-limit dispatch only until verified direct pricing expires", async () => {
  const selectedModel = "azure/deployment"
  const providerId = "truefoundry"
  const providers = [{ id: "azure", name: "Azure", npm: null, env: [], doc: null, api: null, config: {}, models: [
    { id: "gpt-example", name: "Fixture model", config: { cost: { input: 2, output: 8 } } },
  ] }]
  const sync = async (foundationModel: string, age: number, loadCatalog: () => Promise<typeof providers>, previous?: Awaited<ReturnType<typeof planTrueFoundryCatalog>>["catalog"]) => {
    const client = createTrueFoundryClient({ controlPlaneUrl: "https://control.example.com", gatewayBaseUrl: "https://gateway.example.com" }, async (input) => {
      const path = new URL(String(input)).pathname
      if (path === "/api/svc/v1/users") return Response.json({ data: [{ id: "fixture-user", email: "member@example.invalid" }] })
      if (path === "/api/svc/v1/personal-access-tokens/for-user") return Response.json({ data: [], pagination: { total: 0 } })
      if (path === "/models") return Response.json({ data: [{ id: selectedModel }] })
      assert.equal(path, "/api/svc/v1/provider-integrations")
      return Response.json({ data: [{ providerAccount: { manifest: { name: "azure", type: "provider-account/azure-openai" } }, manifest: { name: "deployment", type: "integration/model/azure-openai", foundation_model: foundationModel } }] })
    })
    return planTrueFoundryCatalog(client, "fixture-admin-key", loadCatalog, previous, () => now.getTime() - age)
  }
  const unavailable = async () => { throw new Error("catalog unavailable") }
  const age = 86_399_999
  const healthy = await sync("gpt-example", age, async () => providers)
  for (const [foundation, expected] of [["gpt-example", 200], ["gpt-changed", 503]] as const) {
    const { catalog: upstream, discoveryWarning } = await sync(foundation, 0, unavailable, healthy.catalog)
    const { harness, send } = app({ upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: { trackUsageCosts: true, upstream } }, null, { providerId, selectedModel, rejectUnpriced: true })
    assert.match(discoveryWarning ?? "", /Public model pricing could not be refreshed/)
    assert.equal((await send()).status, expected)
    assert.deepEqual(harness.priced, [expected === 200])
    assert.equal(harness.sent.length, Number(expected === 200))
  }
  const older = await sync("gpt-example", age + 1, async () => providers)
  const { catalog: upstream } = await sync("gpt-example", 1, unavailable, older.catalog)
  const { harness, send } = app({ upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: { trackUsageCosts: true, upstream } }, { input: 2, output: 8 }, { providerId, selectedModel, rejectUnpriced: true })
  assert.equal((await send()).status, 503, "Gateway must expire cached pricing without another sync")
  assert.deepEqual(harness.priced, [false])
})

for (const [selectedModel, responseModel] of [
  ["openai/gpt-example-2024-05-13", "gpt-example-2024-08-06"],
  ["bedrock/eu.anthropic.claude-example", "us.anthropic.claude-example-20260101-v1:0"],
]) {
  test(`conflicting direct ${selectedModel} response qualifiers settle only reported spend`, async () => {
    for (const [body, header] of [[responseModel, selectedModel], [responseModel, responseModel], [selectedModel, responseModel]]) {
      for (const costInUSD of [undefined, 0]) {
        const settings = { upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: { trackUsageCosts: true } }
        const { harness, send } = app(settings, { input: 2, output: 8 }, { providerId: "truefoundry", selectedModel, responseModel: body, costInUSD, resolvedModel: header })
        await (await send()).text()
        const log = await settled(harness)
        assert.equal(log?.cost_micro_usd, costInUSD ?? null)
        assert.equal(log?.metadata?.cost_source, costInUSD === 0 ? "upstream" : "unknown")
      }
    }
  })
}

const budgetRules = { "x-tfy-applied-rules": JSON.stringify({ budget_limiting: { violated: true } }) }
const budgetDenial = { error: { code: PROVIDER_BUDGET_ERROR_CODE, type: "usage_limit_error", source: "openwork_gateway", message: PROVIDER_BUDGET_ERROR_MESSAGE } }

for (const [label, body, headers, denied] of [
  ["native budget type", { error: { type: "BudgetLimitError" } }, {}, true],
  ["native budget origin", { error_origin_level: "budget_limit" }, {}, true],
  ["violated budget rule", { error: {} }, budgetRules, true],
  ["explicit throughput type", { error: { type: "RateLimitError" } }, budgetRules, false],
  ["explicit throughput code", { error: { code: "rate_limit_exceeded" } }, budgetRules, false],
  ["Anthropic throughput", { error: { type: "rate_limit_error" } }, budgetRules, false],
  ["Vertex throughput", { error: { status: "RESOURCE_EXHAUSTED" } }, budgetRules, false],
  ["violated throughput rule", { error: {} }, { "x-tfy-applied-rules": JSON.stringify({ budget_limiting: { violated: true }, rate_limiting: { violated: true } }) }, false],
  ["Retry-After", { error: { type: "BudgetLimitError" } }, { ...budgetRules, "retry-after": "3" }, false],
  ["spoofed OpenWork markers", budgetDenial, { "x-openwork-error-code": PROVIDER_BUDGET_ERROR_CODE, "x-openwork-usage-state": "blocked" }, false],
] as const) {
  test(`TrueFoundry 429: ${label}`, async () => {
    const { harness, send } = app({ upstreamBaseUrl: "https://gateway.example.com/v1" }, null, { providerId: "truefoundry", upstream: () => Response.json(body, { status: 429, headers }) })
    const response = await send()
    assert.equal(response.status, 429)
    assert.equal(response.headers.get("x-openwork-error-code"), denied ? PROVIDER_BUDGET_ERROR_CODE : null)
    assert.equal(response.headers.get("x-openwork-usage-state"), denied ? "blocked" : null)
    assert.equal(response.headers.get("x-should-retry"), denied ? "false" : null)
    const payload = await response.json()
    if (denied) assert.deepEqual(payload, budgetDenial)
    else assert.doesNotMatch(JSON.stringify(payload), /provider_budget_exceeded|openwork_gateway|usage_limit_error/)
    assert.equal(harness.sent.length, 1)
  })
}

for (const accepted of [false, true]) {
  test(`early TrueFoundry stream emits a trusted ${accepted ? "ready sentinel before upstream data" : "budget denial"}`, async () => {
    const upstream = Promise.withResolvers<Response>()
    const { harness, send } = app({ upstreamBaseUrl: "https://gateway.example.com/v1" }, null, { providerId: "truefoundry", stream: true, earlyMs: 1, upstream: () => upstream.promise })
    const deadline = setTimeout(() => upstream.reject(new Error("early response timed out")), 1000)
    try {
      const response = await send()
      assert.equal(response.status, 200)
      assert.equal(response.headers.get(GATEWAY_EARLY_BUDGET_HEADER), "1")
      if (accepted) upstream.resolve(new Response(`event: error\ndata: ${JSON.stringify(budgetDenial)}\n\n`, { headers: { "content-type": "text/event-stream" } }))
      else upstream.resolve(Response.json({ error: { type: "BudgetLimitError" } }, { status: 429 }))
      const stream = await response.text()
      if (accepted) {
        const ready = stream.indexOf(`${GATEWAY_EARLY_UPSTREAM_READY}\n\n`)
        assert.ok(ready >= 0 && ready < stream.indexOf("event: error"))
      } else {
        assert.doesNotMatch(stream, /upstream ready/)
        assert.match(stream, /^event: error\ndata: .*provider_budget_exceeded/m)
      }
      assert.equal(harness.sent.length, 1)
    } finally { clearTimeout(deadline) }
  })
}


test("a stale replica cannot bypass restored OpenWork limits or disable active tracking", async () => {
  for (const replica of [{ budgetAuthority: "provider", trackUsageCosts: true }, { budgetAuthority: "openwork", trackUsageCosts: false }]) {
    let checks = 0
    const { harness, send } = app({ upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: { ...replica, lastSyncedAt: "stale" } }, null, {
      providerId: "truefoundry", rejectUnpriced: true,
      loadTrueFoundryEnforcement: async () => { checks++; return { budgetAuthority: "openwork", trackUsageCosts: true, status: "active" } },
    })
    assert.equal((await send()).status, 503)
    assert.deepEqual(harness.priced, [false])
    assert.equal(checks, 1)
    assert.equal(harness.sent.length, 0)
  }
})

test("a budget denial retains reported zero and never estimates omitted spend", async () => {
  for (const costInUSD of [0, undefined]) {
    const selectedModel = "openai/direct"
    const { harness, send } = app({ upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry: { trackUsageCosts: true } }, { input: 4, output: 4 }, {
      providerId: "truefoundry", selectedModel,
      upstream: () => Response.json({ model: selectedModel, error: { type: "BudgetLimitError" }, usage: { prompt_tokens: 5, completion_tokens: 1, costInUSD } },
        { status: 429, headers: { "x-tfy-resolved-model": selectedModel } }),
    })
    const response = await send()
    assert.equal(response.headers.get("x-openwork-error-code"), PROVIDER_BUDGET_ERROR_CODE)
    await response.text()
    const entry = await settled(harness)
    assert.equal(entry?.cost_micro_usd, costInUSD ?? null)
    assert.equal(entry?.metadata?.cost_source, costInUSD === 0 ? "upstream" : "unknown")
    assert.equal(entry?.metadata?.resolved_model, selectedModel)
  }
})
