import assert from "node:assert/strict"
import { test } from "node:test"

process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const { isGatewayUsageAccountable, isFreeTokenCount } = await import("../src/usage-limits.js")

const unpriced = { getModelPrice: () => null }
const request = (upstreamPath: string, tokenCount: boolean) => ({
  protocol: "passthrough" as const, providerId: "google-vertex", modelId: "gemini-example",
  upstreamOrigin: "https://aiplatform.googleapis.com", upstreamPath, deferred: false, tokenCount,
})

test("token counting is recognised only on the Google and Anthropic routes that do not charge for it", () => {
  assert.equal(isFreeTokenCount("google_vertex", "/v1/projects/p/locations/global/publishers/google/models/gemini-example:countTokens"), true)
  assert.equal(isFreeTokenCount("google", "/v1beta/models/gemini-example:countTokens"), true)
  assert.equal(isFreeTokenCount("anthropic", "/v1/messages/count_tokens"), true)
  assert.equal(isFreeTokenCount("microsoft_foundry", "/anthropic/v1/messages/count_tokens"), true)
  assert.equal(isFreeTokenCount("google_vertex", "/v1/projects/p/locations/global/publishers/google/models/gemini-example:embedContent"), false)
  assert.equal(isFreeTokenCount("anthropic", "/v1/messages"), false)
  assert.equal(isFreeTokenCount("openai_compatible", "/v1/messages/count_tokens"), false)
})

test("a token count is accountable without a price, and other unpriced pass-through requests are not", () => {
  assert.equal(isGatewayUsageAccountable(request("/v1/models/gemini-example:countTokens", true), unpriced), true)
  assert.equal(isGatewayUsageAccountable(request("/v1/models/gemini-example:embedContent", false), unpriced), false)
})
