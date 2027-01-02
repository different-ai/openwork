import assert from "node:assert/strict"
import { test } from "node:test"
import { classifyProviderFailure as classify, failureCode } from "../src/credential-health.js"

test("a status alone, a spend limit, a transient failure or an untrusted nested payload never marks a key", () => {
  for (const status of [400, 401, 402, 403, 404, 429, 500, 502, 503]) {
    for (const body of [undefined, "invalid api key", { error: { message: "forbidden" } },
      { error: { message: "Your budget is exhausted", type: "insufficient_quota" } },
      { code: "invalid_api_key", error: { type: "rate_limit_error" } },
      { error: { code: "openwork_gateway_key_rejected", source: "openwork_gateway" } },
      { error: { details: [{ message: "Invalid api key" }] } }]) {
      assert.equal(classify(status, body, "api_key"), null)
    }
  }
  for (const status of [200, 404, 429, 502]) {
    assert.equal(classify(status, { error: { code: "invalid_api_key" } }, "api_key"), null)
  }
})

test("classifies only explicit provider evidence, distinguishing credentials from account and model access", () => {
  assert.equal(classify(401, { error: { code: "invalid_api_key" } }, "api_key"), "key_rejected")
  assert.equal(classify(401, { error: { type: "authentication_error", message: "invalid x-api-key" } }, "api_key_map"), "key_rejected")
  assert.equal(classify(400, { error: { details: [{ reason: "API_KEY_INVALID" }] } }, "api_key"), "key_rejected")
  assert.equal(classify(403, {}, "aws_keys", "UnrecognizedClientException:provider"), "key_rejected")
  assert.equal(classify(403, {}, "aws_sso", "ExpiredTokenException"), "sign_in_required")
  assert.equal(classify(401, { error: { status: "UNAUTHENTICATED" } }, "oauth_google"), "sign_in_required")
  assert.equal(classify(401, { error: { code: "invalid_api_key" } }, "oauth_google"), null)
  assert.equal(classify(401, { error: { code: "invalid_token" } }, "api_key"), null)
  assert.equal(classify(403, { error: { code: "model_access_denied" } }, "api_key"), "model_denied")
  assert.equal(classify(404, { error: { code: "model_not_found" } }, "api_key"), "model_denied")
  assert.equal(classify(429, { error: { code: "insufficient_quota" } }, "api_key"), "out_of_credit")
  assert.equal(classify(400, { error: { message: "Your credit balance is too low" } }, "api_key"), "out_of_credit")
  assert.equal(failureCode("key_rejected", true), "openwork_gateway_member_key_rejected")
  assert.equal(failureCode("out_of_credit", false), "openwork_gateway_out_of_credit")
  assert.equal(failureCode("model_denied", false), "openwork_gateway_model_denied")
})
