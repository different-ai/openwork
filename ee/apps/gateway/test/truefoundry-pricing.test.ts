import assert from "node:assert/strict"
import { test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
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
    assert.equal(pricing.getRouteUpperBoundPrice?.("truefoundry", modelId), null)
  }
})

test("route upper bound includes each target's effective cache rates and context tiers", () => {
  const modelId = "routes/production"
  const pricingTargets = [
    { target: "first/model-a", cost: { input: 2, output: 8, cache_read: 0.5, context_over_200k: { input: 6, output: 12 } } },
    { target: "second/model-b", cost: { input: 4, output: 6, reasoning: 10, tiers: [{ tier: { type: "context", size: 250_000 }, input: 5, output: 14 }] } },
  ]
  const pricing = trueFoundryRequestPricing({ truefoundry: { upstream: [{ id: modelId, config: { pricingTargets } }] } }, modelId, {})
  const bound = pricing.getRouteUpperBoundPrice?.("truefoundry", modelId)
  assert.deepEqual(bound, {
    input: 4, output: 8, cacheRead: 4, cacheWrite: 4, reasoning: 10,
    contextTiers: [
      { above: 200_000, price: { input: 6, output: 12, cacheRead: 4, cacheWrite: 6, reasoning: 12 } },
      { above: 250_000, price: { input: 6, output: 14, cacheRead: 5, cacheWrite: 6, reasoning: 12 } },
    ],
  })
  assert.equal(pricing.getRouteUpperBoundPrice?.("truefoundry", "routes/other"), null)
  assert.equal(pricing.getRouteUpperBoundPrice?.("litellm", modelId), null)
})

test("upper-bound settlement accounts for Messages cache reads and writes and Responses cache reads", async () => {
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
  for (const [protocol, parsed, expected] of [["anthropic_messages", messages, 9400], ["openai_responses", responses, 7600]] as const) {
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
    await recorder.finish({ status: 200, outcome: "ok" })
    const [row] = rows
    assert.equal(row?.cache_read_tokens, 200)
    assert.equal(row?.cache_write_tokens, protocol === "anthropic_messages" ? 100 : null)
    assert.equal(row?.cost_micro_usd, expected)
    assert.equal(row?.metadata?.cost_source, "route_upper_bound_estimate")
    assert.equal(row?.metadata?.cost_complete, true)
    assert.equal(row?.metadata?.response_model, modelId)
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
