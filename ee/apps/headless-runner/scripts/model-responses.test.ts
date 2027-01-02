import assert from "node:assert/strict"
import test from "node:test"
import { telemetryFailureCode } from "@openwork-ee/headless-protocol"
import { anthropicModel, CUT_OFF_CALL, ModelError, openAIModel, openAIResponsesModel, streamedDescription, streamedView, toResponsesInput } from "../src/model.js"
import type { Message } from "../src/types.js"

const tool = { name: "mail_search", description: "Search mail", inputSchema: { type: "object", properties: { query: { type: "string" } } } }
const request = (extra: Partial<Parameters<ReturnType<typeof openAIResponsesModel>["complete"]>[0]> = {}) => ({
  system: "You are helpful.",
  messages: [{ role: "user", text: "Find the Blue Harbor email" }] as Message[],
  tools: [tool],
  model: "gpt-6.1-sol",
  apiKey: "key",
  signal: new AbortController().signal,
  ...extra,
})
const recorder = (respond: (body: Record<string, unknown>) => Response) => {
  const calls: { url: string; body: Record<string, unknown> }[] = []
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    calls.push({ url: String(url), body })
    return respond(body)
  }) as typeof globalThis.fetch
  return { calls, fetch }
}
const sse = (events: unknown[]) =>
  new Response(events.map((event) => `event: x\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } })

for (const adapter of [openAIModel, openAIResponsesModel, anthropicModel]) {
  for (const stream of [true, false]) {
    test(`${adapter.name} keeps a closed Gateway reason through ${stream ? "stream" : "HTTP"} failures`, async () => {
      const code = "openwork_gateway_out_of_credit"
      const error = { source: "openwork_gateway", code, type: "api_error", message: "private provider response" }
      const { calls, fetch } = recorder(() => stream ? sse([{ type: "error", error }]) : Response.json({ error }, { status: 429 }))
      const model = adapter({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch, sleep: async () => undefined })
      await assert.rejects(model.complete(request(stream ? { onText: () => undefined } : {})), (thrown: unknown) => {
        assert.ok(thrown instanceof ModelError)
        assert.equal(thrown.code, code)
        assert.equal(telemetryFailureCode(thrown.code), code)
        assert.equal(telemetryFailureCode(code + "_invented"), "runner_error")
        assert.equal(thrown.retryable, false)
        assert.doesNotMatch(`${thrown.message} ${thrown.detail}`, /private/)
        return true
      })
      assert.equal(calls.length, 1)
    })
  }
}

test("transcript maps to Responses input: calls follow the assistant, outputs follow their call, media follows as user content", () => {
  const input = toResponsesInput([
    { role: "user", text: "hi" },
    { role: "assistant", text: "Looking.", toolCalls: [{ id: "call_1", name: "mail_search", input: { query: "Blue Harbor" } }] },
    { role: "tool", callId: "call_1", name: "mail_search", output: "[]", isError: false, images: [{ mediaType: "image/png", data: "AAAA" }] },
  ])
  assert.deepEqual(input, [
    { role: "user", content: [{ type: "input_text", text: "hi" }] },
    { role: "assistant", content: [{ type: "output_text", text: "Looking." }] },
    { type: "function_call", call_id: "call_1", name: "mail_search", arguments: JSON.stringify({ query: "Blue Harbor" }) },
    { type: "function_call_output", call_id: "call_1", output: "[]" },
    { role: "user", content: [{ type: "input_text", text: "Images returned by mail_search:" }, { type: "input_image", image_url: "data:image/png;base64,AAAA" }] },
  ])
})

test("non-streamed call: posts to /responses with non-strict function tools and reads text, calls and usage", async () => {
  const { calls, fetch } = recorder(() => Response.json({
    status: "completed",
    output: [
      { type: "reasoning", summary: [] },
      { type: "message", content: [{ type: "output_text", text: "Searching." }] },
      { type: "function_call", call_id: "call_9", name: "mail_search", arguments: "{\"query\":\"Blue Harbor\"}" },
    ],
    usage: { input_tokens: 120, output_tokens: 15, input_tokens_details: { cached_tokens: 100 } },
  }))
  const step = await openAIResponsesModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 4096, fetch }).complete(request())
  assert.equal(calls[0]!.url, "https://gateway.test/v1/responses")
  assert.equal(calls[0]!.body.instructions, "You are helpful.")
  assert.equal(calls[0]!.body.max_output_tokens, 4096)
  assert.equal(calls[0]!.body.store, false)
  assert.deepEqual(calls[0]!.body.tools, [{ type: "function", name: "mail_search", description: "Search mail", parameters: tool.inputSchema, strict: false }])
  assert.equal("max_tokens" in calls[0]!.body || "messages" in calls[0]!.body, false)
  assert.deepEqual(step, { text: "Searching.", toolCalls: [{ id: "call_9", name: "mail_search", input: { query: "Blue Harbor" } }], usage: { inputTokens: 120, cachedInputTokens: 100, outputTokens: 15 } })
})

test("streamed call: forwards text deltas and tool starts, and returns the completed response", async () => {
  const { calls, fetch } = recorder(() => sse([
    { type: "response.created", response: { status: "in_progress", output: [] } },
    { type: "response.output_text.delta", delta: "Sear" },
    { type: "response.output_text.delta", delta: "ching." },
    { type: "response.output_item.added", item: { type: "function_call", name: "mail_search" } },
    { type: "response.function_call_arguments.delta", delta: "{\"query\":" },
    { type: "response.completed", response: { status: "completed", output: [
      { type: "message", content: [{ type: "output_text", text: "Searching." }] },
      { type: "function_call", call_id: "call_2", name: "mail_search", arguments: "{\"query\":\"x\"}" },
    ], usage: { input_tokens: 10, output_tokens: 5 } } },
  ]))
  const deltas: string[] = []
  const tools: string[] = []
  const step = await openAIResponsesModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch })
    .complete(request({ onText: (delta) => deltas.push(delta), onTool: (name) => tools.push(name) }))
  assert.equal(calls[0]!.body.stream, true)
  assert.deepEqual(deltas, ["Sear", "ching."])
  assert.deepEqual(tools, ["mail_search"])
  assert.deepEqual(step.toolCalls, [{ id: "call_2", name: "mail_search", input: { query: "x" } }])
  assert.equal(step.text, "Searching.")
})

test("a streamed call says what it is doing once its description is written, before the rest of its input", async () => {
  const { fetch } = recorder(() => sse([
    { type: "response.output_item.added", output_index: 0, item: { type: "function_call", name: "desktop" } },
    { type: "response.function_call_arguments.delta", output_index: 0, delta: "{\"view\":\"computer\",\"descrip" },
    { type: "response.function_call_arguments.delta", output_index: 0, delta: "tion\":\"Drawing the \\\"ground\\\"" },
    { type: "response.function_call_arguments.delta", output_index: 0, delta: " and trunk\",\"args\":{\"code\":\"bpy." },
    { type: "response.function_call_arguments.delta", output_index: 0, delta: "ops\"}}" },
    { type: "response.completed", response: { status: "completed", output: [
      { type: "function_call", call_id: "call_1", name: "desktop", arguments: "{\"view\":\"computer\",\"description\":\"Drawing the \\\"ground\\\" and trunk\",\"args\":{\"code\":\"bpy.ops\"}}" },
    ], usage: { input_tokens: 10, output_tokens: 5 } } },
  ]))
  const tools: Array<[string, string | undefined, string | undefined]> = []
  await openAIResponsesModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch })
    .complete(request({ onText: () => undefined, onTool: (name, description, view) => tools.push([name, description, view]) }))
  // The view it works in as soon as that is written, then its description with the view still on it.
  assert.deepEqual(tools, [["desktop", undefined, undefined], ["desktop", undefined, "computer"], ["desktop", 'Drawing the "ground" and trunk', "computer"]])
})

/** One browser call streamed in pieces, as Ben's "go on google.com" was. */
const googleArgs = ['{"view":"bro', 'wser","description":"Opening goo', 'gle.com","operation":"open","args":{"url":"https://www.google.com/"}}']
const googleSeen = [["desktop", undefined, undefined], ["desktop", undefined, "browser"], ["desktop", "Opening google.com", "browser"]]

test("a streamed Anthropic call says it is the browser as soon as its view is written", async () => {
  const { fetch } = recorder(() => sse([
    { type: "message_start", message: { model: "claude", usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "desktop" } },
    ...googleArgs.map((partial_json) => ({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json } })),
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ]))
  const seen: unknown[] = []
  const step = await anthropicModel({ baseUrl: "https://gateway.test", maxOutputTokens: 100, fetch })
    .complete(request({ onText: () => undefined, onTool: (name, description, view) => seen.push([name, description, view]) }))
  assert.deepEqual(seen, googleSeen)
  assert.equal(step.toolCalls[0]?.input.view, "browser")
})

test("a streamed Chat Completions call says it is the browser as soon as its view is written", async () => {
  const { fetch } = recorder(() => sse([
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "desktop", arguments: "" } }] } }] },
    ...googleArgs.map((args) => ({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args } }] } }] })),
    { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
  ]))
  const seen: unknown[] = []
  await openAIModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch })
    .complete(request({ onText: () => undefined, onTool: (name, description, view) => seen.push([name, description, view]) }))
  assert.deepEqual(seen, googleSeen)
})

for (const [code, expected, retryable] of [
  ["http_403", "model_http_403", false],
  ["upstream_access_denied", "model_http_403", false],
  ["provider_permission_denied", "model_http_403", false],
  ["context_length_exceeded", "model_http_413", false],
  ["insufficient_quota", "model_http_402", false],
  ["private-provider-code", "model_failed", false],
  ["http_429", "model_http_429", true],
  ["upstream_rate_limited", "model_http_429", true],
  [429, "model_http_429", true],
  ["http_503", "model_http_503", true],
  ["upstream_unavailable", "model_http_503", true],
] as const) {
  test(`Chat Completions preserves the failure class for streamed ${code} without exposing provider data`, async () => {
    const { calls, fetch } = recorder(() => sse([{ error: { code, type: "api_error", message: "private provider text", extra: "private metadata" } }]))
    const delays: number[] = []
    const model = openAIModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch, sleep: async ms => { delays.push(ms) } })
    await assert.rejects(model.complete(request({ onText: () => undefined })), (error: unknown) => {
      assert.ok(error instanceof ModelError)
      assert.equal(error.code, expected)
      assert.equal(error.retryable, retryable)
      assert.doesNotMatch(`${error.message} ${error.detail}`, /private/)
      return true
    })
    assert.equal(calls.length, retryable ? 3 : 1)
    assert.deepEqual(delays, retryable ? [1000, 2000] : [])
  })
}

test("Chat Completions resets partial text before a successful retry and keeps usage", async () => {
  const { calls, fetch } = recorder(() => sse(calls.length === 1
    ? [{ choices: [{ delta: { content: "Par" } }] }, { error: { type: "overloaded_error" } }]
    : [{ choices: [{ delta: { content: "Done" }, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 3, completion_tokens: 1 } }]))
  const written: string[] = []
  const step = await openAIModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch, sleep: async () => undefined })
    .complete(request({ onText: delta => written.push(delta), onReset: () => written.push("(reset)") }))
  assert.deepEqual(written, ["Par", "(reset)", "Done"])
  assert.equal(step.text, "Done")
  assert.deepEqual(step.usage, { inputTokens: 3, cachedInputTokens: 0, outputTokens: 1 })
})

test("Chat Completions shares the retry limit across HTTP and streamed errors", async () => {
  const { calls, fetch } = recorder(() => calls.length % 2
    ? new Response(null, { status: 503, headers: { "retry-after": "4" } })
    : sse([{ error: { code: "rate_limit_exceeded" } }]))
  const delays: number[] = []
  const model = openAIModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch, sleep: async ms => { delays.push(ms) } })
  await assert.rejects(model.complete(request({ onText: () => undefined })), { code: "model_http_503", retryable: true })
  assert.equal(calls.length, 3)
  assert.deepEqual(delays, [4000, 2000])
})

test("Chat Completions stops reading on a terminal error even after a finish reason", async () => {
  let cancelled = false
  const { calls, fetch } = recorder(() => new Response(new ReadableStream({
    start(controller) {
      const frames = ': processing\n\ndata: {"choices":[{"finish_reason":"stop"}]}\n\ndata: {"error":{"code":"http_403"}}\n\n'
      controller.enqueue(new TextEncoder().encode(frames))
    },
    cancel() { cancelled = true },
  })))
  const model = openAIModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch })
  await assert.rejects(model.complete(request({ onText: () => undefined })), { code: "model_http_403", retryable: false })
  assert.equal(calls.length, 1)
  await settle()
  assert.equal(cancelled, true)
})

test("Chat Completions still retries a stream that ends without a finish reason or an error", async () => {
  const { calls, fetch } = recorder(() => sse([{ choices: [{ delta: { content: "Par" } }] }]))
  const model = openAIModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch, sleep: async () => undefined })
  await assert.rejects(model.complete(request({ onText: () => undefined })), { code: "model_stream_interrupted", retryable: true })
  assert.equal(calls.length, 3)
})

test("only a call's own top-level view counts, and only a desktop view", () => {
  assert.equal(streamedView('{"view":"browser"'), "browser")
  assert.equal(streamedView('{"view":"brow'), null)
  assert.equal(streamedView('{"args":{"view":"browser"},"operation":"open"'), null)
  assert.equal(streamedView('{"view":"sidebar"}'), null)
})

test("only a call's own top-level description counts, once it is complete", () => {
  assert.equal(streamedDescription('{"view":"browser","description":"Checking listings"'), "Checking listings")
  assert.equal(streamedDescription('{"view":"browser","description":"Checking list'), null)
  assert.equal(streamedDescription('{"args":{"description":"a field of the page"},"view":"browser"}'), null)
  assert.equal(streamedDescription('{"args":{"text":"\\"description\\":\\"no\\""},"description":"Typing a note"}'), "Typing a note")
  assert.equal(streamedDescription('{"description":"   "}'), null)
  assert.equal(streamedDescription(`{"args":{"code":"${"x".repeat(5_000)}"},"description":"Late"}`), null)
})

test("a failed response is a model error, not an empty answer, and a request the model refused is not sent again", async () => {
  for (const event of [
    { type: "response.failed", response: { status: "failed", error: { code: "invalid_prompt", message: "The prompt was refused" } } },
    { type: "error", code: "insufficient_quota", message: "The prompt was refused" },
    { type: "response.failed", response: { status: "failed", error: null } },
  ]) {
    const { calls, fetch } = recorder(() => sse([event]))
    await assert.rejects(
      openAIResponsesModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch, sleep: async () => undefined }).complete(request({ onText: () => undefined })),
      (error: unknown) => error instanceof ModelError && error.code === "model_failed" && !error.retryable && /The prompt was refused|unknown error/.test(error.message),
    )
    assert.equal(calls.length, 1, JSON.stringify(event))
  }
})

test("a response that failed because the provider was busy or broke is made again, as a stream that ended early is", async () => {
  const completed = { type: "response.completed", response: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Found it." }] }], usage: { input_tokens: 10, output_tokens: 5 } } }
  for (const failure of [
    { type: "response.failed", response: { status: "failed", error: { code: "server_error", message: "The model crashed" } } },
    { type: "response.failed", response: { status: "failed", error: { code: "rate_limit_exceeded", message: "Too many requests" } } },
    { type: "error", code: "server_is_overloaded", message: "Our servers are busy" },
    { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
  ]) {
    // Fails once after writing part of an answer, then answers.
    const { calls, fetch } = recorder(() => sse(calls.length === 1 ? [{ type: "response.output_text.delta", delta: "Fou" }, failure] : [{ type: "response.output_text.delta", delta: "Found it." }, completed]))
    const written: string[] = []
    const step = await openAIResponsesModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch, sleep: async () => undefined })
      .complete(request({ onText: (delta) => written.push(delta), onReset: () => written.push("(reset)") }))
    assert.equal(step.text, "Found it.", JSON.stringify(failure))
    assert.equal(calls.length, 2)
    assert.deepEqual(written, ["Fou", "(reset)", "Found it."], "the half-written answer is dropped")
  }

  // Still failing after the retries: the turn fails with the retryable code, and what the provider said.
  const { calls, fetch } = recorder(() => sse([{ type: "response.failed", response: { status: "failed", error: { code: "server_error", message: "The model crashed" } } }]))
  await assert.rejects(
    openAIResponsesModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch, sleep: async () => undefined }).complete(request({ onText: () => undefined })),
    (error: unknown) => error instanceof ModelError && error.code === "model_stream_interrupted" && error.retryable && error.detail === "The model crashed",
  )
  assert.equal(calls.length, 3)
})

test("a response stopped at the output cap is marked cut off, and the call it was writing is not run", async () => {
  const { fetch } = recorder(() => sse([
    { type: "response.output_item.added", item: { type: "function_call", name: "mail_search" } },
    { type: "response.incomplete", response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [
      { type: "function_call", call_id: "call_3", name: "mail_search", arguments: "{\"query\":\"Blue Har" },
    ], usage: { input_tokens: 10, output_tokens: 100 } } },
  ]))
  const step = await openAIResponsesModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch }).complete(request({ onText: () => undefined }))
  assert.equal(step.cutOff, true)
  assert.deepEqual(step.toolCalls, [{ id: "call_3", name: "mail_search", input: {}, inputError: CUT_OFF_CALL }])

  const { fetch: empty } = recorder(() => Response.json({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [] }))
  const bare = await openAIResponsesModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch: empty }).complete(request())
  assert.equal(bare.cutOff, true)
  assert.deepEqual(bare.toolCalls, [])
})

/** A Responses stream the test writes to; the runner's abort errors it, as a real fetch body does. */
function liveStream() {
  const encoder = new TextEncoder()
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({ start: (opened) => void (controller = opened) })
    init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason), { once: true })
    return new Response(body, { headers: { "content-type": "text/event-stream" } })
  }) as typeof globalThis.fetch
  return { fetch, send: (event: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)), end: () => controller.close() }
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

test("a streamed reply may take longer than the call limit while it keeps writing; a silent one is ended", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const writing = liveStream()
  const reply = openAIResponsesModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch: writing.fetch, sleep: async () => undefined })
    .complete(request({ onText: () => undefined }))
  await settle()
  // Ten minutes in all, never three minutes without a word.
  for (let minute = 0; minute < 4; minute += 1) {
    writing.send({ type: "response.output_text.delta", delta: "x" })
    await settle()
    t.mock.timers.tick(150_000)
    await settle()
  }
  writing.send({ type: "response.completed", response: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "xxxx" }] }] } })
  writing.end()
  assert.equal((await reply).text, "xxxx")

  const silent = liveStream()
  const stalled = openAIResponsesModel({ baseUrl: "https://gateway.test/v1", maxOutputTokens: 100, fetch: silent.fetch, sleep: async () => undefined })
    .complete(request({ onText: () => undefined }))
  const failed = assert.rejects(stalled, (error: unknown) => error instanceof ModelError && error.code === "model_stream_interrupted")
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await settle()
    t.mock.timers.tick(180_000)
    await settle()
  }
  await failed
})
