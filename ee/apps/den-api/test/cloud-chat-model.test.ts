import assert from "node:assert/strict"
import test from "node:test"
import { createGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { appLogger } from "../src/observability/logger.js"
import { createCloudChatModelProxy } from "../src/remote-sessions/cloud-model.js"

const actor = { organizationId: createDenTypeId("organization"), userId: createDenTypeId("user"), memberId: createDenTypeId("member") }
const id = "gwm_test-alias"
const body = { model: id, messages: [{ role: "user", content: "test" }], stream: true }
const baseUrl = "http://127.0.0.1:8791/api/v1/providers/ipr_fixture"

function request(input: unknown = body, path = "/chat/completions") {
  return new Request(`http://127.0.0.1:9999/v1/internal/cloud-chats${path}`, {
    method: "POST",
    headers: {
      "x-openwork-chat-owner": "other:member",
      Authorization: "Bearer fixture-service-token",
      Cookie: "fixture",
      "x-api-key": "fixture-input-key",
      "x-goog-api-key": "fixture-input-google-key",
      "x-goog-user-project": "fixture-input-project",
      "anthropic-version": "fixture-input-version",
      "anthropic-beta": "interleaved-thinking-2025-05-14,thinking-binding-controls-2026-08-01",
      "x-forwarded-host": "example.invalid",
    },
    body: JSON.stringify(input),
  })
}

test("managed inference streams under the member's gateway access without forwarding service credentials", async (t) => {
  const warn = t.mock.method(appLogger, "warn", () => {})
  const input = request()
  const proxy = createCloudChatModelProxy({
    modelId: () => id,
    access: async (lookup, model) => {
      assert.deepEqual(lookup, { organizationId: actor.organizationId, userId: actor.userId })
      assert.equal(model, id)
      return { protocol: "openai", apiKey: "fixture-member-key", baseUrl, model: "gwm_member-alias" }
    },
    fetchGateway: async (url, init) => {
      assert.equal(url, `${baseUrl}/chat/completions`)
      assert.equal(init?.redirect, "manual")
      assert.equal(init?.method, "POST")
      assert.equal(init?.signal, input.signal)
      const headers = new Headers(init?.headers)
      assert.equal(headers.get("authorization"), "Bearer fixture-member-key")
      assert.equal(headers.get("x-openwork-chat-owner"), null)
      assert.equal(headers.get("cookie"), null)
      assert.equal(init?.body, JSON.stringify({ ...body, model: "gwm_member-alias" }))
      return new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream", "Set-Cookie": "fixture" } })
    },
  })
  const response = await proxy(actor, input)
  assert.equal(response.headers.get("content-type"), "text/event-stream")
  assert.equal(response.headers.get("set-cookie"), null)
  assert.equal(await response.text(), "data: [DONE]\n\n")
  assert.equal(warn.mock.callCount(), 0)
})

test("managed inference rejects non-selected models, missing access and unsupported protocols without fetching", async () => {
  let lookups = 0
  const proxy = createCloudChatModelProxy({
    modelId: () => id,
    access: async () => {
      if (++lookups === 1) return { protocol: "openai-responses", apiKey: "fixture-member-key", baseUrl }
      throw new Error("fixture-member-key")
    },
    fetchGateway: async () => assert.fail("No upstream requests expected"),
  })
  assert.equal((await proxy(actor, request({ ...body, model: "other" }))).status, 403)
  assert.equal((await proxy(actor, request({ input: "Responses-style request", model: id }))).status, 400)
  assert.equal(lookups, 0)
  assert.equal((await proxy(actor, request())).status, 501)
  const denied = await proxy(actor, request())
  assert.equal(denied.status, 503)
  assert.doesNotMatch(await denied.text(), /fixture-member-key/)
  assert.equal(lookups, 2)
})

const alternative = createGatewayModelAlias({
  modelGroupId: createDenTypeId("gatewayModelGroup"),
  credentialSetId: createDenTypeId("gatewayCredentialSet"),
  gatewayProviderModelId: createDenTypeId("inferenceProviderModel"),
})

for (const route of [
  { path: "/responses", protocol: "openai-responses", payload: { input: [{ role: "user", content: "test" }], stream: true }, event: "response.completed" },
  { path: "/messages", protocol: "anthropic", payload: { messages: body.messages, max_tokens: 32, stream: true }, event: "message_stop" },
] as const) {
  test(`${route.protocol} uses the selected model's native gateway route and checks access on each call`, async () => {
    const outgoing = { ...route.payload, model: alternative }
    const input = request(outgoing, `${route.path}?target=https://example.invalid`)
    const frame = `event: ${route.event}\ndata: {"type":"${route.event}"}\n\n`
    const lookups: string[] = []
    let fetches = 0
    const proxy = createCloudChatModelProxy({
      modelId: () => id,
      access: async (scope, model) => {
        assert.deepEqual(scope, { organizationId: actor.organizationId, userId: actor.userId })
        lookups.push(model)
        if (lookups.length > 1) throw new Error("grant revoked")
        return { protocol: route.protocol, apiKey: "fixture-member-key", baseUrl: `${baseUrl}/`, model: "canonical-alias" }
      },
      fetchGateway: async (url, init) => {
        fetches++
        assert.equal(url, `${baseUrl}${route.path}`)
        assert.equal(init?.redirect, "manual")
        assert.equal(init?.signal, input.signal)
        const headers = new Headers(init?.headers)
        const anthropic = route.protocol === "anthropic"
        assert.equal(headers.get("authorization"), anthropic ? null : "Bearer fixture-member-key")
        assert.equal(headers.get("x-api-key"), anthropic ? "fixture-member-key" : null)
        assert.equal(headers.get("anthropic-version"), anthropic ? "2023-06-01" : null)
        assert.equal(headers.get("anthropic-beta"), anthropic ? input.headers.get("anthropic-beta") : null)
        for (const name of ["cookie", "x-openwork-chat-owner", "x-goog-api-key", "x-goog-user-project", "x-forwarded-host"]) {
          assert.equal(headers.get(name), null)
        }
        assert.deepEqual(JSON.parse(String(init?.body)), { ...outgoing, model: "canonical-alias" })
        return new Response(frame, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } })
      },
    })
    const response = await proxy(actor, input)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("content-type"), "text/event-stream")
    assert.equal(await response.text(), frame)
    assert.equal((await proxy(actor, request(outgoing, route.path))).status, 503)
    assert.deepEqual(lookups, [alternative, alternative])
    assert.equal(fetches, 1)
  })
}

const googleBody = {
  contents: [{ role: "user", parts: [{ text: "test" }] }],
  systemInstruction: { parts: [{ text: "instruction" }] },
  generationConfig: { maxOutputTokens: 64 },
}

for (const stream of [true, false]) {
  test(`Google ${stream ? "streaming" : "JSON"} uses the member model and sends only the native body`, async () => {
    const incoming = { model: alternative, body: googleBody, stream }
    const input = request(incoming, "/generate?alt=json&key=input-query-secret&route=wrong")
    const canonical = "gwm_member-alias"
    const contentType = stream ? "text/event-stream" : "application/json"
    const json = '{"candidates":[{"content":{"role":"model","parts":[{"text":"fixture"}]}}]}'
    const output = stream ? `data: ${json}\n\n` : json
    let allowed = true
    const proxy = createCloudChatModelProxy({
      modelId: () => id,
      access: async (scope, model) => {
        assert.deepEqual(scope, { organizationId: actor.organizationId, userId: actor.userId })
        assert.equal(model, alternative)
        if (!allowed) throw new Error("grant revoked")
        return { protocol: "google", apiKey: "fixture-member-key", baseUrl: `${baseUrl}/`, model: canonical }
      },
      fetchGateway: async (url, init) => {
        assert.equal(url, `${baseUrl}/models/${canonical}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`)
        assert.equal(init?.method, "POST")
        assert.equal(init?.redirect, "manual")
        assert.equal(init?.signal, input.signal)
        const headers = new Headers(init?.headers)
        assert.equal(headers.get("x-goog-api-key"), "fixture-member-key")
        assert.equal(headers.get("content-type"), "application/json")
        for (const header of ["authorization", "x-api-key", "x-goog-user-project", "anthropic-version", "x-forwarded-host", "x-openwork-chat-owner", "cookie"]) {
          assert.equal(headers.get(header), null)
        }
        assert.deepEqual(JSON.parse(String(init?.body)), googleBody)
        return new Response(output, { headers: { "Content-Type": `${contentType}; charset=utf-8`, "Set-Cookie": "fixture" } })
      },
    })
    const response = await proxy(actor, input)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("content-type"), contentType)
    assert.equal(response.headers.get("set-cookie"), null)
    assert.equal(await response.text(), output)
    allowed = false
    assert.equal((await proxy(actor, request(incoming, "/generate"))).status, 503)
  })
}

test("Google rejects malformed envelopes and payloads and never uses a caller-specified model path", async () => {
  let lookups = 0
  let fetches = 0
  const proxy = createCloudChatModelProxy({
    modelId: () => id,
    access: async () => {
      lookups++
      return { protocol: "openai", apiKey: "fixture-member-key", baseUrl }
    },
    fetchGateway: async () => {
      fetches++
      return new Response(null)
    },
  })
  const envelope = { model: id, body: googleBody, stream: true }
  const invalid = [
    null, [], googleBody, { ...envelope, model: 1 }, { ...envelope, model: "" },
    { ...envelope, url: "https://example.invalid" }, { ...envelope, stream: "true" },
    { ...envelope, body: null }, { ...envelope, body: [googleBody] },
    { ...envelope, body: { ...googleBody, contents: [] } },
    { ...envelope, body: { contents: [null] } },
    { ...envelope, body: { contents: [{ parts: [42] }] } },
    { ...envelope, body: { ...googleBody, model: alternative } },
    { ...envelope, body: { ...googleBody, apiKey: "fixture", baseUrl: "https://example.invalid" } },
  ]
  for (const payload of invalid) assert.equal((await proxy(actor, request(payload, "/generate"))).status, 400)
  assert.equal((await proxy(actor, request({ ...envelope, model: "nested/model:generateContent" }, "/generate"))).status, 403)
  assert.equal((await proxy(actor, request(envelope, "/models/foo:generateContent"))).status, 404)
  assert.equal(lookups, 0)
  assert.equal((await proxy(actor, request(envelope, "/generate"))).status, 501)
  assert.equal(lookups, 1)
  assert.equal(fetches, 0)
})

test("unrecognized routes, invalid native payloads and alternative fixture models do not get grants", async () => {
  const proxy = createCloudChatModelProxy({
    modelId: () => "local-test-model",
    access: async () => assert.fail("No grant lookup expected"),
    fetchGateway: async () => assert.fail("No upstream requests expected"),
  })
  assert.equal((await proxy(actor, request(body, "/unexpected/responses"))).status, 404)
  assert.equal((await proxy(actor, request(body, "/responses"))).status, 400)
  assert.equal((await proxy(actor, request({ model: id, input: "test" }, "/messages"))).status, 400)
  assert.equal((await proxy(actor, request({ ...body, model: alternative }))).status, 403)
})

test("an unsafe gateway base URL is rejected without fetching", async () => {
  let fetches = 0
  for (const unsafeBase of ["http://example.invalid/v1", `${baseUrl}?provider=test`, `${baseUrl}#fragment`, "https://user@example.invalid/v1"]) {
    const proxy = createCloudChatModelProxy({
      modelId: () => id,
      access: async () => ({ protocol: "openai", apiKey: "fixture-member-key", baseUrl: unsafeBase }),
      fetchGateway: async () => {
        fetches++
        return new Response(null)
      },
    })
    assert.equal((await proxy(actor, request())).status, 502)
  }
  assert.equal(fetches, 0)
})

test("a rejected Messages follow-up stays non-retryable without exposing provider details", async (t) => {
  t.mock.method(appLogger, "warn", () => {})
  for (const status of [400, 413, 422]) {
    const proxy = createCloudChatModelProxy({
      modelId: () => id,
      access: async () => ({ protocol: "anthropic", apiKey: "fixture-member-key", baseUrl }),
      fetchGateway: async () => Response.json({
        type: "error", error: { type: "invalid_request_error", message: "fixture-sensitive" },
      }, { status }),
    })
    const response = await proxy(actor, request({
      ...body, messages: [...body.messages, { role: "assistant", content: "ok" }, { role: "user", content: "more" }],
    }, "/messages"))
    assert.equal(response.status, status)
    assert.deepEqual(Object.fromEntries(response.headers), {
      "cache-control": "no-store", "content-type": "application/json",
    })
    assert.equal(await response.text(), JSON.stringify({ error: {
      code: "cloud_model_request_rejected",
      message: status === 413
        ? "The request is too large for this model. Try a shorter message or fewer attachments."
        : "The model rejected this request. Try a new chat or choose a different model.",
    } }))
  }
})

test("a refused Messages follow-up logs only classified diagnostics and an approved field path", async (t) => {
  const warn = t.mock.method(appLogger, "warn", () => {})
  const proxy = createCloudChatModelProxy({
    modelId: () => id,
    access: async () => ({ protocol: "anthropic", apiKey: "fixture-member-key", baseUrl }),
    fetchGateway: async () => Response.json({
      type: "error",
      error: {
        type: "invalid_request_error",
        message: "messages.3.content.0: thinking blocks cannot be modified; sk-fixture-secret fixture@example.invalid",
      },
    }, { status: 400, headers: {
      "x-openwork-request-id": "fixture-gateway-id", "request-id": "req_fixture", "x-extra": "fixture-private-header",
    } }),
  })
  const response = await proxy(actor, request(body, "/messages"))
  assert.equal(response.status, 400)
  assert.equal(response.headers.get("x-openwork-request-id"), null)
  assert.equal(response.headers.get("request-id"), null)
  assert.equal(await response.text(), '{"error":{"code":"cloud_model_request_rejected","message":"The model rejected this request. Try a new chat or choose a different model."}}')
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [["cloud_model_provider_rejected", {
    protocol: "anthropic",
    upstream_status: 400,
    provider_error_type: "invalid_request_error",
    reason: "thinking_block",
    field_path: "messages.3.content.0",
    organization_id: actor.organizationId,
    stream: true,
  }]])
})

test("a field Claude refuses without its beta is logged by field path", async (t) => {
  const warn = t.mock.method(appLogger, "warn", () => {})
  const proxy = createCloudChatModelProxy({
    modelId: () => id,
    access: async () => ({ protocol: "anthropic", apiKey: "fixture-member-key", baseUrl }),
    fetchGateway: async () => Response.json({
      type: "error",
      error: { type: "invalid_request_error", message: "thinking.adaptive.block_binding: Extra inputs are not permitted" },
    }, { status: 400 }),
  })
  assert.equal((await proxy(actor, request(body, "/messages"))).status, 400)
  assert.deepEqual(warn.mock.calls.map(call => call.arguments[1]?.field_path), ["thinking.adaptive.block_binding"])
})

test("provider types are exact matches against the route's allowlist", async (t) => {
  const warn = t.mock.method(appLogger, "warn", (_event: string, _fields?: Readonly<Record<string, unknown>>) => {})
  const cases = [
    { protocol: "anthropic", path: "/messages", input: body, error: { type: "overloaded_error" }, expected: "overloaded_error" },
    { protocol: "anthropic", path: "/messages", input: body, error: { type: "server_error" }, expected: "other" },
    { protocol: "openai", path: "/chat/completions", input: body, error: { code: "model_not_found" }, expected: "model_not_found" },
    { protocol: "openai-responses", path: "/responses", input: { model: id, input: "test" }, error: { type: "server_error" }, expected: "server_error" },
    { protocol: "google", path: "/generate", input: { model: id, body: googleBody, stream: false }, error: { status: "INVALID_ARGUMENT", code: 400 }, expected: "INVALID_ARGUMENT" },
    { protocol: "google", path: "/generate", input: { model: id, body: googleBody, stream: false }, error: { status: "INVALID_ARGUMENT sk-fixture-secret" }, expected: "other" },
  ] as const
  for (const fixture of cases) {
    const proxy = createCloudChatModelProxy({
      modelId: () => id,
      access: async () => ({ protocol: fixture.protocol, apiKey: "fixture-member-key", baseUrl }),
      fetchGateway: async () => Response.json({ error: { ...fixture.error, message: "messages.private_value: diagnostic" } }, { status: 422 }),
    })
    await proxy(actor, request(fixture.input, fixture.path))
  }
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), cases.map(fixture => ["cloud_model_provider_rejected", {
    protocol: fixture.protocol,
    upstream_status: 422,
    provider_error_type: fixture.expected,
    reason: "other",
    organization_id: actor.organizationId,
    stream: fixture.protocol === "anthropic" || fixture.protocol === "openai",
  }]))
})

test("provider messages map only to closed reason codes", async (t) => {
  const warn = t.mock.method(appLogger, "warn", (_event: string, _fields?: Readonly<Record<string, unknown>>) => {})
  const cases = [
    ["thinking_block", "thinking blocks in the latest assistant message cannot be modified"],
    ["tool_use_without_result", "tool_use ids were found without tool_result blocks immediately after"],
    ["tool_result_without_use", "unexpected tool_use_id found in tool_result blocks"],
    ["empty_content_block", "text content blocks must be non-empty"],
    ["cache_control_limit", "a maximum of 4 blocks may have cache_control"],
    ["max_tokens", "max_tokens must be greater than 0"],
    ["context_length", "this model's maximum context length is exceeded"],
    ["tool_schema", "invalid schema for function example"],
    ["tool_name", "the function name is too long"],
    ["unsupported_parameter", "the request contains an unsupported parameter"],
    ["image_or_document", "unsupported document format"],
    ["model_not_found", "the model was not found"],
    ["other", "unrecognized diagnostic"],
  ] as const
  for (const [, message] of cases) {
    const proxy = createCloudChatModelProxy({
      modelId: () => id,
      access: async () => ({ protocol: "anthropic", apiKey: "fixture-member-key", baseUrl }),
      fetchGateway: async () => Response.json({ error: { message } }, { status: 400 }),
    })
    await proxy(actor, request(body, "/messages"))
  }
  assert.deepEqual(warn.mock.calls.map(call => call.arguments[1]?.reason), cases.map(([reason]) => reason))
})

test("non-JSON or oversized refusals log other without the response text", async (t) => {
  const warn = t.mock.method(appLogger, "warn", () => {})
  const encoder = new TextEncoder()
  const oversized = encoder.encode(JSON.stringify({ type: "invalid_request_error", error: { message: "é".repeat(4096) } }))
  let pulled = 0
  let cancelled = false
  const responses = [new Response("fixture-sensitive text", { status: 404 }), new Response(new ReadableStream({
    pull(controller) {
      pulled++
      controller.enqueue(oversized)
    },
    cancel() { cancelled = true },
  }, { highWaterMark: 0 }), { status: 404, headers: { "content-type": "application/json" } })]
  const proxy = createCloudChatModelProxy({
    modelId: () => id,
    access: async () => ({ protocol: "openai", apiKey: "fixture-member-key", baseUrl }),
    fetchGateway: async () => responses.shift() ?? assert.fail("Unexpected upstream request"),
  })
  for (let i = 0; i < 2; i++) {
    const response = await proxy(actor, request({ ...body, stream: false }))
    assert.equal(response.status, 502)
    assert.equal(await response.text(), '{"error":{"code":"cloud_model_gateway_unavailable","message":"The Cloud chat model gateway could not complete the request."}}')
  }
  assert.equal(pulled, 1)
  assert.equal(cancelled, true)
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), Array.from({ length: 2 }, () => ["cloud_model_provider_rejected", {
    protocol: "openai",
    upstream_status: 404,
    provider_error_type: "other",
    reason: "other",
    organization_id: actor.organizationId,
    stream: false,
  }]))
})

test("managed inference preserves access refusals and throttling without exposing upstream details", async (t) => {
  const warn = t.mock.method(appLogger, "warn", () => {})
  for (const [status, expected] of [[307, 502], [401, 401], [403, 403], [429, 429], [503, 502]]) {
    const proxy = createCloudChatModelProxy({
      modelId: () => id,
      access: async () => ({ protocol: "openai", apiKey: "fixture-member-key", baseUrl }),
      fetchGateway: async () => new Response("fixture-sensitive-upstream-body", {
        status,
        headers: { Location: "https://example.invalid", "X-Upstream": "fixture-sensitive-header" },
      }),
    })
    const response = await proxy(actor, request())
    assert.equal(response.status, expected)
    assert.equal(response.headers.get("location"), null)
    assert.equal(response.headers.get("x-upstream"), null)
    const payload = await response.json()
    assert.doesNotMatch(JSON.stringify(payload), /fixture-sensitive/)
    if (status === 401 || status === 403) {
      assert.equal(payload.error.code, status === 401 ? "provider_authentication_failed" : "provider_permission_denied")
      assert.equal(payload.error.source, "openwork_gateway")
    }
  }
  assert.equal(warn.mock.callCount(), 0)
})

test("Cloud forwards only recognized Gateway health signals and never the provider response", async () => {
  for (const [status, code] of [
    [401, "openwork_gateway_key_rejected"], [429, "openwork_gateway_out_of_credit"],
    [403, "openwork_gateway_sign_in_required"], [404, "openwork_gateway_model_denied"],
  ] as const) {
    const proxy = createCloudChatModelProxy({
      modelId: () => id,
      access: async () => ({ protocol: "openai", apiKey: "fixture-member-key", baseUrl }),
      fetchGateway: async () => new Response("fixture-sensitive-body", { status,
        headers: { "x-openwork-error-code": code, "x-provider": "fixture-sensitive-header" } }),
    })
    const response = await proxy(actor, request())
    assert.equal(response.status, status)
    assert.equal(response.headers.get("x-should-retry"), "false")
    assert.equal(response.headers.get("x-provider"), null)
    const payload = await response.json()
    assert.equal(payload.error.code, code)
    assert.equal(payload.error.source, "openwork_gateway")
    assert.doesNotMatch(JSON.stringify(payload), /fixture-sensitive/)
  }
})
