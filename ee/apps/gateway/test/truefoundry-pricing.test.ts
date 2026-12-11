import assert from "node:assert/strict"
import { test } from "node:test"
import {
  createAnthropicMessagesSseUsageParser, createOpenAiResponsesSseUsageParser,
  parseAnthropicMessagesJsonUsage, parseOpenAiResponsesJsonUsage,
} from "@openwork-ee/gateway-protocols"
import { estimateCostMicroUsd, fixedModelPricing, trueFoundryRequestPricing, type ModelPrice } from "../src/pricing.js"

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
