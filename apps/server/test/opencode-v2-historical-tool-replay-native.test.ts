import { afterAll, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { z } from "zod"
import constants from "../../../constants.json" with { type: "json" }
import { createManagedOpencodeV2Server, type ManagedOpencodeV2Server } from "../src/managed-opencode-v2.js"
import artifacts from "../src/opencode-v2-artifacts.json" with { type: "json" }
import { installOpencodeV2Binary } from "../src/opencode-v2-binary.js"
import { createV2ProviderSessionBridge } from "../src/opencode-v2-provider-session.js"

const chatRequest = z.object({
  model: z.string(),
  messages: z.array(z.object({
    role: z.string(),
    content: z.unknown().optional(),
    tool_call_id: z.string().optional(),
    tool_calls: z.array(z.object({
      id: z.string(), type: z.literal("function"), function: z.object({ name: z.string(), arguments: z.string() }),
    })).optional(),
  })),
  tools: z.array(z.object({ type: z.literal("function"),
    function: z.object({ name: z.string(), parameters: z.unknown().optional() }),
  })).optional(),
})
type ChatRequest = z.infer<typeof chatRequest>

function validateWireNames(body: ChatRequest): Response | undefined {
  const names = [
    ...body.messages.flatMap(message => (message.tool_calls ?? []).map(call => call.function.name)),
    ...(body.tools ?? []).map(tool => tool.function.name),
  ]
  const invalid = names.find(name => !/^[a-zA-Z0-9_-]{1,64}$/.test(name))
  if (invalid !== undefined) {
    return Response.json({ error: { type: "ValidationException", message: `Invalid tool name: ${invalid}` } }, { status: 400 })
  }
}

test("the Bedrock-compatible fixture rejects raw dotted tool names without rewriting them", async () => {
  const original = "opencode.session.search"
  const normalized = "opencode_session_search"
  const payload = (call: string, declaration: string) => chatRequest.parse({
    model: "fixture",
    messages: [{ role: "assistant", tool_calls: [{ id: "call_search", type: "function", function: { name: call, arguments: "{}" } }] },
      { role: "tool", tool_call_id: "call_search", content: "SEARCH_RESULT_HISTORICAL" }],
    tools: [{ type: "function", function: { name: declaration } }],
  })
  const respond = (body: ChatRequest) => validateWireNames(body) ?? new Response(null, { status: 200 })
  for (const body of [payload(original, normalized), payload(normalized, original)]) {
    const before = structuredClone(body)
    const response = respond(body)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: { type: "ValidationException", message: `Invalid tool name: ${original}` } })
    expect(body).toEqual(before)
  }
  expect(respond(payload(normalized, normalized)).status).toBe(200)
})

const history = [
  {
    id: "call_search", name: "opencode.session.search", wireName: "opencode_session_search",
    state: { status: "completed", input: { query: "historical-search opencode.session.search" },
      content: [{ type: "text", text: "SEARCH_RESULT_HISTORICAL" }] },
    result: "SEARCH_RESULT_HISTORICAL",
  },
  {
    id: "call_legacy", name: "legacy.unknown.tool", wireName: "legacy_unknown_tool",
    state: { status: "error", input: { value: 17 },
      error: { type: "ToolError", message: "LEGACY_TOOL_UNAVAILABLE legacy.unknown.tool" } },
    result: "LEGACY_TOOL_UNAVAILABLE legacy.unknown.tool",
  },
  {
    id: "call_control", name: "valid_control", wireName: "valid_control",
    state: { status: "completed", input: { value: 42 },
      content: [{ type: "text", text: "CONTROL_RESULT_HISTORICAL" }] },
    result: "CONTROL_RESULT_HISTORICAL",
  },
]
const readCallId = "call_read_fixture"
const sentinel = "SENTINEL_READ_VALUE_42"
const continuation = "CONTINUATION_OK"
const continuationPrompt = `Reply with ${continuation}.`
const readPrompt = "Use read to read fixture.txt and repeat its contents."
const providerID = "ipr_fixture"
const model = { providerID, id: "gwm_fixture" }
const providerPath = `/api/v1/providers/${providerID}`
const gatewayKey = "ow_gw_synthetic_fixture_key"
const toolPart = z.looseObject({ type: z.literal("tool"), id: z.string(), name: z.string(), state: z.looseObject({ status: z.string() }) })
const messagePage = z.object({ data: z.array(z.object({
  type: z.string(), text: z.string().optional(), finish: z.string().optional(),
  content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })).optional(),
})) })

function chatStream(body: ChatRequest, delta: object, finish: string): Response {
  const frame = (value: object, finishReason: string | null) => "data: " + JSON.stringify({
    id: "fixture", object: "chat.completion.chunk", created: 1, model: body.model,
    choices: [{ index: 0, delta: value, finish_reason: finishReason }],
  }) + "\n\n"
  return new Response(frame({ role: "assistant", ...delta }, null) + frame({}, finish) + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } })
}

function assertWireHistory(body: ChatRequest) {
  const calls = body.messages.filter(message => message.role === "assistant").flatMap(message => message.tool_calls ?? [])
  const declarations = body.tools?.map(tool => tool.function.name) ?? []
  for (const { id, name, wireName, state, result } of history) {
    expect(calls.filter(call => call.id === id).map(call => ({
      name: call.function.name, input: JSON.parse(call.function.arguments),
    }))).toEqual([{ name: wireName, input: state.input }])
    const results = body.messages.filter(message => message.role === "tool" && message.tool_call_id === id)
    expect(results).toHaveLength(1)
    expect(results[0]?.content).toEqual(expect.stringContaining(result))
    expect(declarations).not.toContain(name)
    expect(declarations).not.toContain(wireName)
  }
}

let assets: string | undefined

async function nativeBinary() {
  const root = assets ??= await mkdtemp(join(tmpdir(), "openwork-replay-assets-"))
  const binary = process.env.OPENWORK_TEST_OPENCODE2 ?? await installOpencodeV2Binary(join(root, "sidecars"), constants.opencodeV2Version)
  if (!process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR) {
    const plugins = join(root, "plugins")
    const bundle = await Bun.build({ entrypoints: ["openwork-mcp-results-v2", "openwork-mcp-readiness-v2", "openwork-gateway-quota-v2",
      "openwork-provider-filters-v2", "openwork-provider-keys-v2", "openwork-visible-reasoning-v2", "openwork-auto-route-v2", "openwork-private-values-v2"]
      .map(name => fileURLToPath(new URL(`../src/opencode-plugins/${name}.ts`, import.meta.url))), outdir: plugins, target: "node" })
    expect(bundle.success, String(bundle.logs)).toBe(true)
    process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR = plugins
  }
  return binary
}

afterAll(async () => {
  if (!assets) return
  if (process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR === join(assets, "plugins")) delete process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR
  await rm(assets, { recursive: true, force: true })
})

type NativeGateway = {
  directory: string
  requests: ChatRequest[]
  rejected: unknown[]
  restart: () => Promise<ManagedOpencodeV2Server>
}

async function withNativeGateway(
  respond: (body: ChatRequest, turn: number, directory: string) => Response,
  check: (fixture: NativeGateway) => Promise<void>,
) {
  expect(artifacts.version).toBe(constants.opencodeV2Version)
  const root = await realpath(await mkdtemp(join(tmpdir(), "openwork-historical-replay-")))
  const directory = join(root, "workspace")
  const home = join(root, "home")
  const temp = join(root, "tmp")
  const runtime = join(root, "runtime")
  const requests: ChatRequest[] = []
  const rejected: unknown[] = []
  let engine: ManagedOpencodeV2Server | undefined
  let bridge: Awaited<ReturnType<typeof createV2ProviderSessionBridge>> | undefined
  let gateway: ReturnType<typeof Bun.serve> | undefined
  try {
    gateway = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
      const url = new URL(request.url)
      if (request.method !== "POST" || url.pathname !== `${providerPath}/chat/completions`) return new Response(null, { status: 404 })
      if (request.headers.get("authorization") !== `Bearer ${gatewayKey}`) return new Response(null, { status: 401 })
      const body = chatRequest.parse(await request.json())
      const rejection = validateWireNames(body)
      if (rejection) {
        rejected.push(await rejection.clone().json())
        return rejection
      }
      requests.push(body)
      return respond(body, requests.length, directory)
    } })
    const binary = await nativeBinary()
    await mkdir(directory)
    await mkdir(home)
    await mkdir(temp, { mode: 0o700 })
    await mkdir(runtime, { mode: 0o700 })
    const den = { baseUrl: "https://den.example.invalid", token: "synthetic-den-token", orgId: "org_fixture" }
    const gatewayBase = `http://127.0.0.1:${gateway.port}${providerPath}`
    bridge = await createV2ProviderSessionBridge(() => den, { fetch: async (url, init) => {
      if (url === `${den.baseUrl}/v1/inference-providers/${providerID}/connect` &&
        new Headers(init?.headers).get("authorization") === `Bearer ${den.token}`) {
        return Response.json({ inferenceProvider: { id: providerID, apiKey: gatewayKey,
          providerConfig: { npm: "@ai-sdk/openai-compatible", options: { baseURL: gatewayBase } } } })
      }
      if (url === `${gatewayBase}/chat/completions`) return fetch(url, init)
      return new Response(null, { status: 404 })
    } })
    const credentials = await fetch(bridge.url, { headers: { authorization: `Bearer ${bridge.token}` } })
    expect(credentials.status).toBe(200)
    const { inferenceOrigin, inferenceKey } = z.object({ inferenceOrigin: z.string(), inferenceKey: z.string() }).parse(await credentials.json())
    const restart = async () => {
      await engine?.close()
      engine = await createManagedOpencodeV2Server({ bin: binary, rootDir: join(root, "engine"),
        historyDatabase: join(root, "history.sqlite"),
        env: { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"),
          XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"), XDG_RUNTIME_DIR: runtime,
          TMPDIR: temp, TMP: temp, TEMP: temp, OPENCODE_DISABLE_MODELS_FETCH: "true" } })
      expect((await engine.health()).version).toBe(constants.opencodeV2Version)
      await engine.injectProvider({ id: providerID, name: "Fixture Gateway", package: "@ai-sdk/openai-compatible",
        apiKey: inferenceKey, baseUrl: `${inferenceOrigin}${providerPath}`,
        models: [{ id: model.id, name: "Fixture", config: { limit: { context: 128000, output: 4096 }, tool_call: true } }] })
      return engine
    }
    await check({ directory, requests, rejected, restart })
  } finally {
    try {
      await engine?.close()
    } finally {
      try {
        await bridge?.close()
      } finally {
        gateway?.stop(true)
        await rm(root, { recursive: true, force: true })
      }
    }
  }
}

test("native persisted tool history replays through the provider bridge without renaming stored records", async () => {
  await withNativeGateway((body, turn, directory) => {
    if (turn === 1) return chatStream(body, { content: continuation }, "stop")
    if (turn === 2) {
      const read = body.tools?.find(tool => tool.function.name === "read")
      const schema = z.object({ properties: z.object({ path: z.object({ type: z.literal("string") }) }) })
      if (!read || !schema.safeParse(read.function.parameters).success) {
        return new Response("Missing native read schema", { status: 400 })
      }
      return chatStream(body, { tool_calls: [{ index: 0, id: readCallId, type: "function",
        function: { name: read.function.name, arguments: JSON.stringify({ path: join(directory, "fixture.txt") }) } }] }, "tool_calls")
    }
    const result = body.messages.find(message => message.role === "tool" && message.tool_call_id === readCallId)
    if (turn === 3 && typeof result?.content === "string" && result.content.includes(sentinel)) {
      return chatStream(body, { content: sentinel }, "stop")
    }
    return new Response("Missing native read result or unexpected request", { status: 400 })
  }, async ({ directory, restart, requests, rejected }) => {
    const filePath = join(directory, "fixture.txt")
    const seed = await restart()
    const created = await seed.fetchJson("/api/session", { directory, method: "POST", body: { title: "Historical replay fixture",
      location: { directory }, model, permissions: [{ action: "*", resource: "*", effect: "allow" }] } })
    expect(created.status, JSON.stringify(created.json)).toBe(200)
    const { data: info } = z.object({ data: z.looseObject({ id: z.string() }) }).parse(created.json)
    const id = "ses_historical_fixture"
    const endpoint = `/api/session/${id}`
    const seededAt = Date.now() - 60_000
    const imported = await seed.fetchJson("/api/experimental/session/import", { directory, method: "POST", body: {
      info: { ...info, id }, location: { directory }, messages: [
        { id: "msg_fixture_user", type: "user", time: { created: seededAt }, text: "Run the historical checks." },
        { id: "msg_fixture_assistant", type: "assistant", time: { created: seededAt + 1, completed: seededAt + 5 },
          agent: "build", model, finish: "tool-calls", content: history.map(({ id, name, state }, index) => ({
            type: "tool", id, name, time: { created: seededAt + 2 + index, ran: seededAt + 2 + index, completed: seededAt + 3 + index }, state,
          })) },
        { id: "msg_fixture_final", type: "assistant", time: { created: seededAt + 6, completed: seededAt + 7 },
          agent: "build", model, finish: "stop", content: [{ type: "text", text: "Historical checks finished." }] },
        { id: "msg_fixture_idle", type: "idle", time: { created: seededAt + 8 }, outcome: "succeeded" },
      ],
    } })
    expect(imported.status, JSON.stringify(imported.json)).toBe(200)

    const readMessages = async (server: ManagedOpencodeV2Server) => {
      const response = await server.fetchJson(`${endpoint}/message`, { directory })
      expect(response.status, JSON.stringify(response.json)).toBe(200)
      return messagePage.parse(response.json).data
    }
    type Messages = Awaited<ReturnType<typeof readMessages>>
    const toolParts = (messages: Messages) => messages.flatMap(message => message.content ?? [])
      .filter(part => part.type === "tool").map(part => toolPart.parse(part))
    const storedHistory = (messages: Messages) => history.map(({ id }) => toolParts(messages).find(part => part.id === id))
    const before = storedHistory(await readMessages(seed))
    expect(before).toMatchObject(history.map(({ id, name, state }) => ({ id, name, state })))

    const live = await restart()
    const prompt = async (text: string, answer: string) => {
      const response = await live.fetchJson(`${endpoint}/prompt`, { directory, method: "POST", body: { text } })
      expect(response.status, JSON.stringify(response.json)).toBe(200)
      const stopsWithAnswer = (message: Messages[number]) => message.type === "assistant" && message.finish === "stop" &&
        message.content?.some(part => part.type === "text" && part.text === answer)
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        const messages = await readMessages(live)
        if (messages.some(stopsWithAnswer)) return
        if (rejected.length) break
        await delay(50)
      }
      expect(rejected).toEqual([])
      const messages = await readMessages(live)
      expect(messages.some(stopsWithAnswer),
        `Missing persisted response ${answer} after ${requests.length} upstream requests: ${JSON.stringify(messages.slice(0, 4))}`).toBe(true)
    }
    await prompt(continuationPrompt, continuation)
    expect(requests).toHaveLength(1)
    assertWireHistory(requests[0]!)

    await writeFile(filePath, sentinel + "\n")
    await prompt(readPrompt, sentinel)
    expect(requests).toHaveLength(3)
    expect(rejected).toEqual([])
    const declaredNames = (request: ChatRequest) => request.tools?.map(tool => tool.function.name).sort()
    for (const request of requests) {
      assertWireHistory(request)
      expect(declaredNames(request)).toEqual(declaredNames(requests[0]!))
    }
    expect(declaredNames(requests[0]!)).toContain("read")
    const followUp = requests[2]!
    const readCalls = followUp.messages.filter(message => message.role === "assistant")
      .flatMap(message => message.tool_calls ?? []).filter(call => call.id === readCallId)
    expect(readCalls.map(call => ({ name: call.function.name, input: JSON.parse(call.function.arguments) })))
      .toEqual([{ name: "read", input: { path: filePath } }])
    expect(followUp.messages.filter(message => message.role === "tool" && message.tool_call_id === readCallId))
      .toEqual([expect.objectContaining({ content: expect.stringContaining(sentinel) })])

    const reopened = await readMessages(await restart())
    expect(storedHistory(reopened)).toEqual(before)
    for (const [text, answer] of [[continuationPrompt, continuation], [readPrompt, sentinel]]) {
      expect(reopened).toContainEqual(expect.objectContaining({ type: "user", text }))
      expect(reopened).toContainEqual(expect.objectContaining({ type: "assistant", finish: "stop",
        content: expect.arrayContaining([expect.objectContaining({ type: "text", text: answer })]) }))
    }
    expect(toolParts(reopened).find(part => part.id === readCallId)).toMatchObject({ name: "read", state: {
      status: "completed", input: { path: filePath }, content: expect.arrayContaining([
        expect.objectContaining({ type: "text", text: expect.stringContaining(sentinel) }),
      ]),
    } })
  })
}, 90_000)

type ReadCase = {
  input: { path: string, offset?: number, limit?: number }
  text: string | null
}

async function fileReads(directory: string): Promise<ReadCase[]> {
  const note = join(directory, "note.md")
  const empty = join(directory, "empty.txt")
  const plain = join(directory, "plain.txt")
  const large = join(directory, "large.txt")
  const rows = Array.from({ length: 2002 }, (_, index) => `row ${index + 1}`)
  await Promise.all([
    writeFile(note, '# Plan\n\n| Day | Count |\n| --- | --- |\n| 木 | ≥1 |\n'),
    writeFile(empty, ""),
    writeFile(plain, 'one\n"two"\t\\three\n🌲\nfour\nfive\n'),
    writeFile(large, rows.join("\n")),
  ])
  return [
    { input: { path: plain }, text: `Read file ${plain}, lines 1-5\n1: one\n2: "two"\t\\three\n3: 🌲\n4: four\n5: five` },
    { input: { path: plain, offset: 2, limit: 2 },
      text: `Read file ${plain}, lines 2-3\n2: "two"\t\\three\n3: 🌲\n[Output truncated. Continue reading with offset: 4]` },
    { input: { path: plain, offset: 4, limit: 2 }, text: `Read file ${plain}, lines 4-5\n4: four\n5: five` },
    { input: { path: empty }, text: `Read file ${empty}, 0 lines` },
    { input: { path: note }, text: `Read file ${note}, lines 1-5\n1: # Plan\n2: \n3: | Day | Count |\n4: | --- | --- |\n5: | 木 | ≥1 |` },
    { input: { path: large }, text: [
      `Read file ${large}, lines 1-2000`,
      ...rows.slice(0, 2000).map((line, index) => `${index + 1}: ${line}`),
      "[Output truncated. Continue reading with offset: 2001]",
    ].join("\n") },
    { input: { path: large, offset: 2000, limit: 2 },
      text: `Read file ${large}, lines 2000-2001\n2000: row 2000\n2001: row 2001\n[Output truncated. Continue reading with offset: 2002]` },
    { input: { path: join(directory, "missing.txt") }, text: null },
    { input: { path: directory }, text: `Read directory ${directory}, entries 1-4\nempty.txt\nlarge.txt\nnote.md\nplain.txt` },
  ]
}

test("native reads keep exact results and errors by call ID alone, in mixed batches and after restart", async () => {
  const batches: Array<Array<ReadCase & { id: string }>> = []
  await withNativeGateway((body, turn) => {
    const batch = batches[turn - 1]
    if (!batch) return chatStream(body, { content: "Reads complete" }, "stop")
    return chatStream(body, { tool_calls: batch.map(({ input, id }, index) => ({
      index, id, type: "function", function: { name: "read", arguments: JSON.stringify(input) },
    })) }, "tool_calls")
  }, async ({ directory, restart, requests, rejected }) => {
    const reads = await fileReads(directory)
    for (const group of [...reads.map(read => [read]), reads, [...reads].reverse()]) {
      batches.push(group.map((read, index) => ({ ...read, id: `call_read_${batches.length}_${index}` })))
    }
    const live = await restart()
    const created = await live.fetchJson("/api/session", { directory, method: "POST", body: {
      title: "Read fixture", location: { directory }, model, permissions: [{ action: "read", resource: "*", effect: "allow" }],
    } })
    expect(created.status).toBe(200)
    const { data: { id } } = z.object({ data: z.object({ id: z.string() }) }).parse(created.json)
    const endpoint = `/api/session/${id}`
    const prompt = await live.fetchJson(`${endpoint}/prompt`, { directory, method: "POST", body: { text: "Read the fixture files." } })
    expect(prompt.status).toBe(200)
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline && requests.length <= batches.length && !rejected.length) await delay(50)
    expect(rejected).toEqual([])
    expect(requests).toHaveLength(batches.length + 1)

    const messagePath = `${endpoint}/message`
    const finished = async () => {
      const response = await live.fetchJson(messagePath, { directory })
      expect(response.status).toBe(200)
      return messagePage.parse(response.json).data.some(message => message.type === "assistant" && message.finish === "stop" &&
        message.content?.some(part => part.type === "text" && part.text === "Reads complete"))
    }
    let complete = await finished()
    while (!complete && Date.now() < deadline) {
      await delay(50)
      complete = await finished()
    }
    expect(complete).toBe(true)
    const restarted = await restart()
    const reopened = await restarted.fetchJson(messagePath, { directory })
    expect(reopened.status).toBe(200)
    const saved = messagePage.parse(reopened.json).data.flatMap(message => message.content ?? [])
      .filter(part => part.type === "tool").map(part => toolPart.parse(part))
    expect(saved).toHaveLength(batches.flat().length)
    for (const [index, batch] of batches.entries()) {
      const messages = requests[index + 1]!.messages
      for (const { id, input, text } of batch) {
        const results = messages.filter(message => message.role === "tool" && message.tool_call_id === id)
        expect(results, id).toHaveLength(1)
        const parts = saved.filter(part => part.id === id)
        expect(parts, id).toHaveLength(1)
        expect(parts[0]).toMatchObject({ name: "read", state: { input } })
        if (text === null) {
          const error = { type: "tool.execution", message: `File not found: ${input.path}` }
          expect(JSON.parse(z.string().parse(results[0]!.content))).toEqual({ error, content: [] })
          expect(parts[0]!.state).toMatchObject({ status: "error", error })
        } else {
          expect(results[0]!.content, id).toBe(text)
          expect(parts[0]!.state).toMatchObject({ status: "completed", content: [{ type: "text", text }] })
        }
      }
    }
  })
}, 90_000)
