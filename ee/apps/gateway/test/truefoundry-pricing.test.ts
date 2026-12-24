import assert from "node:assert/strict"
import { test } from "node:test"
import { Hono } from "hono"
import { gatewayAccountingUnavailableResponse } from "@openwork/types/den/gateway-usage-limits"
import type { GatewayAccessRow } from "../src/provider-access.js"
import type { InferenceAuthVariables } from "../src/middleware/inference-auth.js"
import type { OrganizationVariables } from "../src/middleware/org-context.js"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { TRUEFOUNDRY_MAX_TOKEN_COUNTER, TRUEFOUNDRY_ROUTE_TARIFF_CHECK_VERSION } from "@openwork-ee/gateway-catalog/truefoundry"
import { isGatewayUsageAccountable } from "../src/usage-limits.js"
import {
  createAnthropicMessagesSseUsageParser, createOpenAiResponsesSseUsageParser,
  parseAnthropicMessagesJsonUsage, parseOpenAiResponsesJsonUsage,
} from "@openwork-ee/gateway-protocols"
import { estimateCostMicroUsd, fixedModelPricing, trueFoundryRequestPricing, type ModelPrice } from "../src/pricing.js"
import { createRequestLogRecorder, type GatewayRequestLogRow } from "../src/request-log.js"

const price: ModelPrice = { input: 0.1, output: 0.5, cacheRead: null, cacheWrite: null, reasoning: null }

test("TrueFoundry estimates cost when the response omits the selected model's account prefix", () => {
  const pricing = fixedModelPricing("truefoundry", "openai/gpt-6-luna", price)
  const cost = estimateCostMicroUsd({
    providerId: "truefoundry",
    modelId: "gpt-6-luna",
    inputTokens: 1000,
    outputTokens: 50,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningTokens: null,
  }, pricing)

  assert.equal(cost, 125)
  assert.equal(pricing.getModelPrice("truefoundry", "openai/gpt-6-luna"), price)
  assert.equal(pricing.getModelPrice("truefoundry", "another-account/gpt-6-luna"), null)
  assert.equal(pricing.getModelPrice("truefoundry", "gpt-5.5"), null)
})

test("TrueFoundry strips only the account and keeps the upstream model's namespace", () => {
  const pricing = fixedModelPricing("truefoundry", "account/vendor/model", price)
  assert.equal(pricing.getModelPrice("truefoundry", "vendor/model"), price)
  assert.equal(pricing.getModelPrice("truefoundry", "model"), null)
})

test("account prefix matching is specific to the selected TrueFoundry provider", () => {
  const pricing = fixedModelPricing("litellm", "openai/gpt-6-luna", price)
  assert.equal(pricing.getModelPrice("litellm", "gpt-6-luna"), null)
  assert.equal(pricing.getModelPrice("truefoundry", "openai/gpt-6-luna"), null)
})

test("route admission rejects empty and incomplete discovery even if the grant carries an old price", () => {
  const modelId = "routes/production"
  const cost = { input: 2, output: 8 }
  for (const pricingTargets of [[], [{ target: "first/model-a", cost }, { target: "second/model-b", cost: null }]]) {
    const pricing = trueFoundryRequestPricing({ truefoundry: { upstream: [{ id: modelId, config: { pricingTargets } }] } }, modelId, { cost })
    assert.equal(pricing.getModelPrice("truefoundry", modelId), null)
  }
})

test("identified target settlement accounts for Messages cache reads and writes and Responses cache reads", async () => {
  const modelId = "routes/production"
  const pricingTargets = [
    { target: "first/model-a", cost: { input: 2, output: 8, cache_read: 1, cache_write: 10 } },
    { target: "second/model-b", cost: { input: 4, output: 6, cache_read: 2, cache_write: 5 } },
  ]
  const pricing = trueFoundryRequestPricing({ truefoundry: { upstream: [{ id: modelId, config: { pricingTargets } }] } }, modelId, {})
  const messages = parseAnthropicMessagesJsonUsage({ model: modelId, usage: {
    input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 200, cache_creation_input_tokens: 100,
  } })
  const responses = parseOpenAiResponsesJsonUsage({ model: modelId, usage: {
    input_tokens: 1000, output_tokens: 500, input_tokens_details: { cached_tokens: 200 },
  } })
  for (const [protocol, parsed, expected] of [["anthropic_messages", messages, 7200], ["openai_responses", responses, 5800]] as const) {
    const rows: GatewayRequestLogRow[] = []
    const recorder = createRequestLogRecorder({
      insertRequestLog: async () => {},
      updateRequestLog: async (row) => { rows.push(row); return true },
      reporter: { request: () => {}, handledError: () => {} },
    })
    recorder.start({
      identity: {
        kind: "gateway", keySource: "member", gatewayKeyId: createDenTypeId("gatewayKey"),
        organizationId: createDenTypeId("organization"), orgMembershipId: createDenTypeId("member"),
      },
      openworkRequestId: `fixture-${protocol}`, route: "org_provider", protocol, upstreamProviderId: "truefoundry",
      upstreamHost: "gateway.example.com", upstreamPath: protocol === "anthropic_messages" ? "/v1/messages" : "/v1/responses",
      method: "POST", requestedModel: modelId, upstreamModel: modelId, stream: false, pricing, spendTracking: true,
    })
    recorder.setUsage({ ...parsed, upstreamModel: parsed.model, usageSource: "json" })
    await recorder.finish({ status: 200, outcome: "ok", resolvedModel: "first/model-a" })
    const [row] = rows
    assert.equal(row?.cache_read_tokens, 200)
    assert.equal(row?.cache_write_tokens, protocol === "anthropic_messages" ? 100 : null)
    assert.equal(row?.cost_micro_usd, expected)
    assert.equal(row?.metadata?.cost_source, "catalog_estimate")
    assert.equal(row?.metadata?.cost_complete, true)
    assert.equal(row?.metadata?.response_model, modelId)
  }
})

const privateAccounting = {
  providerId: "truefoundry", modelId: "fixture/private", upstreamOrigin: "https://gateway.example.com",
  upstreamPath: "/v1/chat/completions", protocol: "openai_chat" as const, deferred: false,
}
const privateUsage = {
  providerId: privateAccounting.providerId, modelId: privateAccounting.modelId,
  inputTokens: 1000, outputTokens: 200, cacheReadTokens: 100, cacheWriteTokens: 20, reasoningTokens: null,
}
const listedCost = { cost: { input: 1, output: 2 } }

function savedTrueFoundryPrice(modelId: string, config: Record<string, unknown>) {
  return trueFoundryRequestPricing({ truefoundry: { upstream: [{ id: modelId, config }] } }, modelId, listedCost)
}

test("private rates and quarantine are validated before hard-limit admission even with stale public grant pricing", () => {
  const { modelId } = privateAccounting
  for (const config of [
    ...[Infinity, 1e16, -1, "1", null].map((input) => ({ privatePricing: { cost: { input, output: 2 } } })),
    { privatePricing: { cost: { input: 1, output: 2, cache_read: 1e16 } } },
    { privatePricing: { cost: { input: 1, output: 2, cache_write: 1e16 } } },
    { privatePricing: { cost: { input: 1, output: 2, tiers: [] } } },
    { pricingSource: "provider_manifest" }, { pricingSource: "private_unsupported" },
    { legacyPricingEvidence: { cost: listedCost.cost } },
  ]) {
    for (const saved of [config, { pricingTargets: [{ target: "one/model", ...listedCost, ...config }, { target: "two/model", ...listedCost }] }]) {
      const pricing = savedTrueFoundryPrice(modelId, { ...listedCost, ...saved })
      assert.equal(isGatewayUsageAccountable(privateAccounting, pricing), false)
      assert.equal(estimateCostMicroUsd(privateUsage, pricing), null)
    }
  }
})

test("hard-limit preflight returns 503 with zero dispatches for unverified rates", async () => {
  process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
  process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
  const { registerGatewayRoutes, gatewayPathPrefix } = await import("../src/gateway.js")
  const { modelId } = privateAccounting
  const id = createDenTypeId("inferenceProvider")
  const organizationId = createDenTypeId("organization")
  const orgMembershipId = createDenTypeId("member")
  const gatewayKeyId = createDenTypeId("gatewayKey")
  const group = createDenTypeId("gatewayModelGroup")
  const setId = createDenTypeId("gatewayCredentialSet")
  const now = new Date()
  const access: GatewayAccessRow = {
    grant: { id: createDenTypeId("inferenceProviderAccess"), gateway_provider_id: id, model_group_id: group, credential_set_id: setId, audience_key: "organization", org_membership_id: null, team_id: null, created_at: now },
    group: { id: group, gateway_provider_id: id, name: "Fixture", description: null, status: "active", created_at: now, updated_at: now },
    credentialSet: { id: setId, gateway_provider_id: id, created_by_org_membership_id: null, name: "Fixture", credential_mode: "member", oauth_client_id: null, oauth_client_secret: null, oauth_tenant_id: null, aws_sso: null, status: "active", created_at: now, updated_at: now },
    model: { id: createDenTypeId("inferenceProviderModel"), gateway_provider_id: id, model_id: modelId, name: "Fixture", model_config: listedCost, created_at: now },
  }
  const app = new Hono<{ Variables: InferenceAuthVariables & OrganizationVariables }>()
  app.use("*", async (c, next) => {
    c.set("inference", { kind: "gateway", keySource: "member", organizationId, orgMembershipId, gatewayKeyId })
    c.set("organization", { id: organizationId, metadata: null })
    c.set("openworkRequestId", "owr_fixture")
    await next()
  })
  let dispatches = 0
  let admissions = 0
  const truefoundry: Record<string, unknown> = { trackUsageCosts: true, catalog: [] }
  const credential = { id: createDenTypeId("inferenceProviderCredential"), kind: "api_key" as const, secret: "tfy_pat_fixture", expires_at: null, status: "active" as const }
  registerGatewayRoutes(app, {
    loadGatewayProvider: async () => ({ id, organization_id: organizationId, provider_id: "truefoundry", status: "active",
      provider_config: { npm: "@ai-sdk/openai-compatible" }, settings: { upstreamBaseUrl: "https://gateway.example.com/v1", truefoundry } }),
    loadGatewayAccess: async () => [access],
    loadProviderCredential: async () => credential,
    checkUsage: async (input) => { admissions++; return isGatewayUsageAccountable(input, null) ? null : gatewayAccountingUnavailableResponse() },
    fetch: async () => { dispatches++; return Response.json({ model: modelId, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } }) },
    insertRequestLog: async () => {}, updateRequestLog: async () => true, reporter: { request: () => {}, handledError: () => {} },
  })
  const send = () => app.request(`${gatewayPathPrefix}/${id}/chat/completions`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: modelId, messages: [{ role: "user", content: "Hello" }] }),
  })
  const priceConfig = (input: number) => ({ privatePricing: { cost: { input, output: 2 } } })
  const target = { target: "openai/model-a", ...listedCost,
    pricingIdentity: { provider: "openai", nativeId: "model-a", hint: "openai", account: "openai" } }
  const legacyPrivateRoute = { pricingProvenance: "integration", pricingVerifiedAt: now.getTime() - 1000,
    pricingTargets: [{ target: "openai/model-a", pricingSource: "provider_manifest", ...priceConfig(1) }] }
  const legacyRows = [{ id: modelId, name: modelId, config: legacyPrivateRoute }]
  const { planTrueFoundryCatalog } = await import("../../den-api/src/llm/truefoundry.js")
  const { catalog: afterTimeout } = await planTrueFoundryCatalog({
    requireAdmin: async () => {},
    listChatModels: async () => [{ id: modelId, virtual: true }],
    listModelIntegrations: async () => ({ status: "unavailable", reason: "timeout" }),
  }, "fixture-admin", async () => [], legacyRows, () => now.getTime())
  const unpriced = [
    undefined, [],
    legacyRows, afterTimeout,
    [{ id: modelId, config: { ...legacyPrivateRoute, pricingDegraded: true } }],
    [{ id: modelId, config: { ...legacyPrivateRoute, routeTariffCheckVersion: 0 } }], [{ id: modelId, config: listedCost }],
    [{ id: modelId, config: { legacyPricingEvidence: listedCost } }],
    [{ id: modelId, config: { ...listedCost, pricingSource: "private_unsupported" } }],
    [{ id: modelId, config: priceConfig(1e16) }],
    [{ id: modelId, config: { ...listedCost, routePricingUnsupported: true, pricingTargets: [target] } }],
    [{ id: modelId, config: { ...listedCost, pricingTargets: [target, { target: "openai/retired", cost: null }], pricingVerifiedAt: now.getTime() - 1000, pricingDegraded: true } }],
    [{ id: modelId, config: { ...listedCost, pricingProvenance: "integration", pricingIdentity: { provider: "azure", hint: "azure-openai", nativeId: "deployment", foundationModel: null } } }],
  ]
  for (const upstream of unpriced) {
    truefoundry.upstream = upstream
    const response = await send()
    assert.equal(response.status, 503)
    assert.equal(response.headers.get("x-openwork-error-code"), "openwork_gateway_accounting_unavailable")
    assert.equal(dispatches, 0)
  }
  for (const config of [priceConfig(1), { ...legacyPrivateRoute, routeTariffCheckVersion: TRUEFOUNDRY_ROUTE_TARIFF_CHECK_VERSION }]) {
    truefoundry.upstream = [{ id: modelId, config }]
    assert.equal((await send()).status, 200)
  }
  assert.equal(dispatches, 2)
  assert.equal(admissions, unpriced.length + 2)
})

test("private flat rate is safely representable at the accounting bounds", () => {
  const count = TRUEFOUNDRY_MAX_TOKEN_COUNTER
  const maxRate = 838_860
  const applyRate = (input: number) => savedTrueFoundryPrice(privateAccounting.modelId, { privatePricing: { cost: { input, output: input, cache_read: input, cache_write: input } } })
  const atLimit = applyRate(maxRate)
  assert.equal(isGatewayUsageAccountable(privateAccounting, atLimit), true)
  assert.equal(isGatewayUsageAccountable(privateAccounting, applyRate(maxRate + 1)), false)
  const usage = { ...privateUsage, protocol: "anthropic_messages" as const, inputTokens: count, outputTokens: count, cacheReadTokens: count, cacheWriteTokens: count }
  assert.equal(estimateCostMicroUsd(usage, atLimit), 4 * count * maxRate)
  assert.equal(estimateCostMicroUsd({ ...usage, inputTokens: count + 1 }, atLimit), null)
  assert.equal(estimateCostMicroUsd({ ...privateUsage, outputTokens: 1.5 }, atLimit), null)
})

test("valid direct and uniform private tariffs settle in micro-USD; reported zero wins", async () => {
  const privatePricing = { cost: { input: 5, output: 12, cache_read: 2, cache_write: 15 } }
  const row = { privatePricing, pricingSource: "provider_manifest" }
  const modelId = privateAccounting.modelId
  for (const config of [row, { routeTariffCheckVersion: TRUEFOUNDRY_ROUTE_TARIFF_CHECK_VERSION,
    pricingTargets: [{ target: "one/model", ...row }, { target: "two/model", ...row }] }]) {
    const pricing = savedTrueFoundryPrice(modelId, config)
    assert.equal(isGatewayUsageAccountable(privateAccounting, pricing), true)
    // 880 uncached input × 5 + 200 output × 12 + 100 read × 2 + 20 write × 15.
    assert.equal(estimateCostMicroUsd(privateUsage, pricing), 7300)
    for (const reported of [null, 0]) {
      const rows: GatewayRequestLogRow[] = []
      const recorder = createRequestLogRecorder({
        insertRequestLog: async () => {},
        updateRequestLog: async (row) => { rows.push(row); return true },
        reporter: { request: () => {}, handledError: () => {} },
      })
      recorder.start({
        identity: { kind: "gateway", keySource: "member", gatewayKeyId: createDenTypeId("gatewayKey"), organizationId: createDenTypeId("organization"), orgMembershipId: createDenTypeId("member") },
        openworkRequestId: "fixture-private-rate", route: "org_provider", protocol: "openai_chat", upstreamProviderId: "truefoundry",
        upstreamHost: "gateway.example.com", upstreamPath: "/v1/chat/completions", method: "POST", requestedModel: modelId, upstreamModel: modelId,
        stream: false, pricing, spendTracking: true,
      })
      recorder.setUsage({ ...privateUsage, upstreamModel: modelId, usageSource: "json", costUsd: reported })
      await recorder.finish({ status: 200, outcome: "ok" })
      assert.equal(rows[0]?.cost_micro_usd, reported ?? 7300)
      assert.equal(rows[0]?.metadata?.cost_source, reported === null ? "provider_manifest" : "upstream")
    }
  }
})

test("Responses and Messages retain a router's reported final cost in JSON and SSE", () => {
  const response = { model: "route", usage: { input_tokens: 10, output_tokens: 20, cost: 0.014 } }
  assert.equal(parseOpenAiResponsesJsonUsage(response).costUsd, 0.014)
  assert.equal(parseAnthropicMessagesJsonUsage(response).costUsd, 0.014)

  const responses = createOpenAiResponsesSseUsageParser()
  responses.push(`data: ${JSON.stringify({ type: "response.completed", response })}\n\n`)
  assert.equal(responses.result().costUsd, 0.014)

  const messages = createAnthropicMessagesSseUsageParser()
  messages.push(`data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 10, cost: 0 } } })}\n\n`)
  assert.equal(messages.result().costUsd, null)
  messages.push(`data: ${JSON.stringify({ type: "message_delta", usage: response.usage })}\n\n`)
  assert.equal(messages.result().costUsd, 0.014)
})
