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

function providerError(statusCode: number, error: Record<string, unknown>, message = "Provider request failed") {
  return { name: "APIError", data: { statusCode, message, responseBody: JSON.stringify({ error }) } };
}

test("names provider HTTP failures without a code, and says the status is the evidence", () => {
  const cases = [
    [400, "ollama", "request_rejected", "unknown"],
    [402, "direct-provider", "provider_payment_required", "user_account"],
    [402, "ollama-cloud", "provider_payment_required", "unknown"],
    [404, "direct-provider", "provider_not_found", "unknown"],
    [410, "direct-provider", "provider_resource_gone", "unknown"],
  ] as const;
  for (const [status, provider, reason, responsible] of cases) {
    const result = analytics(apiError(status), provider);
    assert.equal(result.error_kind, status === 402 ? "provider-payment-required" : status === 400 ? "provider-request-rejected" : "generic");
    assert.equal(result.http_status, status);
    assert.equal(result.reason, reason);
    assert.equal(result.reason_source, "http_status");
    assert.equal(result.responsible, responsible);
    assert.equal(result.error_code, null);
  }
  const teapot = analytics(apiError(418), "direct-provider");
  assert.equal(teapot.reason, "unknown");
  assert.equal(teapot.reason_source, "none");
  assert.equal(analytics(new Error("Provider request failed with HTTP 404"), "direct-provider").reason, "provider_not_found");
});

test("only calls a 404 or 410 a model problem when the provider's message names the model", () => {
  const missing = analytics(providerError(404, { message: "models/gemini-9 is not found for API version v1beta", status: "NOT_FOUND" }), "google");
  assert.equal(missing.reason, "model_unavailable");
  assert.equal(missing.reason_source, "http_status_and_message");
  assert.equal(missing.provider_error_type, "not_found");
  const retired = analytics(providerError(410, { message: "The model old-model has been deprecated" }), "opencode-go");
  assert.equal(retired.reason, "model_retired");
  const wrongAddress = analytics(providerError(404, { message: "Cannot POST /v2/chat" }), "direct-provider");
  assert.equal(wrongAddress.reason, "provider_not_found");
  assert.equal(wrongAddress.reason_source, "http_status");
});

test("a provider's billing failure never counts as an OpenWork allowance", () => {
  const credits = analytics(providerError(402, { message: "Insufficient credits", type: "insufficient_credits" }), "openrouter");
  assert.equal(credits.reason, "provider_payment_required");
  assert.equal(credits.provider_error_type, "insufficient_credits");
  const allowance = analytics(apiError(429, "openwork_models_allowance_reached", "openwork_models"), "openwork");
  assert.equal(allowance.reason, "allowance_exhausted");
  assert.equal(allowance.reason_source, "openwork_limit");
});

test("explicit codes and error kinds keep precedence over the status fallback", () => {
  const coded = analytics(providerError(404, { code: "model_not_found", message: "no such route" }), "direct-provider");
  assert.equal(coded.reason, "model_unavailable");
  assert.equal(coded.reason_source, "error_code");
  const rateLimited = analytics(apiError(429), "direct-provider");
  assert.equal(rateLimited.reason, "rate_limited");
  assert.equal(rateLimited.reason_source, "error_kind");
});

test("provider error types are kept only from a fixed list, so free text never reaches analytics", () => {
  assert.equal(analytics(providerError(400, { type: "invalid_request_error" }), "direct-provider").provider_error_type, "invalid_request_error");
  const leaky = analytics(providerError(400, { type: "user test@example.org /private/path" }), "direct-provider");
  assert.equal(leaky.provider_error_type, "other");
  assert.doesNotMatch(JSON.stringify(leaky), /test@example.org|private\/path/);
  assert.equal(analytics(apiError(400), "direct-provider").provider_error_type, null);
});

test("Groq request size wins over a shared throttle code, not a real 429", () => {
  const large = apiError(413, "rate_limit_exceeded");
  assert.equal(analytics(large, "groq").reason, "request_rejected");
  assert.match(presentOpencodeSessionError(large).description ?? "", /shorter/);
  assert.equal(analytics(apiError(429, "rate_limit_exceeded"), "groq").reason, "rate_limited");
});

test("Google daily quota is not a per-minute throttle", () => {
  const error = apiError(429);
  error.data.responseBody = JSON.stringify({ error: { details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }] } });
  assert.equal(analytics(error, "google").reason, "allowance_exhausted");
  assert.match(presentOpencodeSessionError(error).description ?? "", /reset/);
  error.data.responseBody = error.data.responseBody.replace("PerDay", "PerMinute");
  assert.equal(analytics(error, "google").reason, "rate_limited");
});

test("HTTP 200 alone does not diagnose a stream failure", () => {
  const error = apiError(200);
  assert.equal(analytics(error, "lmstudio").reason, "unknown");
  error.data.message = "No output generated. Check the stream for errors.";
  assert.equal(analytics(error, "lmstudio").reason, "provider_incomplete");
  error.data.message = "JSON parsing failed: malformed event";
  assert.equal(analytics(error, "lmstudio").reason, "output_invalid");
});

test("structured provider error types diagnose failures carried over HTTP 200", () => {
  const cases = [
    ["authentication_error", "provider_credentials"],
    ["rate_limit_error", "rate_limited"],
    ["overloaded_error", "provider_unavailable"],
  ] as const;
  for (const [type, reason] of cases) {
    const result = analytics(providerError(200, { type }), "direct-provider");
    assert.equal(result.reason, reason, type);
    assert.equal(result.provider_error_type, type);
    assert.equal(result.http_status, 200);
  }
});

test("transport cause codes distinguish dropped connections, timeouts, and DNS failures", () => {
  const cases = [
    ["ECONNRESET", "provider_connection_dropped"],
    ["ETIMEDOUT", "provider_timeout"],
    ["ENOTFOUND", "provider_unreachable"],
  ] as const;
  for (const [code, reason] of cases) {
    const error = new Error("Provider request failed", { cause: { code } });
    assert.equal(analytics(error, "direct-provider").reason, reason, code);
  }
});

test("unknown provider types and cause codes stay out of analytics", () => {
  const error = {
    ...providerError(200, { type: "authentication_error /private/type" }),
    cause: { code: "unrecognized /private/cause" },
  };
  const result = analytics(error, "direct-provider");
  assert.equal(result.reason, "unknown");
  assert.equal(result.reason_source, "none");
  assert.equal(result.provider_error_type, "other");
  assert.equal(result.error_code, null);
  assert.doesNotMatch(JSON.stringify(result), /private\/(?:type|cause)/);
});

test("a recognized provider code wins over the error type and transport cause", () => {
  const error = {
    ...providerError(200, { code: "model_not_found", type: "rate_limit_error" }),
    cause: { code: "ECONNRESET" },
  };
  const result = analytics(error, "direct-provider");
  assert.equal(result.reason, "model_unavailable");
  assert.equal(result.reason_source, "error_code");
  assert.equal(result.error_code, "model_not_found");
});

test("request rejections report only a fixed category for structured parameters", () => {
  for (const [param, issue] of [["tools[0].function.parameters", "tools"], ["tool_choice", "tools"],
    ["max_completion_tokens", "output_limit"], ["response_format", "response_format"], ["temperature", "sampling"],
    ["test@example.org", null], ["toolsForCustomer", null]] as const) {
    const error = apiError(400);
    error.data.responseBody = JSON.stringify({ error: { param, message: "test@example.org" } });
    const result = analytics(error, "direct-provider");
    assert.equal(result.request_issue, issue);
    assert.doesNotMatch(JSON.stringify(result), /test@example.org|Customer|parameters/);
    if (issue === "tools") assert.match(presentOpencodeSessionError(error).description ?? "", /tools/);
  }
  assert.equal(analytics(apiError(413, "rate_limit_exceeded"), "groq").request_issue, "request_size");
  assert.equal(analytics(apiError(429, "rate_limit_exceeded"), "groq").request_issue, null);
  assert.equal(analytics(apiError(400, "context_length_exceeded"), "groq").reason, "conversation_too_long");
  assert.equal(analytics(providerError(400, { type: "authentication_error" }), "direct-provider").reason, "provider_credentials");
});

test("an explicit local model tools rejection is safe to group even without a parameter", () => {
  const error = apiError(400);
  error.data.responseBody = JSON.stringify({ error: "registry.example/private/model does not support tools" });
  assert.equal(analytics(error, "ollama").request_issue, "tools");
  assert.doesNotMatch(JSON.stringify(analytics(error, "ollama")), /private/);
  error.data.responseBody = JSON.stringify({ error: "some other tools problem" });
  assert.equal(analytics(error, "ollama").request_issue, null);
});

test("valid HTTP evidence survives string, response and nested wrappers without trusting invalid status fields", () => {
  const cases = [
    [{ status: "503" }, "error"],
    [{ response: { status: 503 } }, "response"],
    [{ status: 0, cause: { status: 503 } }, "cause"],
    [{ data: { cause: { cause: { data: { statusCode: "503" } } } } }, "cause"],
    [{ status: 503, cause: { status: 401 } }, "error"],
    [{ message: "Provider request failed with HTTP 503" }, "message"],
  ] as const;
  for (const [fields, source] of cases) {
    const result = analytics({ name: "APIError", ...fields }, "direct-provider");
    assert.equal(result.http_status, 503);
    assert.equal(result.http_status_source, source);
    assert.equal(result.reason, "provider_unavailable");
  }
  for (const status of [0, 99, 1000, 500.1, "404 disabled", "4e2", "403.0", " 401 ", "bad status"]) {
    const result = analytics({ status, message: "Account 401, HTTP 5000" }, "direct-provider");
    assert.equal(result.http_status, null);
    assert.equal(result.http_status_source, "none");
    assert.equal(result.reason, "unknown");
  }
});

test("transport recovery preserves the difference between a failed connection and a response that stalled", () => {
  for (const [code, transport, reason, kind] of [
    ["ECONNREFUSED", "refused", "provider_unreachable", "provider-unreachable"],
    ["ENOTFOUND", "dns", "provider_unreachable", "provider-unreachable"],
    ["ECONNRESET", "reset", "provider_connection_dropped", "provider-connection-dropped"],
    ["UND_ERR_CONNECT_TIMEOUT", "connect_timeout", "provider_timeout", "provider-timeout"],
    ["UND_ERR_HEADERS_TIMEOUT", "headers_timeout", "provider_timeout", "provider-timeout"],
    ["UND_ERR_BODY_TIMEOUT", "body_timeout", "provider_incomplete", "provider-incomplete"],
    ["CERT_HAS_EXPIRED", "tls", "provider_unreachable", "provider-unreachable"],
  ]) {
    const error = { code: "private-wrapper", cause: { cause: { data: { code, message: "private URL" } } } };
    const result = analytics(error, "direct-provider");
    assert.equal(result.reason, reason, code);
    assert.equal(result.transport_failure, transport);
    assert.equal(result.error_kind, kind);
    assert.equal(result.http_status, null);
    assert.doesNotMatch(JSON.stringify(result), /private/);
    if (transport === "tls") assert.match(presentOpencodeSessionError(error).description ?? "", /certificate/i);
  }
});

test("unknown, cyclic and too-deep causes stay bounded, explicit refusals win", () => {
  const cycle: { cause?: unknown } = {};
  cycle.cause = cycle;
  const deep = { cause: { cause: { cause: { cause: { cause: { status: 503, code: "ECONNRESET" } } } } } };
  for (const error of [deep, cycle, { cause: { code: "private token" } }]) {
    const result = analytics(error, "direct-provider");
    assert.equal(result.reason, "unknown");
    assert.equal(result.http_status, null);
    assert.equal(result.transport_failure, null);
  }
  const refused = { ...apiError(401), cause: { cause: { code: "UND_ERR_BODY_TIMEOUT" } } };
  assert.equal(analytics(refused, "direct-provider").reason, "provider_credentials");
  assert.equal(presentOpencodeSessionError(refused).kind, "provider-credentials");
});

test("method and validation rejections offer a specific change without continuing the same request", () => {
  for (const [status, param, topic] of [[405, "private", "endpoint"], [422, "tools[0]", "tools"]] as const) {
    const error = providerError(status, { param, message: "private detail" });
    const display = presentOpencodeSessionError(error);
    const result = analytics(error, "direct-provider");
    assert.equal(display.kind, "provider-request-rejected");
    assert.equal(display.recoveryPrompt, null);
    assert.match(display.description ?? "", new RegExp(topic));
    assert.equal(result.reason, "request_rejected");
    assert.equal(result.request_issue, topic);
    assert.doesNotMatch(JSON.stringify([result, display.title, display.description]), /private/);
  }
});

test("a structured 200 failure says what the provider reported without presuming a broken stream", () => {
  const invalid = providerError(200, { type: "invalid_request_error", param: "temperature" });
  const error = providerError(200, { type: "api_error" });
  assert.equal(analytics(invalid, "openai").reason, "request_rejected");
  assert.equal(analytics(invalid, "openai").request_issue, "sampling");
  assert.equal(presentOpencodeSessionError(invalid).recoveryPrompt, null);
  assert.equal(analytics(error, "openai").reason, "provider_response_error");
  assert.equal(analytics(error, "openai").reason_source, "provider_error_type");
  assert.equal(analytics(apiError(200), "direct-provider").reason, "unknown");
});

test("a missing API route containing a model path does not invalidate the selected model", () => {
  const route = providerError(404, { message: "Route /v1/models/gemini:generateContent not found" });
  assert.equal(analytics(route, "google").reason, "provider_not_found");
  assert.notEqual(presentOpencodeSessionError(route).kind, "model-unavailable");
  const model = providerError(404, { message: "models/gemini is not found for API version v1beta, or is not supported for generateContent" });
  assert.equal(analytics(model, "google").reason, "model_unavailable");
  assert.equal(presentOpencodeSessionError(model).kind, "model-unavailable");
});

test("native errors retain only bounded transport details and valid response statuses", async () => {
  const { mapV2SessionError } = await import("@/app/lib/opencode-v2-adapter");
  for (const [raw, expected] of [
    [{ message: "Failed", data: { cause: { code: "UND_ERR_CONNECT_TIMEOUT", stack: "private text" } } }, "provider_timeout"],
    [{ message: "Failed", status: 0, response: { status: "503" } }, "provider_unavailable"],
    [{ message: "Failed", cause: { cause: { response: { status: 503 } } } }, "provider_unavailable"],
    [{ message: "Failed", cause: { code: "private text" } }, "unknown"],
  ] as const) {
    const mapped = mapV2SessionError(raw);
    assert.equal(analytics(mapped, "direct-provider").reason, expected);
    assert.doesNotMatch(JSON.stringify(mapped), /private text/);
  }
});

test("an explicit stream timeout after receiving headers retains the real status and recovery action", async () => {
  const { mapV2SessionError } = await import("@/app/lib/opencode-v2-adapter");
  const raw = { name: "APIError", message: "Request failed", response: { status: 200 }, cause: { code: "UND_ERR_BODY_TIMEOUT" } };
  for (const error of [raw, mapV2SessionError(raw)]) {
    const result = analytics(error, "direct-provider");
    assert.equal(result.http_status, 200);
    assert.equal(result.http_status_source, "response");
    assert.equal(result.transport_failure, "body_timeout");
    assert.equal(result.reason, "provider_incomplete");
    assert.ok(presentOpencodeSessionError(error).recoveryPrompt);
  }
  const key = { ...providerError(200, { type: "authentication_error" }), cause: raw.cause };
  assert.equal(analytics(key, "direct-provider").reason, "provider_credentials");
});

test("a network error keeps its known DNS cause and a native transport error keeps no raw nested metadata", async () => {
  const { mapV2SessionError } = await import("@/app/lib/opencode-v2-adapter");
  const error = { name: "APIError", message: "fetch failed", cause: { code: "ENOTFOUND", stack: "private data" } };
  assert.equal(analytics(error, "direct-provider").transport_failure, "dns");
  assert.doesNotMatch(JSON.stringify(mapV2SessionError({ cause: error.cause })), /private data/);
});
