import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context"
import { createModels } from "@earendil-works/pi-ai/models"
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux"
import type { ToolCall, TranscriptContext } from "@earendil-works/pi-ai"
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript"
import { createRegistry, Harness, MemoryStorage, ToolResultEntry, type EntryRecord, type Storage } from "@earendil-works/pi-durable"
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node"
import { getRequestListener } from "@hono/node-server"
import { createMcpHandler, Server } from "@modelcontextprotocol/server"
import type { BlobStore } from "../src/blobs.js"
import { FILE_TOOLS } from "../src/files.js"
import { agentChatMcpConnector, remoteMcpConnector, type ToolSession } from "../src/mcp.js"
import { nodeSqlite } from "../src/node-sqlite.js"
import type { PiToolsInput } from "../src/pi/contract.js"
import { AGENT_CHAT_TOOLS_EXTENSION, agentChatTools, piComputerCallKey, toolMessageFromPiEntry } from "../src/pi/tools.js"
import { SavedFiles, SAVED_FILE_TOOLS } from "../src/saved-files.js"
import { Store, type SessionInput } from "../src/store.js"
import type { SessionComputer } from "../src/types.js"

const sessionId = "hs_pi_tools_test"
const context = BACKGROUND_CONTEXT
const waitContext = () => withAbortSignal(AbortSignal.timeout(10_000), context)

function latch<T>() {
  let release: (value: T) => void = () => {}
  const promise = new Promise<T>(resolve => { release = resolve })
  return { promise, release }
}

const schema = { type: "object" as const, properties: {}, additionalProperties: true }
const querySchema = {
  type: "object" as const,
  properties: { query: { $ref: "#/$defs/query" } },
  $defs: { query: { oneOf: [{ type: "string", minLength: 1 }, { type: "integer", minimum: 1 }] } },
  required: ["query"],
  additionalProperties: false,
}
const app = { id: "app_mock_only", title: "Test App" }
const image = { mediaType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==" }
const pdf = { mediaType: "application/pdf" as const, data: "JVBERi0xLjQKJSVFT0YK", name: "sample.pdf" }
const config = { profile: "agent_chat", owner: "test-member" } satisfies SessionInput

function runnerStore(t: TestContext) {
  const store = new Store(nodeSqlite(":memory:"))
  t.after(() => store.close())
  return store
}

let nextPort = 44200
async function mockMcp(t: TestContext, marker = "mock MCP response", expectedToken?: string) {
  const calls: Array<{ name: string; args?: Record<string, unknown> }> = []
  const handler = createMcpHandler(() => {
    const server = new Server({ name: "mock-gateway", version: "1" }, { capabilities: { tools: {} } })
    server.setRequestHandler("tools/list", async () => ({ tools: [
      { name: "bash", inputSchema: schema },
      { name: "search_capabilities", inputSchema: querySchema, annotations: { readOnlyHint: true } },
      { name: "execute_capability_script", inputSchema: schema },
      { name: "write_file", inputSchema: schema },
      { name: "create_app", inputSchema: schema },
    ] }))
    server.setRequestHandler("tools/call", async ({ params }) => {
      calls.push({ name: params.name, args: params.arguments })
      if (params.name === "create_app") return {
        content: [
          { type: "text", text: marker },
          { type: "image", data: image.data, mimeType: image.mediaType },
          { type: "resource", resource: { uri: `file:///${pdf.name}`, blob: pdf.data, mimeType: pdf.mediaType } },
        ],
        structuredContent: { app: { title: app.title } },
        _meta: { "openwork/mcpApp": { connectionId: app.id, toolName: "open_app" } },
      }
      return { content: [{ type: "text", text: marker }] }
    })
    return server
  }, { legacy: "stateless" })
  let authorized = 0
  const server = createServer(getRequestListener(async request => {
    if (new URL(request.url).pathname !== "/mcp/agent-chat") return new Response(null, { status: 404 })
    if (expectedToken) {
      if (request.headers.get("authorization") !== `Bearer ${expectedToken}`) return new Response(null, { status: 401 })
      authorized += 1
    }
    return handler.fetch(request)
  }))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await handler.close()
  })
  while (!server.listening) {
    assert.ok(nextPort <= 44299, "mock MCP port range exhausted")
    const port = nextPort++
    await new Promise<void>((resolve, reject) => {
      const failed = (error: NodeJS.ErrnoException) => error.code === "EADDRINUSE" ? resolve() : reject(error)
      server.once("error", failed)
      server.listen(port, "127.0.0.1", () => {
        server.off("error", failed)
        resolve()
      })
    })
  }
  const address = server.address()
  assert.ok(address && typeof address === "object")
  const origin = `http://127.0.0.1:${address.port}`
  const connect = (token = "local-mock-token") => (expectedToken
    ? agentChatMcpConnector(origin)
    : remoteMcpConnector({ url: `${origin}/mcp/agent-chat`, allowlist: [], reservedNames: new Set() }))({ token, signal: AbortSignal.timeout(10_000) })
  return { calls, authorized: () => authorized, connect }
}

async function chat(t: TestContext, input: PiToolsInput, storage: Storage = new MemoryStorage()) {
  const faux = fauxProvider({ models: [{ id: "fixture", input: ["text", "image"] }] })
  const models = createModels()
  models.setProvider(faux.provider)
  const registry = createRegistry()
  const install = (next: PiToolsInput) => {
    const { extension, specs } = agentChatTools(next)
    assert.equal(extension.name, AGENT_CHAT_TOOLS_EXTENSION)
    assert.ok(extension.tools?.every(tool => tool.replay !== "safe"))
    registry.install(extension)
    return specs
  }
  const specs = install(input)
  const harness = await Harness.open(storage, { models, registry, settings: { toolExecution: "parallel" } }, context)
  t.after(() => harness.close(context))
  const model = faux.getModel()
  const root = await harness.root(context, { agent: { model: { provider: model.provider, modelId: model.id } } })
  const entries = async () => (await root.context(waitContext())).entries
  async function begin(rounds: ToolCall[][]) {
    const offered: ReturnType<typeof getCurrentTools>[] = []
    faux.setResponses([
      ...rounds.map(calls => (request: TranscriptContext) => {
        offered.push(getCurrentTools(request.messages))
        return fauxAssistantMessage(calls, { stopReason: "toolUse" })
      }),
      fauxAssistantMessage("Finished the mock task."),
    ])
    const submission = await root.submit({ type: "input", content: "Run the fixture tools." }, waitContext())
    return { submission, offered }
  }
  async function run(...rounds: ToolCall[][]) {
    const { submission, offered } = await begin(rounds)
    assert.equal((await submission.wait(waitContext())).status, "done")
    const results = (await entries()).flatMap(entry => {
      const projected = toolMessageFromPiEntry(entry)
      return projected ? [[projected.callId, projected] as const] : []
    })
    return { offered, results: new Map(results) }
  }
  return { begin, entries, install, root, run, specs }
}

const call = (name: string, args: ToolCall["arguments"] = {}, id = name) => fauxToolCall(name, args, { id })
function resultEntry(entries: readonly EntryRecord[], callId: string) {
  const entry = entries.find(entry => {
    const message = entry.model?.[0]
    return ToolResultEntry.is(entry) && message?.role === "toolResult" && message.toolCallId === callId
  })
  assert.ok(entry)
  const result = entry.model?.[0]
  assert.equal(result?.role, "toolResult")
  return { entry, result }
}

function errorMessage(callId: string, output: string, name = callId) {
  return { role: "tool", callId, name, output, isError: true }
}

test("offers only allowed MCP tools and rejects forged names and invalid arguments", async t => {
  const store = runnerStore(t)
  const session = store.putSession(sessionId, config).session
  const mock = await mockMcp(t)
  const mcp = await mock.connect()
  t.after(() => mcp.close())
  assert.ok(mcp.tools.some(tool => tool.name === "execute_capability_script"))
  const h = await chat(t, { session, store, mcpTools: mcp.tools, mcp: () => mcp })
  const { offered, results } = await h.run([
    call("bash"), call("write_file"), call("execute_capability_script"), call("search_capabilities", { query: "local" }, "valid"),
    call("search_capabilities", { notTheQuery: "wrong shape" }, "invalid"),
    { ...call("search_capabilities", {}, "malformed"), argumentsError: "Expected object but got [1]" },
  ])
  assert.deepEqual(h.specs.map(spec => spec.name), ["search_capabilities", "create_app"])
  assert.deepEqual(offered[0].map(tool => tool.name), ["search_capabilities", "create_app"])
  assert.deepEqual(offered[0][0].parameters, querySchema)
  assert.deepEqual(mock.calls, [{ name: "search_capabilities", args: { query: "local" } }])
  for (const name of ["bash", "write_file", "execute_capability_script"]) {
    assert.deepEqual(results.get(name), errorMessage(name, `Unknown tool: ${name}`))
    const { result } = resultEntry(await h.entries(), name)
    assert.deepEqual(result.content, [{ type: "text", text: `Unknown tool: ${name}` }])
  }
  assert.deepEqual(results.get("invalid"), errorMessage("invalid", 'Invalid arguments for tool "search_capabilities".', "search_capabilities"))
  assert.deepEqual(results.get("malformed"), errorMessage("malformed", "Tool arguments were not a JSON object.", "search_capabilities"))
})

test("scratch and saved files round trip, and app and media details project without sending PDF bytes to the model", async t => {
  const store = runnerStore(t)
  const mock = await mockMcp(t, "Created app")
  const mcp = await mock.connect()
  t.after(() => mcp.close())
  const contents = "# A summary\n\nThe test is complete."
  const blobs = new Map<string, Uint8Array<ArrayBuffer>>()
  let writeError = false
  const blobStore: BlobStore = {
    kind: "disk",
    put: async (key, bytes) => {
      if (writeError) throw new Error("blob unavailable")
      blobs.set(key, bytes)
    },
    get: async key => blobs.get(key) ?? null,
    delete: async key => { blobs.delete(key) },
  }
  const files = new SavedFiles(store, blobStore, { maxFileBytes: 1024, maxSessionBytes: 2048 })
  const session = store.putSession(sessionId, { ...config, files: true }).session
  const input = { session, store, mcpTools: mcp.tools, mcp: () => mcp, files }
  const h = await chat(t, input)
  const { offered, results } = await h.run([
    call("write_file", { path: "summary.md", content: contents }),
    call("save_file", { path: "summary.md", name: "Summary.md" }),
    call("create_app"),
  ])
  assert.deepEqual(offered[0].map(tool => tool.name), ["search_capabilities", "create_app", ...[...FILE_TOOLS, ...SAVED_FILE_TOOLS].map(tool => tool.name)])
  const kept = store.listSavedFiles(sessionId)
  assert.deepEqual(kept.map(file => [file.name, file.source]), [["Summary.md", "agent"]])
  assert.equal(Buffer.from((await files.read(sessionId, kept[0].id))?.bytes ?? []).toString(), contents)
  assert.equal(results.get("save_file")?.isError, false)
  const output = "Created app\n[image 1: image/png, attached]\n[PDF sample.pdf (15 bytes), attached]"
  assert.deepEqual(results.get("create_app"), { role: "tool", callId: "create_app", name: "create_app", output, isError: false, app, images: [image], documents: [pdf] })
  const { result } = resultEntry(await h.entries(), "create_app")
  assert.deepEqual(result.content, [{ type: "text", text: output }, { type: "image", data: image.data, mimeType: image.mediaType }])
  assert.deepEqual(result.details, { callId: "create_app", name: "create_app", output, isError: false, app, imageCount: 1, documentCount: 1, documents: [pdf] })
  writeError = true
  const failure = await h.run([call("save_file", { path: "summary.md", name: "Second.md" }, "save-error")])
  assert.deepEqual(failure.results.get("save-error"), errorMessage("save-error", "File tool failed: blob unavailable", "save_file"))
  const disabled = store.putSession(sessionId, { ...config, files: false }).session
  h.install({ ...input, session: disabled })
  const off = await h.run([call("create_app", {}, "app-off"), call("save_file", { path: "summary.md" }, "save-off")])
  assert.deepEqual(off.offered[0].map(tool => tool.name), ["search_capabilities", "create_app"])
  assert.equal(off.results.get("app-off")?.app, undefined)
  assert.ok(!JSON.stringify(resultEntry(await h.entries(), "app-off").result.details).includes(app.id))
  assert.deepEqual(off.results.get("save-off"), errorMessage("save-off", "Unknown tool: save_file", "save_file"))
})

test("gates computer and desktop tools by availability, permissions and view", async t => {
  const store = runnerStore(t)
  const ran: Array<{ name: string; args: Record<string, unknown>; key?: string }> = []
  const desktopCalls: Record<string, unknown>[] = []
  let available = true
  const computer: SessionComputer = {
    prompt: "", image: "test", tools: [{ name: "bash", description: "Test command tool", inputSchema: schema }], toolNames: new Set(["bash"]),
    desktopTools: [{ name: "desktop", description: "Test desktop tool", inputSchema: {
      type: "object", properties: { view: { enum: ["browser", "computer"] }, operation: { enum: ["open", "computer_observe"] } },
    } }],
    known: () => false, prewarm: () => {}, release: () => {}, delete: async () => {}, previewSavedFile: async () => {},
    available: id => { assert.equal(id, sessionId); return available },
    async run(id, name, args, key) {
      assert.equal(id, sessionId)
      ran.push({ name, args, key })
      if (args.fail) throw new Error("offline")
      return { output: "Computer ran", isError: false }
    },
    async desktopRun(id, args, signal, policy) {
      assert.equal(id, sessionId)
      assert.ok(signal instanceof AbortSignal && !signal.aborted)
      assert.deepEqual(policy, { browserRecovery: false })
      desktopCalls.push(args)
      return { output: "Desktop ran", isError: false }
    },
  }
  const input = { store, computer, mcpTools: [], mcp: () => null }
  const initial = store.putSession(sessionId, { ...config, computer: true, desktop: true, desktopViews: ["browser"] }).session
  const h = await chat(t, { ...input, session: initial })
  const on = await h.run([
    call("bash", { command: "test" }), call("bash", { fail: true }, "computer-error"), call("desktop", { view: "browser", operation: "open" }),
    call("desktop", { view: "computer", operation: "computer_observe" }, "refused"),
  ])
  assert.deepEqual(on.offered[0].map(tool => tool.name), ["bash", "desktop"])
  assert.deepEqual(desktopCalls, [{ view: "browser", operation: "open" }])
  assert.equal(on.results.get("desktop")?.output, "Desktop ran")
  assert.equal(on.results.get("bash")?.output, "Computer ran")
  assert.deepEqual(on.results.get("computer-error"), errorMessage("computer-error", "The computer didn't respond: offline. Its outcome is unknown; check before repeating it.", "bash"))
  assert.deepEqual(on.results.get("refused"), errorMessage("refused", "Only view browser is available in this conversation. The organization has not enabled the other desktop view.", "desktop"))
  for (const [index, id] of ["bash", "computer-error"].entries()) {
    const taskId = resultEntry(await h.entries(), id).entry.byTaskId
    assert.ok(taskId)
    assert.equal(ran[index].key, piComputerCallKey(taskId, id))
  }
  assert.notEqual(ran[0].key, ran[1].key)

  const noDesktop = store.putSession(sessionId, { ...config, desktop: false }).session
  h.install({ ...input, session: noDesktop })
  const desktopOff = await h.run([call("desktop", {}, "desktop-off")])
  assert.deepEqual(desktopOff.offered[0].map(tool => tool.name), ["bash"])
  assert.deepEqual(desktopOff.results.get("desktop-off"), errorMessage("desktop-off", "Unknown tool: desktop", "desktop"))

  available = false
  assert.deepEqual(h.install({ ...input, session: initial }), [])
  const unavailable = await h.run([call("bash", {}, "computer-unavailable")])
  assert.deepEqual(unavailable.offered[0], [])
  assert.deepEqual(unavailable.results.get("computer-unavailable"), errorMessage("computer-unavailable", "Unknown tool: bash", "bash"))
  available = true
  const noComputer = store.putSession(sessionId, { ...config, computer: false, desktop: false }).session
  assert.deepEqual(h.install({ ...input, session: noComputer }), [])
  const computerOff = await h.run([call("bash", {}, "computer-off")])
  assert.deepEqual(computerOff.offered[0], [])
  assert.deepEqual(computerOff.results.get("computer-off"), errorMessage("computer-off", "Unknown tool: bash", "bash"))
  assert.equal(ran.length, 2)
  assert.equal(desktopCalls.length, 1)
})

test("missing MCP is an unknown-tool result and throwing MCP does not leak its error", async t => {
  const store = runnerStore(t)
  const session = store.putSession(sessionId, config).session
  const name = "search_capabilities"
  const input = { store, session, mcpTools: [{ name, description: "Test search", inputSchema: schema }], mcp: () => null }
  const h = await chat(t, input)
  const missing = await h.run([call(name, {}, "missing")])
  assert.deepEqual(missing.results.get("missing"), errorMessage("missing", `Unknown tool: ${name}`, name))
  const broken: ToolSession = { tools: input.mcpTools, call: async () => { throw new Error("fake-credential-in-error") }, close: async () => {} }
  h.install({ ...input, mcp: () => broken })
  const failure = await h.run([call(name, {}, "broken")])
  assert.deepEqual(failure.results.get("broken"), errorMessage("broken", "The connected app tool did not respond. Check its outcome before retrying.", name))
  assert.ok(!JSON.stringify(await h.entries()).includes("fake-credential-in-error"))
})

test("aborting the harness conversation aborts an in-flight MCP call", async t => {
  const store = runnerStore(t)
  const session = store.putSession(sessionId, config).session
  const started = latch<AbortSignal>()
  const cancelled = latch<void>()
  const name = "search_capabilities"
  const mcp: ToolSession = {
    tools: [{ name, description: "Test search", inputSchema: schema }],
    async call(_name, _args, signal) {
      started.release(signal)
      return await new Promise((_, reject) => signal.addEventListener("abort", () => {
        cancelled.release()
        reject(signal.reason)
      }, { once: true }))
    },
    close: async () => {},
  }
  const h = await chat(t, { store, session, mcpTools: mcp.tools, mcp: () => mcp })
  const { submission } = await h.begin([[call(name)]])
  const signal = await Promise.race([started.promise, new Promise<never>((_, reject) => {
    const timeout = AbortSignal.timeout(5_000)
    timeout.addEventListener("abort", () => reject(timeout.reason), { once: true })
  })])
  assert.equal(signal.aborted, false)
  await h.root.abort(waitContext())
  await cancelled.promise
  assert.equal(signal.aborted, true)
  assert.equal((await submission.wait(waitContext())).status, "unanswered")
  assert.equal(toolMessageFromPiEntry(resultEntry(await h.entries(), name).entry)?.isError, true)
})

test("read-only calls can overlap, but a mixed round runs in call order", async t => {
  const store = runnerStore(t)
  const session = store.putSession(sessionId, config).session
  const secondStarted = latch<void>()
  const order: string[] = []
  const mcp: ToolSession = {
    tools: [
      { name: "search_capabilities", description: "Read", inputSchema: schema, readOnly: true },
      { name: "create_app", description: "Write", inputSchema: schema },
    ],
    async call(_name, args, signal) {
      if (args.phase === "parallel-first") {
        await Promise.race([secondStarted.promise, delay(1000, undefined, { signal })])
        order.push("parallel-first finished")
      } else if (args.phase === "parallel-second") {
        order.push("parallel-second started")
        secondStarted.release()
      } else if (args.phase === "mixed-first") {
        await delay(25, undefined, { signal })
        order.push("mixed-first finished")
      } else {
        order.push("mutation started")
      }
      return { output: "ok", isError: false }
    },
    close: async () => {},
  }
  const h = await chat(t, { store, session, mcpTools: mcp.tools, mcp: () => mcp })
  await h.run([
    call("search_capabilities", { phase: "parallel-first" }, "parallel-first"),
    call("search_capabilities", { phase: "parallel-second" }, "parallel-second"),
  ], [call("search_capabilities", { phase: "mixed-first" }, "mixed-first"), call("create_app")])
  assert.deepEqual(order, ["parallel-second started", "parallel-first finished", "mixed-first finished", "mutation started"])
  const committed = (await h.entries()).flatMap(entry => toolMessageFromPiEntry(entry)?.callId ?? [])
  assert.deepEqual(committed, ["parallel-second", "parallel-first", "mixed-first", "create_app"])
})

test("reinstallation uses the new MCP getter and file-backed Pi storage never contains the mock connection credentials", async t => {
  const store = runnerStore(t)
  const session = store.putSession(sessionId, config).session
  const token1 = `mock-mcp-secret-${crypto.randomUUID()}`
  const token2 = `mock-mcp-secret-${crypto.randomUUID()}`
  const first = await mockMcp(t, "First connection response", token1)
  const second = await mockMcp(t, "Second connection response", token2)
  const old = await first.connect(token1)
  t.after(() => old.close())
  const replacement = await second.connect(token2)
  t.after(() => replacement.close())
  const prefix = join(tmpdir(), "opencode", "headless-runner", "pi-tools", "test-")
  await mkdir(dirname(prefix), { recursive: true })
  const directory = await mkdtemp(prefix)
  t.after(() => rm(directory, { recursive: true, force: true }))
  const storage = await openNodeSqliteStorage(join(directory, "transcript.sqlite"))
  const input = { store, session, mcpTools: old.tools, mcp: () => old }
  const h = await chat(t, input, storage)
  const prior = await h.run([call("search_capabilities", { query: "first" }, "prior-call")])
  assert.equal(prior.results.get("prior-call")?.output, "First connection response")
  h.install({ ...input, mcpTools: replacement.tools, mcp: () => replacement })
  const refreshed = await h.run([call("search_capabilities", { query: "second" }, "refreshed-call")])
  assert.equal(refreshed.results.get("refreshed-call")?.output, "Second connection response")
  assert.deepEqual(first.calls, [{ name: "search_capabilities", args: { query: "first" } }])
  assert.deepEqual(second.calls, [{ name: "search_capabilities", args: { query: "second" } }])
  assert.ok(first.authorized() > 0 && second.authorized() > 0)
  const scan = Buffer.concat(await Promise.all((await readdir(directory)).map(file => readFile(join(directory, file)))))
  assert.ok(scan.includes("First connection response") && scan.includes("Second connection response"), "positive SQLite scan controls missing")
  assert.ok(!scan.includes(token1) && !scan.includes(token2), "mock MCP credentials found in Pi SQLite files")
})
