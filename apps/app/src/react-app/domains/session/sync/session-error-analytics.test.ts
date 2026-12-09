import assert from "node:assert/strict";
import { test } from "node:test";
import { presentOpencodeSessionError, taskRunErrorAnalytics } from "./session-error";

const requestId = "0123456789abcdef0123456789abcdef";
const model = (providerId: string) => ({ providerId, modelId: "test-model" });
function apiError(statusCode: number, code?: string, source?: string) {
  return { name: "APIError", data: { statusCode, message: "raw text /private/path test@example.org",
    responseBody: JSON.stringify({ error: { code, source, request_id: requestId } }) } };
}
const analytics = (error: unknown, provider: string, route = provider) =>
  taskRunErrorAnalytics(error, presentOpencodeSessionError(error), model(provider), model(route));

test("preserves the generic UI kind while splitting known allowance and access walls", () => {
  const limit = analytics(apiError(429, "openwork_models_allowance_reached", "openwork_models"), "openwork");
  assert.equal(limit.error_kind, "generic");
  assert.equal(limit.reason, "allowance_exhausted");
  assert.equal(limit.responsible, "openwork");
  assert.equal(limit.http_status, 429);
  assert.equal(limit.gateway_request_id, requestId);
  const wall = analytics({ data: { status: 403, code: "free_not_enrolled" } }, "openwork-free");
  assert.equal(wall.error_kind, "generic");
  assert.equal(wall.reason, "auto_access_wall");
  assert.equal(wall.responsible, "openwork");
  const unknown = analytics({ data: { code: "untrusted_name", message: "unknown /private/path" } }, "openwork");
  assert.equal(unknown.reason, "unknown");
  assert.equal(unknown.error_code, null);
  assert.equal(unknown.responsible, "unknown");
  assert.doesNotMatch(JSON.stringify([limit, wall, unknown]), /raw text|private\/path|test@example.org|untrusted_name/);
});

test("attributes a rate limit or rejected key to the route, not the model named in error text", () => {
  for (const status of [401, 429]) {
    assert.equal(analytics(apiError(status), "direct-provider").responsible, "user_account");
    assert.equal(analytics(apiError(status), "direct-provider", "openwork-free").responsible, "openwork");
    assert.equal(analytics(apiError(status), "ipr_fixture").responsible, "openwork");
    assert.equal(analytics(apiError(status), "ollama").responsible, "unknown");
  }
  assert.equal(analytics(apiError(503), "direct-provider").responsible, "provider");
  assert.equal(analytics(apiError(503, "upstream_unavailable"), "openwork").responsible, "provider");
  assert.equal(analytics(apiError(429, "upstream_rate_limited"), "openwork").responsible, "provider");
});

test("managed gateway codes and numeric HTTP status can be extracted from a wrapped error", () => {
  const wrapped = new Error(`Provider request failed with HTTP 401: ${JSON.stringify({ error: { code: "provider_authentication_failed", source: "openwork_gateway", request_id: requestId } })}`);
  const mapped = analytics(wrapped, "ipr_fixture");
  assert.equal(mapped.reason, "gateway_provider_authentication_failed");
  assert.equal(mapped.error_code, "provider_authentication_failed");
  assert.equal(mapped.responsible, "openwork");
  assert.equal(mapped.http_status, 401);
  assert.equal(mapped.gateway_request_id, requestId);
  assert.equal(analytics(apiError(401, "EXPIRED_API_KEY"), "direct-provider").error_code, "api_key_expired");
});

test("names common provider HTTP failures that arrive without a recognised code", () => {
  const cases = [
    [404, "direct-provider", "model_unavailable", "unknown"],
    [410, "direct-provider", "model_unavailable", "unknown"],
    [400, "ollama", "request_rejected", "unknown"],
    [402, "direct-provider", "allowance_exhausted", "user_account"],
    [402, "ollama-cloud", "allowance_exhausted", "unknown"],
  ] as const;
  for (const [status, provider, reason, responsible] of cases) {
    const result = analytics(apiError(status), provider);
    assert.equal(result.error_kind, "generic");
    assert.equal(result.http_status, status);
    assert.equal(result.reason, reason);
    assert.equal(result.responsible, responsible);
    assert.equal(result.error_code, null);
  }
  assert.equal(analytics(apiError(418), "direct-provider").reason, "unknown");
  assert.equal(analytics(new Error("Provider request failed with HTTP 404"), "direct-provider").reason, "model_unavailable");
});
