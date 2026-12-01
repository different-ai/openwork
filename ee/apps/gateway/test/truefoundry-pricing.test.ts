import assert from "node:assert/strict"
import { test } from "node:test"
import { estimateCostMicroUsd, fixedModelPricing, type ModelPrice } from "../src/pricing.js"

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
