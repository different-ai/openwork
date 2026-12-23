import assert from "node:assert/strict"
import { after, test } from "node:test"
import { FreeAutoFailure, meterFreeResponse } from "../src/free/shared/meter.js"
import type { FreeAllowanceStore, FreeUsageReceipt } from "../src/free/shared/allowance.js"
import { assertRewrittenHeaders, noTransformResponse, opaqueResponse, representationHeaders } from "./fixtures/encoding-http.js"

process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const { dispatchFreeCompletion } = await import("../src/free/shared/dispatch.js")
const { readAutoConfig } = await import("../src/free/shared/config.js")
const { client } = await import("../src/db.js")
after(async () => { if ("end" in client) await client.end() })

const config = { upstreamModel: "gpt-6-luna", inputPrice: 1, cachedInputPrice: 0.1, outputPrice: 4 }

async function dispatch(upstream: Response, stream: boolean) {
  const charges: Array<FreeUsageReceipt | null> = []
  const store: FreeAllowanceStore = {
    family: "member", safetyPaused: async () => false, consumeNonce: async () => "accepted", consumeSession: async () => {},
    read: async () => ({ state: "ready", allowance: null, code: null }),
    admit: async () => ({ ok: true, windows: [], reserved: true }),
    charge: async ({ receipt }) => {
      charges.push(receipt)
      return true
    },
  }
  const controller = new AbortController()
  const response = await dispatchFreeCompletion({
    config: readAutoConfig({ INFERENCE_FREE_OPENAI_API_KEY: "fixture" }), store, fetch: async () => upstream,
    principal: { kind: "installation", id: "fixture" }, prepared: { body: "{}", stream },
    signal: controller.signal, controller, request: new Request("https://example.test"),
  })
  return { response, charges }
}

test("Free Auto cancels opaque JSON and SSE before error inspection or metering", async () => {
  for (const [type, stream, status] of [["application/json", false, 200], ["text/event-stream", true, 200], ["application/json", false, 400]] as const) {
    const opaque = opaqueResponse(type, status)
    const { response, charges } = await dispatch(opaque.response, stream)
    assert.equal(response.status, status === 400 ? 503 : 502)
    assert.equal((await response.json()).error.code, status === 400 ? "free_inference_upstream_unavailable" : "free_inference_upstream_error")
    assertRewrittenHeaders(response)
    assert.deepEqual(charges, [null])
    assert.equal(opaque.cancelled(), true)
  }
})

test("Free Auto does not meter or rewrite no-transform upstream responses", async () => {
  const cases: [string, boolean, number][] = [["application/json", false, 200], ["text/event-stream", true, 200], ["application/json", false, 400]]
  for (const [type, stream, status] of cases) {
    const protectedBody = noTransformResponse("fixture", type, status)
    const { response, charges } = await dispatch(protectedBody.response, stream)
    assert.equal(response.status, 502)
    assert.ok(response.headers.get("x-openwork-request-id"))
    assertRewrittenHeaders(response)
    assert.equal((await response.json()).error.code, "free_inference_upstream_error")
    assert.deepEqual(charges, [null])
    assert.equal(protectedBody.cancelled(), true)
  }
})

test("Free Auto meters plaintext JSON and does not inherit stale representation metadata", async () => {
  const result = { id: "fixture", model: config.upstreamModel, choices: [{ index: 0, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2 } }
  const { response, charges } = await dispatch(Response.json(result, { headers: representationHeaders }), false)
  assert.equal(response.status, 200)
  assertRewrittenHeaders(response)
  assert.equal((await response.json()).id, result.id)
  assert.equal(charges.length, 1)
  assert.equal(charges[0]?.inputTokens, 3)
})
const encoder = new TextEncoder()

function upstream(text: string) {
  return new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(encoder.encode(text)); controller.close() } })
}

async function meter(text: string, options: { protocol?: "chat" | "responses"; streaming?: boolean } = {}) {
  const failures: FreeAutoFailure[] = []
  const body = meterFreeResponse(upstream(text), {
    config, protocol: options.protocol ?? "responses", streaming: options.streaming ?? true, maxBytes: 1 << 20,
    signal: new AbortController().signal, settle: async () => {}, onFailure: (failure) => failures.push(failure),
  })
  const error = await new Response(body).text().then(() => null, (error: unknown) => error)
  return { error, failures }
}

const created = `event: response.created\ndata: ${JSON.stringify({ type: "response.created", response: { id: "resp_1", object: "response", model: "gpt-6-luna-2026-09-22", status: "in_progress", error: null } })}\n\n`

test("an OpenAI error event keeps its type and code", async () => {
  const event = { type: "error", error: { type: "invalid_request_error", code: "context_length_exceeded", message: "Your input exceeds the context window of this model." } }
  const { error, failures } = await meter(`${created}event: error\ndata: ${JSON.stringify(event)}\n\n`)
  // The stream still fails, with a one-line error for the HTTP server's log.
  assert.equal((error as Error).stack, "Error: Auto upstream failed")
  assert.equal(failures.length, 1)
  assert.equal(failures[0]?.reason, "upstream_error")
  assert.deepEqual(failures[0]?.upstream, { type: "invalid_request_error", code: "context_length_exceeded" })
})

test("an error event cut off by the end of the stream still reports its code", async () => {
  const { failures } = await meter(`event: error\ndata: ${JSON.stringify({ type: "error", code: "server_error", message: "The server had an error." })}`)
  assert.equal(failures[0]?.reason, "upstream_error")
  assert.equal(failures[0]?.upstream.code, "server_error")
})

test("response.failed carries the failed response's error", async () => {
  const failed = { type: "response.failed", response: { id: "resp_1", object: "response", model: "gpt-6-luna", status: "failed", error: { code: "rate_limit_exceeded", message: "Rate limit reached for requests." } } }
  const { failures } = await meter(`${created}event: response.failed\ndata: ${JSON.stringify(failed)}\n\n`)
  assert.equal(failures[0]?.reason, "upstream_failed")
  assert.deepEqual(failures[0]?.upstream, { type: undefined, code: "rate_limit_exceeded" })
})

test("a Chat Completions error chunk is an upstream error", async () => {
  const { failures } = await meter(`data: ${JSON.stringify({ error: { type: "server_error", code: null, message: "Overloaded" } })}\n\n`, { protocol: "chat" })
  assert.equal(failures[0]?.reason, "upstream_error")
  assert.deepEqual(failures[0]?.upstream, { type: "server_error", code: undefined })
})

test("a stream that stops early and unreadable JSON are told apart without quoting the response", async () => {
  assert.equal((await meter(created)).failures[0]?.reason, "upstream_ended")
  const unreadable = await meter("data: {not json, my secret prompt\n\n")
  assert.equal(unreadable.failures[0]?.reason, "invalid_response")
  assert.doesNotMatch(String((unreadable.error as Error).message), /secret prompt/)
})

test("a client cancellation closes the stream quietly instead of failing it", async () => {
  const controller = new AbortController()
  const failures: FreeAutoFailure[] = []
  let settled = false
  const body = meterFreeResponse(new ReadableStream<Uint8Array>(), {
    config, protocol: "responses", streaming: true, maxBytes: 1 << 20, signal: controller.signal,
    settle: async (receipt) => { settled = receipt === null }, onFailure: (failure) => failures.push(failure),
  })
  const reading = new Response(body).text()
  controller.abort()
  assert.equal(await reading, "")
  assert.equal(failures[0]?.reason, "client_cancelled")
  assert.equal(settled, true)
})

test("an OpenAI message that quotes a caller value is never kept", async () => {
  // Validation messages can echo short values from the request, such as a tool name.
  const event = { type: "error", error: { type: "invalid_request_error", code: "invalid_value", message: "Invalid 'tools[0].name': 'my-secret-tool'." } }
  const { failures } = await meter(`${created}event: error\ndata: ${JSON.stringify(event)}\n\n`)
  assert.deepEqual(failures[0]?.upstream, { type: "invalid_request_error", code: "invalid_value" })
  assert.doesNotMatch(JSON.stringify(failures[0]?.upstream), /my-secret-tool/)
})

test("a streaming policy block returns a terminal error without provider text", async () => {
  const frame = 'event: error\ndata: {"error":{"code":"cyber_policy","message":"private upstream text"}}\n\n'
  const stream = meterFreeResponse(upstream(frame), { config, protocol: "responses", streaming: true,
    maxBytes: 65536, signal: new AbortController().signal, settle: async () => {} })
  const body = await new Response(stream).text()
  assert.match(body, /free_policy_refusal/)
  assert.doesNotMatch(body, /private upstream text/)
})
