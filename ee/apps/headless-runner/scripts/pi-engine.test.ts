import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { MemoryStorage, type Storage } from "@earendil-works/pi-durable"
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node"
import { getRequestListener } from "@hono/node-server"
import { createMcpHandler, Server } from "@modelcontextprotocol/server"
import { SessionEvents, type SessionEvent } from "../src/events.js"
import { agentChatMcpConnector, type McpConnector } from "../src/mcp.js"
import { ModelError, type ModelClient, type ModelRequest, type ModelStep } from "../src/model.js"
import { nodeSqlite } from "../src/node-sqlite.js"
import { PI_ENGINE, type PiEngineOptions, type PiStorageHost } from "../src/pi/contract.js"
import { PiEngine } from "../src/pi/engine.js"
import { sentAt } from "../src/runner.js"
import { grantVault } from "../src/resume-grants.js"
import { asAttachment, SavedFiles } from "../src/saved-files.js"
import { SelfResume, type SelfResumeOptions } from "../src/self-resume.js"
import { SessionStorage } from "../src/storage/index.js"
import { Store } from "../src/store.js"

const sessionId = "hs_pi_engine_fixture"
const token = "fixture-mcp-token-secret-do-not-persist"
const key = "fixture-model-api-key-secret-do-not-persist"
const grant = "fixture-resume-grant-secret-do-not-persist"
const renewedToken = "fixture-renewed-mcp-token-secret-do-not-persist"
const usage = { inputTokens: 9, cachedInputTokens: 2, outputTokens: 4 }
const tool = { name: "search_capabilities", description: "Find tools", inputSchema: { type: "object", properties: {} } }
const call = { id: "call_fixture", name: tool.name, input: {} }
const input = (messageId: string, prompt = messageId) => ({ sessionId, messageId, prompt, credentials: { agentChatToken: token } })
const answer = (text: string, toolCalls: ModelStep["toolCalls"] = []): ModelStep => ({ text, toolCalls, usage })
const step = () => answer("looking up", [call])
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="

function fixtureFiles(store: Store) {
  const blobs = new Map<string, Uint8Array<ArrayBuffer>>()
  return new SavedFiles(store, {
    kind: "disk", put: async (key, bytes) => { blobs.set(key, bytes) },
    get: async key => blobs.get(key) ?? null, delete: async key => { blobs.delete(key) },
  }, { maxFileBytes: 1024 * 1024, maxSessionBytes: 5 * 1024 * 1024 })
}

function enableFiles(store: Store) {
  store.putSession(sessionId, { profile: "agent_chat", engine: PI_ENGINE, owner: "fixture", files: true })
}

function fixtureStore(file = ":memory:") {
  const store = new Store(nodeSqlite(file))
  if (!store.getSession(sessionId)) store.putSession(sessionId, { profile: "agent_chat", engine: PI_ENGINE, owner: "fixture", title: "Test", timeZone: "America/Los_Angeles" })
  return store
}

function resumeFor(store: Store, exchange: SelfResumeOptions["exchange"] = async () => {
  throw new Error("unexpected_exchange")
}) {
  return new SelfResume({ store, vault: grantVault("fixture-only-vault-key"), exchange })
}

function memoryHost() {
  const stats = { opened: 0, closed: 0, destroyed: 0 }
  class CountedStorage extends MemoryStorage {
    override async close(context: Parameters<Storage["close"]>[0]) {
      stats.closed += 1
      await super.close(context)
    }
  }
  const host: PiStorageHost = {
    open: async () => { stats.opened += 1; return new CountedStorage() },
    destroy: async () => { stats.destroyed += 1 },
  }
  return { host, stats }
}

function fileHost(dir: string): PiStorageHost {
  return {
    open: id => openNodeSqliteStorage(join(dir, `${id}.sqlite`)),
    destroy: async id => {
      for (const suffix of ["", "-shm", "-wal"]) rmSync(join(dir, `${id}.sqlite${suffix}`), { force: true })
    },
  }
}

function connector(run: (signal: AbortSignal) => Promise<string> = async () => "fixture tool result", seen?: string[]): McpConnector {
  return async ({ token }) => {
    seen?.push(token)
    return { tools: [tool], close: async () => {}, call: async (_name, _args, signal) => ({ output: await run(signal), isError: false }) }
  }
}

function engineOptions(store: Store, host: PiStorageHost, model: ModelClient, mcp: McpConnector = connector()): PiEngineOptions {
  return { store, host, model, agentChatMcp: mcp, defaultModel: "fixture-default", defaultModelApiKey: key, limits: { maxSteps: 10, contextCharBudget: 100_000 } }
}

function fixture(t: TestContext, complete: ModelClient["complete"], { withFiles, ...options }: Partial<PiEngineOptions> & { withFiles?: boolean } = {}) {
  const store = fixtureStore()
  const files = fixtureFiles(store)
  const { host, stats } = memoryHost()
  const events = new SessionEvents()
  const emitted: SessionEvent[] = []
  events.subscribe(sessionId, event => emitted.push(event))
  store.onChange = (session, messageId, status) => events.emit(session, { type: "changed", messageId, status })
  const engine = new PiEngine({ ...engineOptions(store, host, { complete }), events, ...(withFiles ? { files } : {}), ...options })
  t.after(async () => { await engine.shutdown(); store.close() })
  return { engine, store, files, stats, emitted }
}

async function until(check: () => boolean, message: string, timeout = 3_000) {
  const deadline = Date.now() + timeout
  while (!check() && Date.now() < deadline) await delay(5)
  assert.ok(check(), message)
}

function text(request: ModelRequest) {
  return request.messages.flatMap(message => message.role === "user" || message.role === "assistant" ? [message.text] : [])
}

function gate() {
  let resolve = () => {}
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

async function heldModel(signal: AbortSignal): Promise<never> {
  signal.throwIfAborted()
  await delay(30_000, undefined, { signal })
  throw new Error("unexpected_model_timeout")
}

function temp(t: TestContext) {
  const workspace = join(tmpdir(), "opencode")
  const dir = mkdtempSync(join(existsSync(workspace) ? workspace : tmpdir(), "pi-engine-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function scanSecrets(dir: string) {
  for (const file of readdirSync(dir)) {
    if (!file.includes(".sqlite")) continue
    const bytes = readFileSync(join(dir, file))
    for (const secret of [token, renewedToken, key, grant]) assert.equal(bytes.includes(secret), false, `credential bytes in ${file}`)
  }
}

async function crashedChild(dir: string, keepGrant: boolean, failProjection: boolean) {
  const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), "--fixture-child", dir, String(keepGrant), String(failProjection)], { stdio: ["ignore", "pipe", "inherit"] })
  let started = false
  child.stdout.on("data", (data: Buffer) => { if (data.includes("tool-started")) started = true })
  const exit = once(child, "exit")
  try {
    await until(() => started || child.exitCode !== null || child.signalCode !== null, "child entered durable tool", 8_000)
    assert.ok(started, "child exited before its durable tool started")
    assert.equal(child.kill("SIGKILL"), true)
    assert.deepEqual(await exit, [null, "SIGKILL"])
  } finally {
    if (!child.killed && child.exitCode === null) child.kill("SIGKILL")
    await exit
  }
}

const define = process.argv.includes("--fixture-child") ? null : test

if (!define) {
  const [, , , dir, keepGrant, failProjection] = process.argv
  const store = fixtureStore(join(dir, "runner.sqlite"))
  if (failProjection === "true") {
    const append = store.appendMessage.bind(store)
    store.appendMessage = (session, id, message) => {
      if (message.role === "assistant") throw new Error("fixture_projection_interruption")
      append(session, id, message)
    }
  }
  const resume = resumeFor(store)
  const engine = new PiEngine({ ...engineOptions(store, fileHost(dir), { complete: async () => step() }, connector(async signal => {
    appendFileSync(join(dir, "tool-count"), "tool\n", { flush: true })
    await resume.settled()
    console.log("tool-started")
    return heldModel(signal)
  })), resume })
  await engine.send({ ...input("crash"), credentials: { agentChatToken: token, ...(keepGrant === "true" ? { resumeGrant: grant } : {}) } })
  await delay(30_000)
  throw new Error("fixture_child_was_not_killed")
} else {
  define("projects a real MCP tool round, usage, final text, and live events", { timeout: 8_000 }, async t => {
    const calls: string[] = []
    const handler = createMcpHandler(() => {
      const server = new Server({ name: "fixture", version: "1" }, { capabilities: { tools: {} } })
      server.setRequestHandler("tools/list", async () => ({ tools: [tool] }))
      server.setRequestHandler("tools/call", async ({ params }) => {
        calls.push(params.name)
        return { content: [{ type: "text", text: "fixture tool result" }] }
      })
      return server
    }, { legacy: "stateless" })
    const http = createServer(getRequestListener(request => {
      assert.equal(request.headers.get("authorization") === `Bearer ${token}`, true)
      return handler.fetch(request)
    }))
    http.listen(44421, "127.0.0.1")
    await once(http, "listening")
    t.after(async () => { http.closeAllConnections(); await new Promise<void>(resolve => http.close(() => resolve())); await handler.close() })
    let count = 0
    const { engine, store, emitted } = fixture(t, async request => {
      assert.equal(request.apiKey === key, true)
      assert.ok(request.system.includes("standing OpenWork agent"))
      assert.ok(text(request).some(message => /^\[Sent .*\]\nFirst question$/.test(message)))
      assert.deepEqual(request.tools.map(candidate => candidate.name), [tool.name])
      if (count++ === 0) {
        request.onText?.("looking up")
        return step()
      }
      assert.ok(request.messages.some(message => message.role === "tool" && message.output === "fixture tool result"))
      request.onText?.("wrong")
      request.onReset?.()
      request.onText?.("answer")
      return answer("answer")
    }, { agentChatMcp: agentChatMcpConnector("http://127.0.0.1:44421") })
    const [first, duplicate] = await Promise.all([engine.send(input("first", "First question")), engine.send(input("first", "Ignored"))])
    assert.equal(first.ok && first.state, "accepted")
    assert.equal(duplicate.ok && duplicate.state, "already_present")
    await engine.idle()
    assert.equal(count, 2)
    assert.deepEqual(calls, [tool.name])
    assert.equal(store.getTurn(sessionId, "first")?.status, "completed")
    assert.deepEqual(store.getTurn(sessionId, "first")?.usage, { inputTokens: 18, cachedInputTokens: 4, outputTokens: 8 })
    const read = await new SessionStorage(store, null).readTurn(sessionId, "first", 50)
    assert.deepEqual(read.messages.map(({ message }) => message), [
      { role: "user", text: "First question" },
      { role: "assistant", text: "looking up", toolCalls: [call] },
      { role: "tool", callId: call.id, name: tool.name, output: "fixture tool result", isError: false },
      { role: "assistant", text: "answer", toolCalls: [] },
    ])
    assert.equal(read.finalAssistantText, "looking up\n\nanswer")
    assert.deepEqual(emitted.flatMap(event => event.type === "text" ? [[event.step, event.delta, event.reset ?? false]] : []), [[0, "looking up", false], [1, "wrong", false], [1, "", true], [1, "answer", false]])
    assert.deepEqual(emitted.filter(event => event.type === "tool"), [{ type: "tool", messageId: "first", step: 0, tool: tool.name }])
    assert.deepEqual(emitted.flatMap(event => event.type === "changed" && event.status ? [event.status] : []), ["queued", "running", "completed"])
    assert.equal(engine.nextWakeAt(), null)
  })

  define("follows up FIFO with distinct answers, context, and per-turn MCP credentials", { timeout: 8_000 }, async t => {
    const hold = gate()
    const seen: string[] = []
    const requests: ModelRequest[] = []
    const { engine, store } = fixture(t, async request => {
      const at = requests.push(request)
      if (at === 1) await hold.promise
      return answer(`answer ${at}`)
    }, { agentChatMcp: connector(undefined, seen) })
    try {
      await engine.send(input("first"))
      await until(() => requests.length === 1, "first model started")
      await Promise.all(["second", "third", "fourth"].map(id => engine.send({ ...input(id), credentials: { agentChatToken: id } })))
      assert.deepEqual(store.listTurns(sessionId).map(turn => turn.status), ["running", "queued", "queued", "queued"])
    } finally {
      hold.resolve()
    }
    await engine.idle()
    assert.deepEqual(store.listTurns(sessionId).map(turn => turn.status), ["completed", "completed", "completed", "completed"])
    assert.deepEqual(seen.map(value => value === token ? "first" : value), ["first", "second", "third", "fourth"])
    assert.equal(requests.length, 4)
    for (let index = 1; index < 4; index += 1) assert.ok(text(requests[index]).includes(`answer ${index}`))
  })

  define("refuses the twenty-first queued input and aborts all", { timeout: 8_000 }, async t => {
    let started = false
    const { engine, store } = fixture(t, async request => { started = true; return heldModel(request.signal) })
    await engine.send(input("active"))
    await until(() => started, "first model started")
    const results = await Promise.all(Array.from({ length: 21 }, (_, i) => engine.send(input(`queued-${i}`))))
    assert.equal(results.filter(result => result.ok).length, 20)
    assert.deepEqual(results[20], { ok: false, error: "too_many_queued" })
    assert.equal((await engine.send(input("queued-0"))).ok, true)
    assert.equal(await engine.abort(sessionId), true)
    await engine.idle()
    assert.equal(store.listTurns(sessionId).filter(turn => turn.status === "aborted").length, 21)
  })

  define("aborts a queued turn without touching the running turn", { timeout: 8_000 }, async t => {
    const hold = gate()
    const { engine, store } = fixture(t, async () => { await hold.promise; return answer("finished") })
    try {
      await engine.send(input("active"))
      await engine.send(input("queued"))
      assert.equal(await engine.abort(sessionId, "queued"), true)
      assert.equal(store.getTurn(sessionId, "active")?.status, "running")
      assert.equal(store.getTurn(sessionId, "queued")?.status, "aborted")
    } finally {
      hold.resolve()
    }
    await engine.idle()
    assert.equal(store.getTurn(sessionId, "active")?.status, "completed")
  })

  for (const interrupt of [false, true]) define(interrupt ? "interrupt keeps a partial and runs the newest input next" : "aborts just the running input and wakes queued followers", { timeout: 8_000 }, async t => {
    const requests: ModelRequest[] = []
    const { engine, store } = fixture(t, async request => {
      if (requests.push(request) === 1) {
        request.onText?.("saved partial")
        return heldModel(request.signal)
      }
      return answer(`reply ${requests.length}`)
    })
    await engine.send(input("active"))
    await until(() => requests.length === 1, "active model started")
    await delay(100)
    await engine.send(input("follower"))
    if (interrupt) await engine.send({ ...input("newest"), interrupt: true })
    else assert.equal(await engine.abort(sessionId, "active"), true)
    await engine.idle()
    const active = store.getTurn(sessionId, "active")
    assert.equal(active?.status, "aborted")
    assert.equal(active?.error, interrupt ? "superseded" : null)
    assert.deepEqual(store.turnMessages(sessionId, "active").at(-1)?.message, { role: "assistant", text: "saved partial", toolCalls: [] })
    assert.equal(store.getTurn(sessionId, "follower")?.status, interrupt ? "aborted" : "completed")
    if (interrupt) assert.equal(store.getTurn(sessionId, "newest")?.status, "completed")
    assert.equal(requests.length, 2)
  })

  define("projects model errors, max steps, missing credentials, and output limit", { timeout: 8_000 }, async t => {
    const { engine, store } = fixture(t, async request => {
      const message = text(request).at(-1)
      if (message?.endsWith("bad")) throw new ModelError("model_http_401", "rejected", false, undefined, `do not echo ${key}`)
      if (message?.endsWith("length")) return { ...answer("too long"), cutOff: true }
      return step()
    }, { limits: { maxSteps: 1, contextCharBudget: 100_000 } })
    for (const id of ["bad", "max", "length"]) await engine.send(input(id))
    await engine.idle()
    assert.deepEqual(store.listTurns(sessionId).map(turn => [turn.status, turn.error]), [
      ["failed", "model_http_401"], ["failed", "max_steps_exceeded"], ["failed", "output_limit"],
    ])
    assert.equal(store.getTurn(sessionId, "bad")?.errorDetail, "do not echo [redacted]")
    assert.equal(store.turnMessages(sessionId, "max").at(-1)?.message.role, "tool")
    const missing = fixture(t, async () => assert.fail("unexpected model call"), { defaultModelApiKey: undefined })
    await missing.engine.send(input("missing"))
    await missing.engine.idle()
    assert.equal(missing.store.getTurn(sessionId, "missing")?.error, "model_credentials_missing")
  })

  define("rejects alternate credentials and explicit execution", { timeout: 8_000 }, async t => {
    const { engine } = fixture(t, async () => assert.fail("unexpected model call"))
    assert.equal(engine.owns(sessionId), true)
    assert.deepEqual(await engine.send({ ...input("wrong"), sessionId: "unknown" }), { ok: false, error: "unknown_session" })
    for (const invalid of [
      { ...input("other"), credentials: { agentChatToken: token, mcpToken: "generic" } },
      { ...input("steps"), execution: "steps" as const },
    ]) assert.deepEqual(await engine.send(invalid), { ok: false, error: "invalid_agent_chat_turn" })
  })

  define("sends an image with an empty prompt and projects only the attachment metadata", { timeout: 8_000 }, async t => {
    const requests: ModelRequest[] = []
    const { engine, store, files } = fixture(t, async request => {
      requests.push(request)
      return answer("I see it")
    }, { withFiles: true })
    enableFiles(store)
    const file = await files.add(sessionId, { name: "image.png", bytes: Uint8Array.from(Buffer.from(png, "base64")), source: "user" })
    const result = await engine.send({ ...input("image-only", ""), attachments: [file.id] })
    assert.ok(result.ok)
    assert.equal(result.state, "accepted")
    await engine.idle()
    assert.equal(store.getTurn(sessionId, "image-only")?.status, "completed")
    assert.equal(requests.length, 1)
    assert.deepEqual(requests[0].messages.find(message => message.role === "user"), {
      role: "user", text: `[Sent ${sentAt(result.turn.createdAt, "America/Los_Angeles")}]\n\n\n[Attached: image.png, id ${file.id}]\n[image 1: image/png, attached]`,
      images: [{ mediaType: "image/png", data: png }],
    })
    assert.deepEqual(store.turnMessages(sessionId, "image-only")[0]?.message, { role: "user", text: "", attachments: [asAttachment(file)] })
  })

  define("sends text from a saved file and the text note for a PDF without its binary data", { timeout: 8_000 }, async t => {
    const requests: ModelRequest[] = []
    const { engine, store, files } = fixture(t, async request => {
      requests.push(request)
      return answer("Read it")
    }, { withFiles: true })
    enableFiles(store)
    const file = await files.add(sessionId, { name: "notes.txt", bytes: new TextEncoder().encode("saved file contents"), source: "user" })
    const pdf = await files.add(sessionId, { name: "report.pdf", bytes: new TextEncoder().encode("%PDF-1.4\n%%EOF"), source: "user" })
    const result = await engine.send({ ...input("files", "Read both"), attachments: [file.id, pdf.id] })
    assert.ok(result.ok)
    await engine.idle()
    assert.equal(store.getTurn(sessionId, "files")?.status, "completed")
    assert.equal(requests.length, 1)
    const user = requests[0].messages.find(message => message.role === "user")
    assert.equal(user?.text, [
      `[Sent ${sentAt(result.turn.createdAt, "America/Los_Angeles")}]\nRead both`,
      `[Attached: notes.txt, id ${file.id}]\n[notes.txt]\nsaved file contents`,
      `[Attached: report.pdf, id ${pdf.id}]\n[PDF report.pdf (14 bytes), attached]\n[The PDF itself is not included in the model input.]`,
    ].join("\n\n"))
    assert.equal(user?.images, undefined)
    assert.equal(user?.documents, undefined)
  })

  define("rejects unknown attachments, files off, and a missing files store", { timeout: 8_000 }, async t => {
    const { engine, store, files } = fixture(t, async () => assert.fail("unexpected model call"), { withFiles: true })
    const file = await files.add(sessionId, { name: "notes.txt", bytes: new TextEncoder().encode("not sent"), source: "user" })
    const attached = { ...input("attachment"), attachments: [file.id] }
    assert.deepEqual(await engine.send(attached), { ok: false, error: "invalid_agent_chat_turn" })
    enableFiles(store)
    assert.deepEqual(await engine.send({ ...attached, attachments: [`fl_${"a".repeat(32)}`] }), { ok: false, error: "unknown_file" })
    assert.deepEqual(store.listTurns(sessionId), [])
    const withoutStore = fixture(t, async () => assert.fail("unexpected model call"))
    enableFiles(withoutStore.store)
    const known = await withoutStore.files.add(sessionId, { name: "notes.txt", bytes: new TextEncoder().encode("not sent"), source: "user" })
    assert.deepEqual(await withoutStore.engine.send({ ...attached, attachments: [known.id] }), { ok: false, error: "invalid_agent_chat_turn" })
  })

  define("validates and resolves scoped model credentials without calling the default client", { timeout: 8_000 }, async t => {
    const modelAccess = { protocol: "openai" as const, apiKey: key, baseUrl: "http://127.0.0.1:44421" }
    let requests = 0
    const { engine, store } = fixture(t, async () => assert.fail("unexpected default model call"), {
      modelForAccess: access => ({ complete: async request => {
        assert.equal(access === modelAccess, true)
        assert.equal(request.apiKey === key, true)
        assert.equal(request.sessionId, sessionId)
        assert.equal(request.model, "scoped-model")
        requests += 1
        return answer("scoped reply")
      } }),
    })
    const scoped = { ...input("scoped"), credentials: { agentChatToken: token, modelAccess } }
    assert.deepEqual(await engine.send(scoped), { ok: false, error: "model_required" })
    await engine.send({ ...scoped, model: "scoped-model" })
    await engine.idle()
    assert.equal(store.getTurn(sessionId, "scoped")?.modelAccessRequired, true)
    assert.equal(store.getTurn(sessionId, "scoped")?.status, "completed")
    assert.equal(requests, 1)
  })

  define("retries MCP connection and reports mcp_unavailable without calling the model", { timeout: 8_000 }, async t => {
    let attempts = 0
    const unavailable: McpConnector = async () => { attempts += 1; throw new Error("mock MCP unavailable") }
    const { engine, store } = fixture(t, async () => assert.fail("unexpected model call"), { agentChatMcp: unavailable })
    await engine.send(input("unavailable"))
    await engine.idle()
    assert.equal(attempts, 3)
    assert.equal(store.getTurn(sessionId, "unavailable")?.error, "mcp_unavailable")
  })

  define("external wake runs a model retry when its persisted sleep becomes due", { timeout: 8_000 }, async t => {
    const tracked = memoryHost()
    let now = Date.now()
    let retries = 0
    let nextSleep: number | undefined
    const { engine, store } = fixture(t, async () => {
      retries += 1
      if (retries === 1) throw new ModelError("model_http_503", "busy", true)
      return answer("after retry")
    }, { now: () => now, host: { ...tracked.host, externalWake: (_id, wake) => { if (!wake.active && wake.at !== undefined) nextSleep = wake.at } } })
    await engine.send(input("retry"))
    await until(() => nextSleep !== undefined, "Pi reported a sleep deadline")
    assert.equal(engine.nextWakeAt(), nextSleep)
    assert.equal(retries, 1)
    await engine.wake()
    assert.equal(retries, 1)
    now = nextSleep ?? now
    await engine.wake()
    await engine.idle()
    assert.equal(retries, 2)
    assert.equal(store.getTurn(sessionId, "retry")?.status, "completed")
    assert.equal(engine.nextWakeAt(), null)
  })

  define("lazily opens, closes after idle grace, disarms wakeups, and deletes storage", { timeout: 8_000 }, async t => {
    const tracked = memoryHost()
    const wakes: boolean[] = []
    const { engine } = fixture(t, async () => answer("hi"), { host: { ...tracked.host, externalWake: (_id, wake) => { wakes.push(wake.active) } }, idleGraceMs: 20 })
    assert.equal(tracked.stats.opened, 0)
    assert.equal(engine.nextWakeAt(), null)
    await engine.send(input("turn"))
    await engine.idle()
    assert.equal(engine.nextWakeAt(), null)
    await until(() => tracked.stats.closed === 1, "closed after idle grace")
    assert.ok(wakes.includes(true))
    assert.equal(wakes.at(-1), false)
    await engine.deleteSession(sessionId)
    assert.deepEqual(tracked.stats, { opened: 1, closed: 1, destroyed: 1 })
  })

  define("a failed Pi commit faults the lane once, prevents further Store writes, and recovers from disk", { timeout: 10_000 }, async t => {
    const dir = temp(t)
    const store = fixtureStore(join(dir, "runner.sqlite"))
    const files = fileHost(dir)
    const failure = new Error("injected Pi commit failure")
    const reports: Array<{ id: string; error: unknown }> = []
    const staleWrites: string[] = []
    const prepare = store.db.prepare.bind(store.db)
    let watchWrites = true
    store.db.prepare = sql => {
      const statement = prepare(sql)
      return { ...statement, run(...params) {
        if (watchWrites && reports.length) staleWrites.push(sql)
        return statement.run(...params)
      } }
    }
    let rejectCommit = false
    const faultyHost: PiStorageHost = {
      ...files,
      async open(id) {
        const storage = await files.open(id)
        const commit = storage.commit.bind(storage)
        storage.commit = (...args) => rejectCommit ? Promise.reject(failure) : commit(...args)
        return storage
      },
      storageFailed(id, error) {
        reports.push({ id, error })
        throw new Error("the host callback must not replace the storage error")
      },
    }
    const toolStarted = gate()
    const toolResult = gate()
    const first = new PiEngine({ ...engineOptions(store, faultyHost, { complete: async () => step() }, connector(async () => {
      toolStarted.resolve()
      await toolResult.promise
      return "result from the failed commit"
    })), resume: resumeFor(store) })
    let exchanges = 0
    const recovered = new PiEngine({ ...engineOptions(store, files, { complete: async request => {
      assert.ok(request.messages.some(message => message.role === "tool" && message.isError && /interrupt/i.test(message.output)))
      return answer("recovered from the last durable commit")
    } }, connector(async () => assert.fail("the tool must not replay"))), resume: resumeFor(store, async () => {
      exchanges++
      return { ok: true, mcpToken: renewedToken, readOnly: false, expiresAt: new Date(Date.now() + 60_000).toISOString() }
    }) })
    t.after(async () => { toolResult.resolve(); await first.shutdown(); await recovered.shutdown(); store.close() })

    const id = "storage-fault"
    assert.equal((await first.send({ ...input(id), credentials: { agentChatToken: token, resumeGrant: grant } })).ok, true)
    await toolStarted.promise
    const before = store.turnMessages(sessionId, id)
    assert.deepEqual(before.map(row => row.message.role), ["user", "assistant"])
    rejectCommit = true
    toolResult.resolve()
    await until(() => reports.length > 0, "storage failure reported")
    const originalFault = { message: "pi_storage_failed", cause: failure }
    await assert.rejects(first.idle(), originalFault)
    await assert.rejects(first.send(input(id)), originalFault)
    await assert.rejects(first.send(input("after-fault")), originalFault)
    await assert.rejects(first.abort(sessionId, id), originalFault)
    await assert.rejects(first.deleteSession(sessionId), originalFault)
    await first.shutdown()
    assert.deepEqual(reports, [{ id: sessionId, error: failure }])
    assert.deepEqual(staleWrites, [])
    assert.deepEqual(store.turnMessages(sessionId, id), before)
    assert.equal(store.getTurn(sessionId, id)?.status, "running")

    watchWrites = false
    assert.equal(store.recoverInterruptedTurns(), 1)
    await recovered.recover()
    await recovered.idle()
    assert.equal(exchanges, 1)
    assert.equal(store.getTurn(sessionId, id)?.status, "completed")
    const { messages, finalAssistantText } = await new SessionStorage(store, null).readTurn(sessionId, id, 50)
    assert.deepEqual(messages.map(row => row.message.role), ["user", "assistant", "tool", "assistant"])
    assert.match(finalAssistantText, /recovered from the last durable commit$/)
  })

  define("recovers the committed image after restart before the first model call, even if the saved file was deleted", { timeout: 8_000 }, async t => {
    const dir = temp(t)
    const store = fixtureStore(join(dir, "runner.sqlite"))
    const host = fileHost(dir)
    enableFiles(store)
    const files = fixtureFiles(store)
    const file = await files.add(sessionId, { name: "image.png", bytes: Uint8Array.from(Buffer.from(png, "base64")), source: "user" })
    let started = false
    let earlyCalls = 0
    const first = new PiEngine({ ...engineOptions(store, host, { complete: async () => {
      earlyCalls += 1
      return answer("unexpected model call")
    } }, async ({ signal }) => {
      started = true
      return heldModel(signal)
    }), files, resume: resumeFor(store) })
    const requests: ModelRequest[] = []
    const second = new PiEngine({ ...engineOptions(store, host, { complete: async request => {
      requests.push(request)
      return answer("recovered image")
    } }), files, resume: resumeFor(store, async () => ({ ok: true, mcpToken: renewedToken, readOnly: false, expiresAt: new Date(Date.now() + 60_000).toISOString() })) })
    t.after(async () => {
      await first.shutdown()
      await second.shutdown()
      store.close()
    })
    const result = await first.send({ ...input("image-restart", ""), attachments: [file.id], credentials: { agentChatToken: token, resumeGrant: grant } })
    assert.ok(result.ok)
    await until(() => started, "MCP connection started before the model call")
    await first.shutdown()
    assert.equal(earlyCalls, 0)
    assert.equal(store.getTurn(sessionId, "image-restart")?.error, "runner_shutdown")
    assert.ok(await files.delete(sessionId, file.id))
    await second.recover()
    await second.idle()
    assert.equal(store.getTurn(sessionId, "image-restart")?.status, "completed")
    assert.equal(requests.length, 1)
    const user = requests[0].messages.find(message => message.role === "user")
    assert.ok(user?.text.includes(`[Attached: image.png, id ${file.id}]`))
    assert.deepEqual(user.images, [{ mediaType: "image/png", data: png }])
    assert.deepEqual(store.turnMessages(sessionId, "image-restart")[0]?.message, { role: "user", text: "", attachments: [asAttachment(file)] })
    assert.ok((await second.send(input("follow-up"))).ok)
    await second.idle()
    assert.equal(store.getTurn(sessionId, "follow-up")?.status, "completed")
    assert.deepEqual(requests[1]?.messages.find(message => message.role === "user"), user)
    scanSecrets(dir)
  })

  define("uses the original saved file metadata if interrupted before Pi commits the input", { timeout: 8_000 }, async t => {
    const requests: ModelRequest[] = []
    const { engine, store, files } = fixture(t, async request => {
      requests.push(request)
      return answer("file unavailable")
    }, { withFiles: true })
    enableFiles(store)
    const file = await files.add(sessionId, { name: "notes.txt", bytes: new TextEncoder().encode("deleted before Pi read it"), source: "user" })
    store.admitTurn({ sessionId, messageId: "not-committed", prompt: "Original prompt", model: null, attachments: [asAttachment(file)] })
    assert.equal(store.recoverInterruptedTurns(), 1)
    assert.ok(await files.delete(sessionId, file.id))
    const result = await engine.send(input("not-committed", "Retry prompt must not replace the original"))
    assert.equal(result.ok && result.state, "resumed")
    await engine.idle()
    assert.equal(store.getTurn(sessionId, "not-committed")?.status, "completed")
    assert.equal(requests.length, 1)
    assert.match(text(requests[0])[0], /^\[Sent .*\]\nOriginal prompt\n\n\[notes\.txt is no longer available\.\]$/)
    assert.deepEqual(store.turnMessages(sessionId, "not-committed")[0]?.message, { role: "user", text: "Original prompt", attachments: [asAttachment(file)] })
  })

  define("shutdown preserves a placed run and queued followers without borrowing credentials", { timeout: 8_000 }, async t => {
    const dir = temp(t)
    const store = fixtureStore(join(dir, "runner.sqlite"))
    const host = fileHost(dir)
    let toolStarted = false
    const first = new PiEngine(engineOptions(store, host, { complete: async () => step() }, connector(async signal => {
      toolStarted = true
      return heldModel(signal)
    })))
    const seen: string[] = []
    const second = new PiEngine(engineOptions(store, host, { complete: async request => answer(`reply to ${text(request).findLast(entry => entry.startsWith("[Sent"))?.split("\n").at(-1)}`) }, connector(undefined, seen)))
    t.after(async () => { await first.shutdown(); await second.shutdown(); store.close() })
    await first.send(input("running"))
    await until(() => toolStarted, "blocking tool started")
    await first.send(input("follower"))
    await first.shutdown()
    assert.equal(store.getTurn(sessionId, "running")?.error, "runner_shutdown")
    assert.equal(store.getTurn(sessionId, "follower")?.status, "queued")
    store.recoverInterruptedTurns()
    await second.recover()
    assert.equal(store.getTurn(sessionId, "running")?.status, "interrupted")
    assert.equal(store.getTurn(sessionId, "follower")?.status, "queued")
    const follower = await second.send({ ...input("follower"), credentials: { agentChatToken: "follower-token" } })
    assert.equal(follower.ok && follower.state, "already_present")
    await second.idle()
    assert.equal(seen.length, 0)
    const active = await second.send(input("running"))
    assert.equal(active.ok && active.state, "resumed")
    await second.idle()
    assert.deepEqual(seen.map(value => value === token ? "running token" : value), ["running token", "follower-token"])
    assert.deepEqual(store.listTurns(sessionId).map(turn => turn.status), ["completed", "completed"])
  })

  for (const keepGrant of [true, false]) define(keepGrant ? "SIGKILL recovery fills a projection gap, exchanges a sealed grant, and does not rerun a tool" : "SIGKILL without a grant waits for a same-ID resend", { timeout: 15_000 }, async t => {
    const dir = temp(t)
    await crashedChild(dir, keepGrant, keepGrant)
    const store = fixtureStore(join(dir, "runner.sqlite"))
    assert.deepEqual(store.turnMessages(sessionId, "crash").map(row => row.message.role), keepGrant ? ["user"] : ["user", "assistant"])
    assert.deepEqual(store.getTurn(sessionId, "crash")?.usage, keepGrant ? { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 } : usage)
    let exchanged = 0
    let completed = 0
    const credentials: string[] = []
    const resume = resumeFor(store, async request => {
      exchanged += 1
      assert.equal(request.grant === grant, true)
      assert.equal(request.messageId, "crash")
      return { ok: true, mcpToken: renewedToken, readOnly: false, expiresAt: new Date(Date.now() + 60_000).toISOString() }
    })
    const engine = new PiEngine({ ...engineOptions(store, fileHost(dir), { complete: async request => {
      completed += 1
      assert.ok(request.messages.some(message => message.role === "tool" && message.isError && /interrupt/i.test(message.output)))
      return answer("recovered answer")
    } }, connector(async () => {
      appendFileSync(join(dir, "tool-count"), "unexpected rerun\n", { flush: true })
      throw new Error("unexpected_tool_replay")
    }, credentials)), resume })
    t.after(async () => { await engine.shutdown(); store.close() })
    assert.equal(store.recoverInterruptedTurns(), 1)
    assert.equal(store.getTurn(sessionId, "crash")?.error, "runner_restarted")
    await engine.recover()
    if (!keepGrant) {
      await engine.idle()
      assert.equal(store.getTurn(sessionId, "crash")?.status, "interrupted")
      assert.equal(engine.nextWakeAt(), null)
      assert.equal(completed, 0)
      const resent = await engine.send(input("crash", "Ignored resend content"))
      assert.equal(resent.ok && resent.state, "resumed")
    }
    await engine.idle()
    assert.equal(store.getTurn(sessionId, "crash")?.status, "completed")
    assert.equal(exchanged, keepGrant ? 1 : 0)
    assert.deepEqual(credentials.map(value => value === renewedToken ? "renewed" : value === token ? "resent" : "unexpected"), [keepGrant ? "renewed" : "resent"])
    assert.equal(completed, 1)
    assert.equal(readFileSync(join(dir, "tool-count"), "utf8"), "tool\n")
    const read = await new SessionStorage(store, null).readTurn(sessionId, "crash", 50)
    assert.deepEqual(read.messages.map(row => row.message.role), ["user", "assistant", "tool", "assistant"])
    assert.equal(read.finalAssistantText, "looking up\n\nrecovered answer")
    assert.deepEqual(store.getTurn(sessionId, "crash")?.usage, { inputTokens: 18, cachedInputTokens: 4, outputTokens: 8 })
    scanSecrets(dir)
    await engine.deleteSession(sessionId)
    assert.equal(readdirSync(dir).some(file => file.startsWith(sessionId)), false)
  })
}
