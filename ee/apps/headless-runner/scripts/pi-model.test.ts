import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { findPackageJSON } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import type { AssistantMessage, Context } from "@earendil-works/pi-ai"
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow"
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry"
import { contentText } from "@earendil-works/pi-ai/utils/text"
import { AgentDoc, createRegistry, defineExtension, defineTool, Harness, MemoryStorage, ProviderDoc } from "@earendil-works/pi-durable"
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node"
import { z } from "zod"
import { anthropicModel, ModelError, openAIModel, openAIResponsesModel, type ModelClient, type ModelStep } from "../src/model.js"
import { PI_PROVIDER, type PiModelCall, type PiModelFailure, type PiModelsInput } from "../src/pi/contract.js"
import { createPiModels, PI_MODEL_RETRY } from "../src/pi/model.js"
import { answerChunks, parameters, paths, promptMarker, protocols, toolMarker, toolName, type Protocol } from "./pi-spike/providers/fixtures.js"
import { checker, scanAfterCheckpoint, scanDatabase } from "./pi-spike/providers/scan.js"

type ChordContext = Parameters<typeof Harness.open>[2]
const chordPackageSchema = z.object({ exports: z.object({ "./context": z.object({ import: z.string() }) }) })
const chordContext = async () => {
  const pkg = findPackageJSON("@earendil-works/chord", import.meta.resolve("@earendil-works/pi-durable"))
  assert.ok(pkg, "Pi Durable's Chord package is missing")
  const manifest = chordPackageSchema.parse(JSON.parse(await readFile(pkg, "utf8")))
  const { BACKGROUND_CONTEXT }: { BACKGROUND_CONTEXT: ChordContext } = await import(pathToFileURL(join(dirname(pkg), manifest.exports["./context"].import)).href)
  return BACKGROUND_CONTEXT
}

const limits = { contextWindow: 32_768, maxOutputTokens: 512 }
const stillImage = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lD8AAAAASUVORK5CYII="
const image = { type: "image" as const, mimeType: "image/png", data: stillImage }
const step = (text: string): ModelStep => ({ text, toolCalls: [], usage: { inputTokens: 40, cachedInputTokens: 10, outputTokens: 5 } })
const user = (content: string): Context["messages"][number] => ({ role: "user", content, timestamp: 1 })
const prompt: Context = { messages: [user("A mock prompt")] }

function latch<T>() {
  let resolve: ((value: T) => void) | undefined
  const promise = new Promise<T>(done => { resolve = done })
  assert.ok(resolve)
  return { promise, resolve }
}

function modelRegistry(resolve: PiModelsInput["resolve"], callbacks: Pick<PiModelsInput, "onFailure" | "onAnswered" | "onText" | "onReset"> = {}) {
  const setup = createPiModels({ resolve, ...limits, ...callbacks })
  const definition = setup.models.getModel(setup.model.provider, setup.model.modelId)
  assert.ok(definition)
  return { ...setup, definition }
}

function fake(complete: ModelClient["complete"]): PiModelCall {
  return { client: { complete }, apiKey: "fake-test-key", model: "fixed-fixture-name" }
}

test("streams text before completion, tool calls in order, and maps usage and cutoff", { timeout: 4_000 }, async () => {
  const gate = latch<void>()
  const answered: string[] = []
  const call = fake(async request => {
    request.onText?.("First ")
    await gate.promise
    request.onText?.("second")
    return { ...step("First second"), model: "test-provider-answered-as", cutOff: true,
      toolCalls: [{ id: "fixture-call", name: toolName, input: { query: "mock", nested: [{ ok: true }] } }] }
  })
  const { models, model, definition } = modelRegistry(() => call, { onAnswered: model => answered.push(model) })
  assert.deepEqual(model, { provider: PI_PROVIDER, modelId: "runner" })
  assert.equal(definition.contextWindow, limits.contextWindow)
  assert.equal(definition.maxTokens, limits.maxOutputTokens)
  assert.equal(definition.baseUrl, "")
  const stream = models.streamSimple(definition, prompt)
  const events: string[] = []
  const deltas: string[] = []
  for await (const event of stream) {
    events.push(event.type)
    if (event.type === "text_delta") {
      deltas.push(event.delta)
      if (deltas.length === 1) gate.resolve()
    }
    if (event.type === "text_end") assert.equal(event.content, "First second")
    if (event.type === "toolcall_end") assert.deepEqual(event.toolCall.arguments, { query: "mock", nested: [{ ok: true }] })
    if (event.type === "done") assert.equal(event.reason, "length")
  }
  assert.deepEqual(events, ["start", "text_start", "text_delta", "text_delta", "text_end", "toolcall_start", "toolcall_end", "done"])
  assert.deepEqual(deltas, ["First ", "second"])
  const terminal = await stream.result()
  assert.equal(contentText(terminal.content), "First second")
  assert.equal(terminal.stopReason, "length")
  assert.deepEqual(terminal.usage, { input: 30, output: 5, cacheRead: 10, cacheWrite: 0, totalTokens: 45, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } })
  assert.deepEqual(answered, ["test-provider-answered-as"])
  assert.equal(terminal.model, model.modelId)
  assert.equal(terminal.responseModel, undefined)
})

test("forwards adapter text and reset taps synchronously even when callbacks throw", async () => {
  const taps: string[] = []
  let tapsWereSynchronous = false
  const call = fake(async request => {
    request.onText?.("discard ")
    request.onReset?.()
    request.onText?.("replacement ")
    request.onText?.("answer")
    tapsWereSynchronous = taps.join(",") === "discard ,reset,replacement ,answer"
    return step("replacement answer")
  })
  const { models, definition } = modelRegistry(() => call, {
    onText: delta => {
      taps.push(delta)
      throw new Error("broken text tap")
    },
    onReset: () => {
      taps.push("reset")
      throw new Error("broken reset tap")
    },
  })
  const stream = models.stream(definition, prompt)
  const deltas: string[] = []
  const ends: string[] = []
  for await (const event of stream) {
    if (event.type === "text_delta") deltas.push(event.delta)
    if (event.type === "text_end") ends.push(event.content)
  }
  assert.equal(tapsWereSynchronous, true)
  assert.deepEqual(taps, ["discard ", "reset", "replacement ", "answer"])
  assert.deepEqual(deltas, ["discard ", "replacement ", "answer"])
  assert.deepEqual(ends, ["", "replacement answer"])
  assert.deepEqual((await stream.result()).content, [{ type: "text", text: "replacement answer" }])
})

test("re-reads the client, key and alias on every provider request", async () => {
  let current: PiModelCall | null = null
  let resolves = 0
  const observed: { clientVersion: number; model: string; key: string }[] = []
  const version = (clientVersion: number) => ({
    model: `fake-model-${clientVersion}`,
    apiKey: `fake-api-key-${clientVersion}`,
    client: { complete: async ({ model, apiKey }: Parameters<ModelClient["complete"]>[0]) => {
      observed.push({ clientVersion, model, key: apiKey })
      return step(`reply ${clientVersion}`)
    } },
  })
  const { models, definition } = modelRegistry(() => {
    resolves += 1
    return current
  })
  for (const index of [1, 2]) {
    current = version(index)
    const answer = await models.completeSimple(definition, prompt)
    assert.equal(contentText(answer.content), `reply ${index}`)
    assert.equal(answer.stopReason, "stop")
  }
  assert.equal(resolves, 2)
  assert.deepEqual(observed, [1, 2].map(clientVersion => ({ clientVersion, model: `fake-model-${clientVersion}`, key: `fake-api-key-${clientVersion}` })))
})

test("folds system/tool declarations, carries images, and reconstructs Anthropic cache boundaries", async () => {
  const call = fake(async request => {
    assert.equal(request.system, "Initial system\n\nLater instructions")
    assert.deepEqual(request.tools, [{ name: toolName, description: "Added tool", inputSchema: parameters }])
    const messages = request.messages
    assert.deepEqual(messages.map(message => message.role), ["user", "assistant", "user", "assistant", "user", "assistant", "user", "assistant", "tool"])
    assert.deepEqual([...request.cacheAfter ?? []], [messages[3], messages[5], messages[8]])
    const photo = { mediaType: image.mimeType, data: image.data }
    assert.deepEqual(messages[6], { role: "user", text: "Current user photo", images: [photo] })
    assert.deepEqual(messages[8], { role: "tool", callId: "test-call", name: toolName, output: "Tool photo", images: [photo], isError: false })
    return step("Converted")
  })
  const { models, definition } = modelRegistry(() => call)
  const previous: AssistantMessage = { role: "assistant", api: definition.api, provider: PI_PROVIDER, model: definition.id,
    stopReason: "stop", timestamp: 2, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    content: [{ type: "text", text: "Past answer" }] }
  const result = await models.complete(definition, {
    systemPrompt: "Initial system",
    tools: [{ name: "removed_tool", description: "Unused", parameters }],
    messages: [user("Old"), previous, user("Newer"), previous, user("Newest"), previous,
      { ...previous, stopReason: "error" },
      { role: "system", content: "Later instructions", toolsRemoved: [{ name: "removed_tool" }], toolsAdded: [{ name: toolName, description: "Added tool", parameters }], timestamp: 3 },
      { role: "user", content: [{ type: "text", text: "Current user photo" }, image], timestamp: 4 },
      { ...previous, stopReason: "toolUse", content: [{ type: "toolCall", id: "test-call", name: toolName, arguments: {} }] },
      { role: "toolResult", toolCallId: "test-call", toolName, isError: false, content: [{ type: "text", text: "Tool photo" }, image], timestamp: 5 },
    ],
  })
  assert.equal(result.stopReason, "stop")
})

test("missing credentials fail before start and are not retryable", async () => {
  const failures: PiModelFailure[] = []
  const { models, definition } = modelRegistry(() => null, { onFailure: failure => failures.push(failure) })
  const stream = models.streamSimple(definition, prompt)
  const eventTypes: string[] = []
  for await (const event of stream) eventTypes.push(event.type)
  assert.deepEqual(eventTypes, ["error"])
  const message = await stream.result()
  assert.equal(message.stopReason, "error")
  assert.equal(isRetryableAssistantError(message), false)
  assert.deepEqual(failures, [{ code: "model_credentials_missing", retryable: false }])
})

test("cancels an in-flight request and reports aborted without its reason", { timeout: 4_000 }, async () => {
  const failures: PiModelFailure[] = []
  const passedSignal = latch<AbortSignal>()
  const caller = new AbortController()
  const call = fake(request => {
    passedSignal.resolve(request.signal)
    return new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true }))
  })
  const { models, definition } = modelRegistry(() => call, { onFailure: failure => failures.push(failure) })
  const stream = models.streamSimple(definition, prompt, { signal: caller.signal })
  const signal = await passedSignal.promise
  caller.abort(new Error("do-not-persist-abort-reason"))
  assert.equal(signal.aborted, true)
  const message = await stream.result()
  assert.equal(message.stopReason, "aborted")
  assert.equal(message.errorMessage, "Model request cancelled.")
  assert.deepEqual(failures, [])
})

const upstream = "fake-upstream-detail-do-not-persist"
const errors = [
  ["503", new ModelError("model_http_503", `raw ${upstream}`, true, 0, upstream), "The model service is temporarily unavailable.", true, false],
  ["429 throttling", new ModelError("model_http_429", `Too many tokens; please wait ${upstream}`, true), "The model service is temporarily unavailable.", true, false],
  ["401", new ModelError("model_http_401", `raw ${upstream}`, false, undefined, upstream), "Model request failed.", false, false],
  ["Anthropic overflow", new ModelError("model_http_400", `raw ${upstream}`, false, undefined, `prompt is too long: ${upstream}`), "The input exceeds the context window.", false, true],
  ["Chat Completions overflow", new ModelError("model_http_400", `raw {\"error\":{\"code\":\"context_length_exceeded\",\"message\":\"${upstream}\"}}`, false, undefined, upstream), "The input exceeds the context window.", false, true],
  ["Responses stream overflow", new ModelError("model_failed", `raw ${upstream}`, false, undefined, `Your input exceeds the context window of this model ${upstream}`), "The input exceeds the context window.", false, true],
  ["bodyless 413", new ModelError("model_http_413", `raw ${upstream}`, false), "The input exceeds the context window.", false, true],
] as const

for (const [kind, error, sanitized, retryable, overflow] of errors) {
  test(`${kind}: Pi receives only the fixed message and the runner receives ModelError metadata`, async () => {
    const failures: PiModelFailure[] = []
    const call = fake(async () => { throw error })
    const { models, definition } = modelRegistry(() => call, { onFailure: failure => failures.push(failure) })
    const stream = models.streamSimple(definition, prompt)
    const eventTypes: string[] = []
    for await (const event of stream) {
      eventTypes.push(event.type)
      if (event.type === "error") assert.equal(event.error.errorMessage, sanitized)
    }
    const message = await stream.result()
    assert.deepEqual(eventTypes, ["start", "error"])
    assert.equal(message.stopReason, "error")
    assert.equal(message.errorMessage, sanitized)
    assert.equal(isRetryableAssistantError(message), retryable)
    assert.equal(isContextOverflow(message), overflow)
    assert.deepEqual(failures, [{ code: error.code, detail: error.detail, retryable: error.retryable }])
  })
}

test("Harness retries transient failures once, but not terminal failures", { timeout: 6_000 }, async () => {
  const ctx = await chordContext()
  for (const retryable of [true, false]) {
    let attempts = 0
    const call = fake(async () => {
      attempts += 1
      throw new ModelError(retryable ? "model_http_503" : "model_http_401", `raw ${upstream}`, retryable)
    })
    const { models, model } = modelRegistry(() => call)
    const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry(), settings: { retry: { ...PI_MODEL_RETRY, baseDelayMs: 2 } } }, ctx)
    try {
      const root = await harness.root(ctx, { agent: { model } })
      const submission = await root.submit({ type: "input", content: "Retry fixture" }, ctx)
      assert.equal((await submission.wait(ctx)).status, "unanswered")
      assert.equal(attempts, retryable ? 2 : 1)
    } finally {
      await harness.close(ctx)
    }
  }
})

test("Harness compacts on a sanitized overflow even with ordinary retries disabled", { timeout: 6_000 }, async () => {
  const ctx = await chordContext()
  let attempts = 0
  let summaries = 0
  const call = fake(async request => {
    const newest = request.messages.at(-1)
    if (newest?.role === "user" && newest.text.startsWith("<conversation>")) {
      summaries += 1
      return step("Sanitized compaction summary")
    }
    attempts += 1
    if (attempts === 2) throw new ModelError("model_http_400", `raw ${upstream}`, false, undefined, "prompt is too long: 900 > 800")
    return step(`Fixture response ${attempts}`)
  })
  const { models, model } = modelRegistry(() => call)
  const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry(), settings: {
    retry: { enabled: false }, compaction: { enabled: true, reserveTokens: 512, keepRecentTokens: 1, backgroundTokens: 0 },
  } }, ctx)
  try {
    const root = await harness.root(ctx, { agent: { model } })
    for (const content of ["Earlier text to compact and summarize", "Later text to retain, then answer"]) {
      const submission = await root.submit({ type: "input", content }, ctx)
      assert.equal((await submission.wait(ctx)).status, "done")
    }
    assert.equal(summaries, 1)
    assert.equal(attempts, 3)
    await root.waitForIdle(ctx)
    const entries = (await root.context(ctx)).entries
    assert.ok(entries.some(entry => entry.kind === "pi.compaction"))
  } finally {
    await harness.close(ctx)
  }
})

const clients = { "anthropic-messages": anthropicModel, "openai-completions": openAIModel, "openai-responses": openAIResponsesModel }
const keyFor = (step: number) => `fixture-test-private-key-${step}-sentinel`
const aliasFor = (step: number) => `fixture-request-model-${step}-sentinel`
const localHeader = "fixture-private-header-sentinel"
const callId = "gateway_fixture_call"
const adapterBase = "/v1/fixture-sensitive-base-url"
const authValue = (protocol: Protocol, key: string) => protocol === "anthropic-messages" ? key : `Bearer ${key}`

async function listen(protocol: Protocol, handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>) {
  const server = createServer((req, res) => {
    void handler(req, res).catch(() => {
      if (res.headersSent) res.destroy()
      else res.writeHead(500).end()
    })
  })
  for (let port = 44100; port <= 44199; port += 1) {
    const bound = await new Promise<boolean>((resolve, reject) => {
      const onListen = () => {
        server.off("error", onError)
        resolve(true)
      }
      const onError = (error: NodeJS.ErrnoException) => {
        server.off("listening", onListen)
        if (error.code === "EADDRINUSE") resolve(false)
        else reject(error)
      }
      server.once("error", onError).once("listening", onListen)
      server.listen(port, "127.0.0.1")
    })
    if (!bound) continue
    return {
      baseUrl: `http://127.0.0.1:${port}${adapterBase}`,
      close: () => new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve())
        server.closeAllConnections()
      }),
    }
  }
  throw new Error(`No localhost fixture port available for ${protocol}`)
}

function reply(res: ServerResponse, protocol: Protocol, first: boolean, model: string) {
  const text = answerChunks(1).join("")
  const args = { query: "fixture-1" }
  res.writeHead(200, { "content-type": "text/event-stream" })
  const send = (event: object) => res.write(`data: ${JSON.stringify(event)}\n\n`)
  if (protocol === "anthropic-messages") {
    send({ type: "message_start", message: { model, usage: { input_tokens: 8, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 } } })
    send({ type: "content_block_start", index: 0, content_block: first ? { type: "tool_use", id: callId, name: toolName } : { type: "text", text: "" } })
    send({ type: "content_block_delta", index: 0, delta: first ? { partial_json: JSON.stringify(args) } : { text } })
    send({ type: "message_delta", delta: { stop_reason: first ? "tool_use" : "end_turn" }, usage: { output_tokens: 4 } })
    send({ type: "message_stop" })
  } else if (protocol === "openai-completions") {
    send({ model, choices: [{ index: 0, delta: first ? { tool_calls: [{ index: 0, id: callId, function: { name: toolName, arguments: JSON.stringify(args) } }] } : { content: text }, finish_reason: first ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 11, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 2 } } })
  } else {
    if (!first) send({ type: "response.output_text.delta", delta: text })
    send({ type: "response.completed", response: { model, status: "completed",
      output: [first ? { type: "function_call", name: toolName, call_id: callId, arguments: JSON.stringify(args) } : { type: "message", content: [{ type: "output_text", text }] }],
      usage: { input_tokens: 11, output_tokens: 4, input_tokens_details: { cached_tokens: 2 } },
    } })
  }
  res.end()
}

async function startGateway(protocol: Protocol) {
  const seen: { validKey: boolean; validModel: boolean; toolLinked: boolean; toolImage: boolean; userImage: boolean; validHeader: boolean }[] = []
  const gateway = await listen(protocol, async (req, res) => {
    if (req.method !== "POST" || req.url !== adapterBase + paths[protocol]) {
      res.writeHead(404).end()
      return
    }
    req.setEncoding("utf8")
    let raw = ""
    for await (const chunk of req) raw += chunk
    const { model } = z.object({ model: z.string() }).parse(JSON.parse(raw))
    const attempt = seen.length + 1
    const headerName = protocol === "anthropic-messages" ? "x-api-key" : "authorization"
    const validKey = req.headers[headerName] === authValue(protocol, keyFor(attempt))
      && req.headers[headerName === "x-api-key" ? "authorization" : "x-api-key"] === undefined
    const validModel = model === aliasFor(attempt)
    const validHeader = req.headers["x-test-header"] === localHeader
    const fields = protocol === "anthropic-messages" ? ["id", "tool_use_id"] : protocol === "openai-completions" ? ["id", "tool_call_id"] : ["call_id", "call_id"]
    const firstAt = raw.indexOf(`"${fields[0]}":"${callId}"`)
    const toolLinked = raw.includes(toolMarker(1)) && firstAt >= 0 && raw.includes(`"${fields[1]}":"${callId}"`, firstAt + 1)
    seen.push({ validKey, validModel, validHeader, toolLinked, toolImage: raw.includes(stillImage), userImage: raw.includes("ZmFrZS11c2VyLWltYWdl") })
    if (attempt === 3 || !validKey || !validModel || !validHeader) {
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: `echo ${keyFor(attempt)} ${aliasFor(attempt)} ${localHeader} ${gateway.baseUrl}` } }))
      return
    }
    reply(res, protocol, attempt === 1, aliasFor(attempt))
  })
  return { ...gateway, seen }
}

async function verifyRoundTrip(protocol: Protocol, file?: string) {
  const ctx = await chordContext()
  const gateway = await startGateway(protocol)
  try {
    const storage = file ? await openNodeSqliteStorage(file) : new MemoryStorage()
    const client = clients[protocol]({ baseUrl: gateway.baseUrl, maxOutputTokens: limits.maxOutputTokens, headers: { "x-test-header": localHeader } })
    const answered: string[] = []
    const failures: PiModelFailure[] = []
    let requests = 0
    const { model, models } = modelRegistry(() => {
      requests += 1
      return { client, apiKey: keyFor(requests), model: aliasFor(requests) }
    }, { onAnswered: name => answered.push(name), onFailure: error => failures.push(error) })
    const registry = createRegistry()
    registry.install(defineExtension({ name: "test-tools", tools: [defineTool({ name: toolName, description: "Find a mock capability", parameters,
      execute: async args => {
        assert.deepEqual(args, { query: "fixture-1" })
        return { output: [{ type: "text", text: toolMarker(1) }, image] }
      },
    })] }))
    const harness = await Harness.open(storage, { models, registry, settings: { retry: PI_MODEL_RETRY, compaction: { enabled: false } } }, ctx)
    const witness = file ? new DatabaseSync(file, { readOnly: true }) : undefined
    const credentials = [1, 2, 3].map(index => ({ key: keyFor(index), token: `not-used-${index}-sentinel` }))
    const { found } = checker(credentials)
    const aliases = credentials.map((_, index) => aliasFor(index + 1))
    const markers = [gateway.baseUrl, adapterBase, localHeader, ...aliases]
    const leak = (data: Buffer | string) => found(data) || markers.some(marker => data.includes(marker))
    try {
      const root = await harness.root(ctx, { agent: { model, instructions: "Use the fixture tool." } })
      const submission = await root.submit({ type: "input", content: [{ type: "text", text: promptMarker(1) }, { ...image, data: "ZmFrZS11c2VyLWltYWdl" }] }, ctx)
      assert.equal((await submission.wait(ctx)).status, "done")
      await root.waitForIdle(ctx)
      assert.equal(requests, 2)
      assert.equal(gateway.seen.length, 2)
      assert.ok(gateway.seen.every(entry => entry.validKey && entry.validModel && entry.validHeader && entry.userImage), "Gateway did not receive the active model, auth, headers and user image")
      assert.ok(gateway.seen[1]?.toolLinked && gateway.seen[1].toolImage, "Gateway did not receive the linked tool result and its image")
      const transcript = (await root.context(ctx)).entries.flatMap(entry => entry.model ?? [])
      assert.ok(transcript.some(message => message.role === "user" && contentText(message.content) === promptMarker(1)))
      assert.ok(transcript.some(message => message.role === "assistant" && message.stopReason === "toolUse" && message.content.some(block => block.type === "toolCall" && block.id === callId && block.name === toolName && block.arguments.query === "fixture-1")))
      assert.ok(transcript.some(message => message.role === "toolResult" && !message.isError && contentText(message.content) === toolMarker(1)))
      const answer = transcript.find(message => message.role === "assistant" && message.stopReason === "stop")
      assert.ok(answer?.role === "assistant")
      assert.equal(contentText(answer.content), answerChunks(1).join(""))
      assert.equal(answer.usage.totalTokens, 15)
      assert.equal(answer.usage.cacheRead, 2)
      assert.deepEqual(answered, aliases.slice(0, 2))
      assert.equal(failures.length, 0)
      assert.deepEqual((await harness.snapshot(AgentDoc, root.id, ctx))?.model, model)
      const provider = await harness.snapshot(ProviderDoc, root.id, ctx)
      assert.ok(provider && Object.keys(provider).join() === "sessionId")
      if (file && witness) {
        const failing = await root.submit({ type: "input", content: promptMarker(2) }, ctx)
        assert.equal((await failing.wait(ctx)).status, "unanswered")
        await root.waitForIdle(ctx)
        assert.equal(requests, 3)
        assert.equal(gateway.seen.length, 3)
        assert.ok(gateway.seen[2]?.validKey && gateway.seen[2].validModel)
        assert.equal(failures.length, 1)
        assert.equal(failures[0]?.code, "model_http_401")
        assert.ok(failures[0]?.detail?.includes(aliasFor(3)), "Gateway error detail was not delivered to the runner")
        const controls = [promptMarker(1), toolMarker(1), promptMarker(2), "Model request failed."]
        const scan = scanDatabase(file, witness, found, controls, markers)
        assert.ok(scan.controlsInRaw && scan.controlsInDump, "Positive controls were absent from SQLite")
        assert.ok(!scan.credentialFound && !scan.definitionFound, "Private model settings leaked to SQLite or WAL")
      }
    } finally {
      witness?.close()
      await harness.close(ctx)
    }
    if (file) assert.ok(!scanAfterCheckpoint(file, leak), "Private model settings leaked after SQLite closed")
  } finally {
    await gateway.close()
  }
}

for (const protocol of protocols) {
  test(`${protocol}: real adapter through a localhost gateway and MemoryStorage Harness`, { timeout: 8_000 }, () => verifyRoundTrip(protocol))
}

test("Pi SQLite never stores the gateway keys, endpoint, headers or actual model aliases", { timeout: 8_000 }, async () => {
  const base = join(tmpdir(), "opencode", "pi-spike", "pi-model")
  await mkdir(base, { recursive: true })
  const directory = await mkdtemp(join(base, "test-"))
  try {
    await verifyRoundTrip("openai-completions", join(directory, "pi.sqlite"))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
