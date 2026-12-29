import assert from "node:assert/strict"
import test from "node:test"
import { createModelRequester } from "../src/modules/models.js"
import type { CloudChatGatewayProtocol } from "../src/workbot/gateway-model.js"

const actor = { organizationId: "organization", userId: "user", memberId: "member" }
const model = `gwm_${"0".repeat(26)}_${"1".repeat(26)}_${"2".repeat(26)}`
const canonical = `gwm_${"0".repeat(26)}_${"3".repeat(26)}_${"2".repeat(26)}`
const key = "test-only-member-key"
const baseUrl = "https://gateway.example.test/gateway/api/v1/providers/provider"
const args = { model, operation: "embeddings", body: { input: ["hello"], dimensions: 64 } }
const openSignal = () => new AbortController().signal
const allow = async () => {}
const response = (value: unknown) => Response.json(value)

test("relays Gateway JSON operations across the available protocol families without reshaping the payload", async () => {
  const cases: [CloudChatGatewayProtocol, string, string, string, Record<string, unknown>][] = [
    ["openai", "chat/completions", "chat/completions", "authorization", { messages: [] }],
    ["openai", "rerank", "rerank", "authorization", { query: "hello", documents: ["text"] }],
    ["openai-responses", "responses", "responses", "authorization", { input: "hello", reasoning: { effort: "low" }, stream: false }],
    ["openai-responses", "embeddings", "embeddings", "authorization", args.body],
    ["anthropic", "messages", "messages", "x-api-key", { messages: [], max_tokens: 20 }],
    ["anthropic", "messages/count_tokens", "messages/count_tokens", "x-api-key", { messages: [], metadata: { model: "ordinary data" } }],
    ["google", "generateContent", `models/${canonical}:generateContent`, "x-goog-api-key", { contents: [], generationConfig: { temperature: 0.2 } }],
    ["google", "embedContent", `models/${canonical}:embedContent`, "x-goog-api-key", { content: { parts: [{ text: "hello" }] } }],
    ["google", "countTokens", `models/${canonical}:countTokens`, "x-goog-api-key", { contents: [] }],
  ]
  for (const [protocol, operation, path, header, body] of cases) {
    const events: string[] = []
    const raw = [null, { unknown_provider_fields: { operation, items: [1, 2] } }]
    const request = createModelRequester({
      access: async (identity, alias) => {
        events.push("authorize")
        assert.deepEqual(identity, { organizationId: actor.organizationId, userId: actor.userId })
        assert.equal(alias, model)
        return { baseUrl: `${baseUrl}/`, apiKey: key, protocol, model: canonical }
      },
      fetchGateway: async (url, init) => {
        events.push("fetch")
        assert.equal(url, `${baseUrl}/${path}`)
        assert.equal(init?.method, "POST")
        assert.equal(init?.redirect, "error")
        assert.deepEqual(JSON.parse(String(init?.body)), protocol === "google" ? body : { ...body, model: canonical })
        const headers = new Headers(init?.headers)
        assert.equal(headers.get(header), header === "authorization" ? `Bearer ${key}` : key)
        assert.equal(headers.get("anthropic-version"), protocol === "anthropic" ? "2023-06-01" : null)
        assert.equal(headers.get("accept"), "application/json")
        return response(raw)
      },
    })
    assert.deepEqual(await request(actor, { model, operation, body: { ...body, model } }, openSignal(), async () => { events.push("check") }), raw)
    assert.deepEqual(events, ["check", "authorize", "check", "fetch", "check"])
  }
})

test("rejects caller-supplied routing, resources, non-JSON and streaming", async () => {
  const request = createModelRequester({ access: async () => assert.fail(), fetchGateway: async () => assert.fail() })
  for (const operation of ["https://other.example.test/responses", "../embeddings", "embeddings?url=other", "chat%2Fcompletions", "models/another:generateContent", "files", "responses/id", "streamGenerateContent"]) {
    await assert.rejects(request(actor, { ...args, operation }, openSignal(), allow), /module_model_operation_unsupported/)
  }
  for (const body of [{ stream: true }, { stream: "false" }, { stream_options: {} }, { background: true }]) {
    await assert.rejects(request(actor, { ...args, body }, openSignal(), allow), /module_model_stream_unsupported/)
  }
  for (const body of [{ api_key: key }, { model: canonical }, { fallbacks: [canonical] }, { input: [{ model: canonical }] }, { endpoint: "elsewhere" }, { headers: {} }]) {
    await assert.rejects(request(actor, { ...args, body }, openSignal(), allow), /module_model_selection_unsupported/)
  }
  for (const body of [{ previous_response_id: "res_123" }, { input: [{ file_id: "file_123" }] }, { cachedContent: "cache/123" }, { input: [{ type: "item_reference", id: "res_123" }] }]) {
    await assert.rejects(request(actor, { ...args, body }, openSignal(), allow), /module_model_resource_unsupported/)
  }
  await assert.rejects(request(actor, { ...args, headers: {} }, openSignal(), allow), /module_model_invalid_request/)
  await assert.rejects(request(actor, { ...args, model: "provider-model" }, openSignal(), allow), /module_model_invalid_request/)
  await assert.rejects(request(actor, { ...args, body: { data: new Date() } }, openSignal(), allow), /module_model_invalid_request/)
})

const access = async () => ({ baseUrl, apiKey: key, protocol: "openai" as const })

test("uses the requested alias if access does not remap it and rejects protocol mismatches", async () => {
  let calls = 0
  const request = createModelRequester({ access, fetchGateway: async (_url, init) => {
    calls++
    assert.deepEqual(JSON.parse(String(init?.body)), { ...args.body, model })
    return response({ ok: true })
  } })
  await assert.rejects(request(actor, { ...args, operation: "messages" }, openSignal(), allow), /module_model_operation_unsupported/)
  assert.equal(calls, 0)
  assert.deepEqual(await request(actor, args, openSignal(), allow), { ok: true })
  assert.equal(calls, 1)
})

test("checks module eligibility before resolving access, before dispatch, and before releasing the result", async () => {
  for (const denyAt of [1, 2, 3]) {
    let checks = 0
    let authorizations = 0
    let fetches = 0
    const request = createModelRequester({
      access: async () => { authorizations++; return access() },
      fetchGateway: async () => { fetches++; return response({ content: "private result" }) },
    })
    await assert.rejects(request(actor, args, openSignal(), async () => { if (++checks === denyAt) throw new Error(key) }), { message: "module_model_access_changed" })
    assert.equal(authorizations, denyAt === 1 ? 0 : 1)
    assert.equal(fetches, denyAt === 3 ? 1 : 0)
  }
  let revoked = false
  let sent = 0
  const request = createModelRequester({
    access: async () => { if (revoked) throw new Error(key); return access() },
    fetchGateway: async () => { sent++; return response({ ok: true }) },
  })
  assert.deepEqual(await request(actor, args, openSignal(), allow), { ok: true })
  revoked = true
  await assert.rejects(request(actor, args, openSignal(), allow), { message: "module_model_unavailable" })
  assert.equal(sent, 1)
})

test("returns only bounded JSON, never response headers, upstream error details, or a reflected transport key", async () => {
  const run = (value: Response) => createModelRequester({ access, fetchGateway: async () => value })(actor, args, openSignal(), allow)
  await assert.rejects(run(Response.json({ secret: key }, { status: 429, headers: { "x-secret": key } })), { message: "module_model_rate_limited" })
  await assert.rejects(run(Response.json({ secret: key }, { status: 400 })), { message: "module_model_gateway_rejected" })
  await assert.rejects(run(Response.redirect("https://other.example.test")), { message: "module_model_gateway_rejected" })
  await assert.rejects(run(new Response("data: {}", { headers: { "content-type": "text/event-stream" } })), /module_model_response_not_json/)
  await assert.rejects(run(new Response("{not json", { headers: { "content-type": "application/json" } })), /module_model_response_not_json/)
  await assert.rejects(run(new Response(`{"nested":["${key.replace("t", "\\u0074")}"]}`, { headers: { "content-type": "application/json" } })), { message: "module_model_gateway_failed" })
  await assert.rejects(run(response({ [key]: "value" })), { message: "module_model_gateway_failed" })
  const broken = createModelRequester({ access, fetchGateway: async () => { throw new Error(key) } })
  await assert.rejects(broken(actor, args, openSignal(), allow), { message: "module_model_gateway_failed" })
  assert.deepEqual(await run(Response.json({ ok: true }, { headers: { "x-secret": key } })), { ok: true })
})

test("enforces request and response byte limits even with no advertised Content-Length", async () => {
  const tooLarge = "💬".repeat(262_145)
  const notSent = createModelRequester({ access, fetchGateway: async () => assert.fail() })
  await assert.rejects(notSent(actor, { ...args, body: { input: tooLarge } }, openSignal(), allow), /module_model_request_too_large/)
  const request = createModelRequester({ access, fetchGateway: async () => response({ tooLarge }) })
  await assert.rejects(request(actor, args, openSignal(), allow), /module_model_response_too_large/)
  const declared = createModelRequester({ access, fetchGateway: async () => new Response("null", { headers: { "content-type": "application/json", "content-length": "1048577" } }) })
  await assert.rejects(declared(actor, args, openSignal(), allow), /module_model_response_too_large/)
})

test("times out pending access resolution without sending after the timeout", async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof access>>>()
  let fetched = false
  const request = createModelRequester({ access: () => pending.promise, fetchGateway: async () => { fetched = true; return response({}) }, deadlineMs: 15 })
  await assert.rejects(request(actor, args, openSignal(), allow), /module_model_timeout/)
  pending.resolve(await access())
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(fetched, false)
})

test("cancellation stops a stalled response body and does not expose the caller's abort reason", async () => {
  const controller = new AbortController()
  const reading = Promise.withResolvers<void>()
  const cancelled = Promise.withResolvers<void>()
  const body = new ReadableStream<Uint8Array>({
    pull: () => { reading.resolve() },
    cancel: () => { cancelled.resolve() },
  }, { highWaterMark: 0 })
  const request = createModelRequester({ access, fetchGateway: async () => new Response(body, { headers: { "content-type": "application/json" } }) })
  const result = assert.rejects(request(actor, args, controller.signal, allow), { message: "module_model_cancelled" })
  await reading.promise
  controller.abort(new Error(key))
  await result
  await cancelled.promise
})
