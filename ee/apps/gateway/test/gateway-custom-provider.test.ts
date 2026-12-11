// Forwarding for custom OpenAI-compatible providers:
// the saved address is the only upstream, it is re-checked on every request,
// and usage is priced from the saved model's cost when it has one.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createTrueFoundryClient, planTrueFoundryCatalog } from "../../den-api/src/llm/truefoundry.js"
import { gatewayAccountingUnavailableResponse } from "@openwork/types/den/gateway-usage-limits"
import { Hono } from "hono"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import type { GatewayAccessRow } from "../src/provider-access.js"
import type { GatewayCredential, GatewayProvider } from "../src/provider-credentials.js"
import type { GatewayRequestLogRow } from "../src/request-log.js"
import type { InferenceAuthVariables } from "../src/middleware/inference-auth.js"
import type { OrganizationVariables } from "../src/middleware/org-context.js"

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
    group: { id: groupId, gateway_provider_id: providerId, name: "Default", description: null, status: "active", created_at: now, updated_at: now },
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
  providerId?: string
  selectedModel?: string
  responseModel?: string | null
  reportedCost?: number
  costInUSD?: number
  resolvedModel?: string
  missingTokens?: boolean
  stream?: boolean
  rejectUnpriced?: boolean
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
    c.set("openworkRequestId", "owr_fixture")
    c.set("organization", { id: organizationId, metadata: null })
    await next()
  })
  registerGatewayRoutes(api, {
    fetch: async (input, init) => {
      harness.sent.push(new Request(input, init))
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
    updateRequestLog: async (log) => { harness.logs.push(log); return true },
    reporter: { request: () => {}, handledError: () => {} },
    checkUsage: async (input) => {
      harness.priced.push(input.priced)
      return usage.rejectUnpriced && !isGatewayUsageAccountable(input, null) ? gatewayAccountingUnavailableResponse() : null
    },
    loadGatewayProvider: async () => ({ ...provider(settings), provider_id: usage.providerId ?? "openwork-custom" }),
    loadGatewayAccess: async () => [row],
    loadProviderCredential: async () => credential,
    // A models.dev entry under the reserved id must not give custom rows an address.
    catalog: createProviderCatalog({ "openwork-custom": { npm: "@ai-sdk/openai-compatible", api: "https://models-dev.example/v1", env: [] } }),
    now: () => now,
  })
  const send = () => api.request(`${gatewayPathPrefix}/${providerId}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: selectedModel, stream: usage.stream, ...(usage.stream ? { stream_options: { include_usage: true } } : {}), messages: [{ role: "user", content: "hi" }] }),
  })
  return { harness, send }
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
      if (url.pathname.endsWith("/users/register")) return Response.json({})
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
