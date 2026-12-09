import assert from "node:assert/strict"
import { access, mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { createApp } from "../src/app.js"
import { SessionEvents } from "../src/events.js"
import type { McpConnector } from "../src/mcp.js"
import type { ModelClient, ModelRequest, ModelStep } from "../src/model.js"
import { nodeSqlite } from "../src/node-sqlite.js"
import { PI_ENGINE } from "../src/pi/contract.js"
import { PiEngine } from "../src/pi/engine.js"
import { nodePiStorageHost } from "../src/pi/node-host.js"
import { Runner } from "../src/runner.js"
import { asAttachment, SavedFiles } from "../src/saved-files.js"
import { Store } from "../src/store.js"
import { attachmentSchema } from "../src/types.js"

const token = "fixture-pi-http-runner-token-0123456789"
const agentChatToken = "fixture-pi-http-chat-token"
const tool = { name: "search_capabilities", description: "Search", inputSchema: { type: "object" } }
const toolCall = { name: tool.name, id: "call_fixture", input: {} }
const toolResult = "Fixture match"
const usage = { inputTokens: 7, cachedInputTokens: 2, outputTokens: 4 }
const reply = (text: string, toolCalls: ModelStep["toolCalls"] = []) => ({ text, toolCalls, usage })
const turnSchema = z.object({ messageId: z.string(), status: z.string(), error: z.string().nullable() })
const viewSchema = z.object({
  session: z.object({ id: z.string(), engine: z.literal(PI_ENGINE).optional() }).loose(),
  status: z.string(),
  turns: z.array(turnSchema.loose()),
  messages: z.array(z.object({ messageId: z.string(), role: z.string(), attachments: z.array(attachmentSchema.loose()).optional() }).loose()),
  finalAssistantText: z.string(),
}).loose()
const eventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("changed"), messageId: z.string(), status: z.string().optional() }),
  z.object({ type: z.literal("text"), messageId: z.string(), step: z.number(), delta: z.string(), reset: z.boolean().optional() }),
  z.object({ type: z.literal("tool"), messageId: z.string(), step: z.number(), tool: z.string() }),
])

async function until(check: () => boolean | Promise<boolean>, label: string) {
  const deadline = Date.now() + 3_000
  do {
    if (await check()) return
    await delay(5)
  } while (Date.now() < deadline)
  assert.fail(`Timed out: ${label}`)
}

function gate(t: TestContext) {
  let release = () => {}
  const wait = new Promise<void>(resolve => { release = resolve })
  t.after(release)
  return { wait, release }
}

async function tmp() {
  const root = process.env.PI_E2E_TMPDIR ?? join(tmpdir(), "opencode", "headless-runner")
  await mkdir(root, { recursive: true })
  return mkdtemp(join(root, "pi-http-"))
}

const agentChatMcp: McpConnector = async () => ({
  tools: [tool], close: async () => {},
  call: async () => ({ output: toolResult, isError: false }),
})

async function fixture(t: TestContext, complete: ModelClient["complete"], dbPath = ":memory:") {
  const store = new Store(nodeSqlite(dbPath))
  const events = new SessionEvents()
  store.onChange = (sessionId, messageId, status) => events.emit(sessionId, { type: "changed", messageId, status })
  const blobs = new Map<string, Uint8Array<ArrayBuffer>>()
  const files = new SavedFiles(store, { kind: "disk", put: async (key, bytes) => { blobs.set(key, bytes) },
    get: async key => blobs.get(key) ?? null, delete: async key => { blobs.delete(key) } }, { maxFileBytes: 1024, maxSessionBytes: 4096 })
  const common = { store, files, model: { complete }, defaultModel: "test-model", defaultModelApiKey: "fixture-key", agentChatMcp, events,
    limits: { maxConcurrentTurns: 4, maxSteps: 10, turnTimeoutMs: Infinity, credentialRefreshMs: Infinity, contextCharBudget: 100_000 },
  }
  const runner = new Runner(common)
  const engine = new PiEngine({ ...common, host: nodePiStorageHost(dbPath) })
  const app = createApp({ store, runner, engine, apiToken: token, events, files })
  const readers: Array<() => Promise<void>> = []
  t.after(async () => {
    await Promise.all(readers.map(close => close()))
    await Promise.all([engine.shutdown(), runner.shutdown()])
    store.close()
  })
  return async (pi = true, withFiles = false) => {
    const id = `hs_http_fixture_${pi ? "pi" : "classic"}`
    const call = (method: string, path = "", body?: unknown) => app.request(`/v1/sessions/${id}${path}`, {
      method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const created = await call("PUT", "", { profile: "agent_chat", owner: "fixture", files: withFiles, ...(pi ? { engine: PI_ENGINE } : {}) })
    assert.equal(created.status, 201)
    return {
      id, call,
      save: (name: string, text: string) => files.add(id, { name, bytes: new TextEncoder().encode(text), source: "user" }),
      async send(messageId: string, interrupt = false) {
        const response = await call("POST", "/turns", { messageId, prompt: messageId, interrupt, credentials: { agentChatToken } })
        assert.equal(response.status, 202)
        return z.object({ state: z.literal("accepted"), turn: turnSchema }).parse(await response.json()).turn
      },
      async read(query = "") {
        const response = await call("GET", query)
        assert.equal(response.status, 200)
        return viewSchema.parse(await response.json())
      },
      async abort(messageId?: string) {
        const response = await call("POST", "/abort", messageId ? { messageId } : {})
        assert.equal(response.status, 200)
        return z.object({ accepted: z.boolean() }).parse(await response.json()).accepted
      },
      async events() {
        const response = await call("GET", "/events")
        assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/)
        assert.ok(response.body)
        const stream = response.body.pipeThrough(new TextDecoderStream()).getReader()
        readers.push(async () => {
          events.end(id)
          await stream.cancel()
        })
        let pending = ""
        const next = async () => {
          while (!pending.includes("\n\n")) {
            const part = await stream.read()
            assert.equal(part.done, false)
            pending += part.value
          }
          const end = pending.indexOf("\n\n")
          const frame = pending.slice(0, end)
          pending = pending.slice(end + 2)
          return frame
        }
        assert.equal(await next(), "event: ready\ndata: {}")
        return async () => {
          const frame = await next()
          assert.match(frame, /^data: /)
          return eventSchema.parse(JSON.parse(frame.slice("data: ".length)))
        }
      },
    }
  }
}

function prompt(request: ModelRequest) {
  const last = request.messages.findLast(message => message.role === "user")
  assert.ok(last?.role === "user")
  return last.text.split("\n").at(-1)
}

function hasToolResult(request: ModelRequest) {
  return request.messages.slice(request.messages.findLastIndex(message => message.role === "user") + 1)
    .some(message => message.role === "tool" && message.output === toolResult)
}

const hasStatus = (view: z.infer<typeof viewSchema>, id: string, status: string) =>
  view.turns.some(turn => turn.messageId === id && turn.status === status)

test("Pi HTTP queues a follow-up and emits ready, changes, text, and tool events in turn order", { timeout: 8_000 }, async t => {
  const hold = gate(t)
  const holdFollowUp = gate(t)
  const requests: Array<string | undefined> = []
  const make = await fixture(t, async input => {
    const id = prompt(input)
    requests.push(id)
    if (id === "first" && !hasToolResult(input)) {
      await hold.wait
      return reply("", [toolCall])
    }
    if (id === "second") await holdFollowUp.wait
    const delta = id === "first" ? ["First ", "answer."] : ["Second ", "answer."]
    for (const chunk of delta) input.onText?.(chunk)
    return reply(delta.join(""))
  })
  const api = await make()
  const next = await api.events()
  await api.send("first")
  await until(async () => requests.length === 1 && hasStatus(await api.read(), "first", "running"), "first running")
  assert.equal((await api.send("second")).status, "queued")
  assert.deepEqual((await api.read()).turns.map(turn => [turn.messageId, turn.status]), [["first", "running"], ["second", "queued"]])
  hold.release()
  await until(async () => hasStatus(await api.read(), "second", "running"), "second running")
  assert.equal((await api.read("?messageId=first")).finalAssistantText, "First answer.")
  holdFollowUp.release()
  await until(async () => hasStatus(await api.read(), "second", "completed"), "second completed")
  assert.deepEqual(requests, ["first", "first", "second"])

  const seen: Array<z.infer<typeof eventSchema>> = []
  for (;;) {
    const event = await next()
    seen.push(event)
    if (event.type === "changed" && event.messageId === "second" && event.status === "completed") break
  }
  assert.deepEqual(seen.flatMap(event => event.type === "changed" && event.status ? [[event.messageId, event.status]] : []), [
    ["first", "queued"], ["first", "running"], ["second", "queued"], ["first", "completed"], ["second", "running"], ["second", "completed"],
  ])
  assert.deepEqual(seen.filter(event => event.type === "tool"), [{ type: "tool", messageId: "first", step: 0, tool: tool.name }])
  for (const [id, step, deltas] of [["first", 1, ["First ", "answer."]], ["second", 0, ["Second ", "answer."]]] as const) {
    const text = seen.filter(event => event.type === "text" && event.messageId === id)
    assert.deepEqual(text, deltas.map(delta => ({ type: "text", messageId: id, step, delta })))
    assert.equal(deltas.join(""), (await api.read(`?messageId=${id}`)).finalAssistantText)
  }
})

test("Pi HTTP preserves superseded text, supports scoped and global abort, and deletes disk storage", { timeout: 10_000 }, async t => {
  const dir = await tmp()
  const make = await fixture(t, async input => {
    const id = prompt(input)
    if (id?.startsWith("hold")) {
      input.onText?.("Unfinished answer.")
      await delay(30_000, undefined, { signal: input.signal })
      assert.fail("the model should be aborted")
    }
    return reply(`Answered ${id}.`)
  }, join(dir, "runner.sqlite"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const api = await make()
  const next = await api.events()
  await api.send("hold-first")
  for (;;) {
    const event = await next()
    if (event.type === "text" && event.messageId === "hold-first") {
      assert.equal(event.delta, "Unfinished answer.")
      break
    }
  }
  await delay(100)
  const piDir = join(dir, "pi")
  assert.ok((await readdir(piDir)).some(name => name.endsWith(".sqlite")))
  const busy = await api.call("DELETE")
  assert.equal(busy.status, 409)
  assert.deepEqual(await busy.json(), { error: "session_busy" })
  await api.send("replacement", true)
  await until(async () => hasStatus(await api.read(), "replacement", "completed"), "replacement completed")
  const superseded = await api.read("?messageId=hold-first")
  assert.equal(superseded.turns[0]?.status, "aborted")
  assert.equal(superseded.turns[0]?.error, "superseded")
  assert.deepEqual(superseded.messages.map(message => [message.role, message.text]), [
    ["user", "hold-first"], ["assistant", "Unfinished answer."],
  ])
  assert.equal((await api.read("?messageId=replacement")).finalAssistantText, "Answered replacement.")

  await api.send("hold-scoped")
  await until(async () => hasStatus(await api.read(), "hold-scoped", "running"), "scoped turn running")
  assert.equal((await api.send("cancel-one")).status, "queued")
  assert.equal((await api.send("keep-one")).status, "queued")
  assert.equal(await api.abort("cancel-one"), true)
  const read = await api.read()
  assert.ok(hasStatus(read, "hold-scoped", "running"))
  assert.ok(hasStatus(read, "cancel-one", "aborted"))
  assert.ok(hasStatus(read, "keep-one", "queued"))
  assert.equal(await api.abort("hold-scoped"), true)
  await until(async () => hasStatus(await api.read(), "keep-one", "completed"), "uncancelled follow-up completed")

  await api.send("hold-global")
  await until(async () => hasStatus(await api.read(), "hold-global", "running"), "global turn running")
  for (const id of ["cancel-two", "cancel-three"]) assert.equal((await api.send(id)).status, "queued")
  assert.equal(await api.abort(), true)
  const all = await api.read()
  for (const id of ["hold-global", "cancel-two", "cancel-three"]) assert.ok(hasStatus(all, id, "aborted"))
  assert.equal(await api.abort(), false)
  assert.equal((await api.call("DELETE")).status, 204)
  assert.equal((await api.call("GET")).status, 404)
  await access(piDir)
  assert.deepEqual(await readdir(piDir), [])
})

function normalize(view: z.infer<typeof viewSchema>) {
  const { id: _id, engine: _engine, createdAt: _sessionCreated, updatedAt: _sessionUpdated, ...session } = view.session
  const turns = view.turns.map(({ sessionId: _sessionId, createdAt: _createdAt, updatedAt: _updatedAt, ...turn }) => turn)
  const messages = view.messages.map(({ createdAt: _createdAt, ...message }) => message)
  return { ...view, session, turns, messages }
}

test("Pi HTTP session read matches the default read model field for field, except the engine preference", { timeout: 8_000 }, async t => {
  const make = await fixture(t, async input => {
    const id = prompt(input)
    if (id === "first" && !hasToolResult(input)) return reply("Checking.", [toolCall])
    return reply(`Answered ${id}.`)
  })
  const classic = await make(false)
  const pi = await make()
  for (const api of [classic, pi]) {
    for (const id of ["first", "second"]) {
      await api.send(id)
      await until(async () => hasStatus(await api.read(), id, "completed"), `${id} completed`)
    }
  }
  const preferPi = await classic.call("PUT", "", { profile: "agent_chat", owner: "fixture", engine: PI_ENGINE })
  assert.equal(preferPi.status, 200)
  assert.equal("engine" in await preferPi.json(), false)
  const keepPi = await pi.call("PUT", "", { profile: "agent_chat", owner: "fixture" })
  assert.equal(keepPi.status, 200)
  assert.equal((await keepPi.json()).engine, PI_ENGINE)
  for (const query of ["", "?messageId=first", "?turns=1", "?outputs=none", "?messageId=first&outputs=none"]) {
    const classicView = await classic.read(query)
    const piView = await pi.read(query)
    assert.equal("engine" in classicView.session, false)
    assert.equal(piView.session.engine, PI_ENGINE)
    assert.deepEqual(normalize(piView), normalize(classicView), query || "unfiltered read")
  }
  const omitted = await pi.read("?outputs=none")
  const projected = omitted.messages.find(message => message.role === "tool")
  assert.ok(projected)
  assert.equal(projected.outputLength, toolResult.length)
  assert.equal("output" in projected, false)
  const window = await pi.read("?turns=1")
  assert.deepEqual(window.turns.map(turn => turn.messageId), ["second"])
  assert.equal(window.hasEarlier, true)
  assert.equal((await pi.read("?messageId=first")).finalAssistantText, "Checking.\n\nAnswered first.")
})

test("Pi HTTP session read exposes the same attachment metadata as the default engine", { timeout: 8_000 }, async t => {
  const make = await fixture(t, async () => reply("Read the attachment."))
  const views = []
  for (const usePi of [false, true]) {
    const api = await make(usePi, true)
    const file = await api.save("notes.txt", "attachment body")
    const body = { messageId: "attachment", prompt: "", attachments: [file.id], credentials: { agentChatToken } }
    const accepted = await api.call("POST", "/turns", body)
    assert.equal(accepted.status, 202)
    await until(async () => hasStatus(await api.read(), body.messageId, "completed"), "attachment completed")
    const view = normalize(await api.read())
    const user = view.messages.find(message => message.role === "user")
    assert.ok(user)
    assert.equal(user.text, "")
    assert.deepEqual(user.attachments, [asAttachment(file)])
    assert.equal("images" in user || "documents" in user, false)
    const messages = view.messages.map(message => message.attachments
      ? { ...message, attachments: message.attachments.map(attachment => ({ ...attachment, id: "fixture-file-id" })) }
      : message)
    views.push({ ...view, messages })
  }
  assert.deepEqual(views[0], views[1])
})
