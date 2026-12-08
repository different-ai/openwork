import assert from "node:assert/strict"
import { access, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { createModels } from "@earendil-works/pi-ai/models"
import { createRegistry, defineEntry, Harness } from "@earendil-works/pi-durable"
import { z } from "zod"
import { createApp } from "../src/app.js"
import { loadConfig } from "../src/config.js"
import { nodeSqlite } from "../src/node-sqlite.js"
import { PI_ENGINE, type Engine, type PiStorageHost } from "../src/pi/contract.js"
import { LazyEngine } from "../src/pi/lazy.js"
import { nodePiStorageHost } from "../src/pi/node-host.js"
import { Runner, type SendResult } from "../src/runner.js"
import { createRuntime } from "../src/runtime.js"
import { Store } from "../src/store.js"

const apiToken = "test-runner-token-0123456789-0123456789"
const agentChat = { profile: "agent_chat", owner: "test-owner" } as const
const sessionId = "hs_test_wiring"
const path = `/v1/sessions/${sessionId}`
const messageId = "message-1"
const prompt = "Hello"
const send = { messageId, prompt, credentials: { agentChatToken: "test-chat-token" } }
const limits = { maxConcurrentTurns: 1, maxSteps: 3, turnTimeoutMs: Infinity, credentialRefreshMs: 0, contextCharBudget: 100_000 }
const config = loadConfig({ HEADLESS_API_TOKEN: apiToken, HEADLESS_MODEL_PROTOCOL: "openai", HEADLESS_MODEL_BASE_URL: "http://127.0.0.1:44301", HEADLESS_MODEL: "test" })

function request(method: string, body?: unknown) {
  return { method, headers: { authorization: `Bearer ${apiToken}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }
}

async function expectError(response: Response, status: number, error: string) {
  assert.equal(response.status, status)
  assert.equal(z.object({ error: z.string() }).parse(await response.json()).error, error)
}

function fakeEngine(store: Store, calls: string[] = []): Engine {
  return {
    owns(id) {
      calls.push(`owns:${id}`)
      return store.getSession(id)?.engine === PI_ENGINE
    },
    async send(input): Promise<SendResult> {
      calls.push(`send:${input.sessionId}:${input.messageId}`)
      const turn = store.admitTurn({ ...input, attachments: undefined, model: input.model ?? null })
      return { ok: true, state: "accepted", turn }
    },
    async abort(id, messageId) {
      calls.push(`abort:${id}:${messageId}`)
      if (messageId) store.setTurnStatus(id, messageId, "aborted")
      return true
    },
    async deleteSession(id) {
      calls.push(`delete:${id}`)
      assert.equal(store.getSession(id), null)
      assert.equal(store.piDeletionPending(id), true)
    },
    async recover() {},
    nextWakeAt: () => null,
    async wake() {},
    async idle() {},
    async shutdown() {},
  }
}

function setup(t: TestContext) {
  const store = new Store(nodeSqlite(":memory:"), () => 100)
  const runner = new Runner({
    store, limits, defaultModel: "test", defaultModelApiKey: "test-model-key",
    model: { complete: async () => ({ text: "Done", toolCalls: [], usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 } }) },
  })
  t.after(async () => {
    await runner.shutdown()
    store.close()
  })
  const calls: string[] = []
  const engine = fakeEngine(store, calls)
  const app = createApp({ store, runner, apiToken, engine })
  return { store, runner, engine, app, calls }
}

async function directory(t: TestContext) {
  const dir = await mkdtemp(join(process.env.PI_WIRING_TMPDIR ?? tmpdir(), "pi-wiring-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const optionsOf = (store: Store, id: string) => z.object({ options: z.string().nullable() }).parse(store.db.prepare("SELECT options FROM sessions WHERE id = ?").get(id)).options

function addTurn(store: Store, sessionId: string) {
  return store.admitTurn({ sessionId, messageId, prompt, model: null })
}

test("engine selection is optional, isolated, persisted in options and fenced after the first turn", async (t) => {
  const { app, store, calls } = setup(t)
  for (const [method, target] of [["POST", "/v1/sessions"], ["PUT", path]]) {
    for (const profile of [undefined, "standard"]) {
      await expectError(await app.request(target, request(method, { profile, engine: PI_ENGINE })), 400, "engine_requires_agent_chat")
    }
    await expectError(await app.request(target, request(method, { ...agentChat, engine: "unknown" })), 400, "invalid_request")
    await expectError(await app.request(target, request(method, { ...agentChat, engine: null })), 400, "invalid_request")
  }
  const created = await app.request("/v1/sessions", request("POST", { ...agentChat, engine: PI_ENGINE }))
  assert.equal(created.status, 201)
  const posted = z.object({ id: z.string(), engine: z.literal(PI_ENGINE) }).parse(await created.json())
  assert.equal(optionsOf(store, posted.id), '{"engine":"pi-durable"}')

  const classic = await app.request(path, request("PUT", { files: true, title: "Classic" }))
  const classicJson = '{"id":"hs_test_wiring","title":"Classic","instructions":"","repeats":null,"files":true,"computer":false,"desktop":false,"desktopViews":null,"reactions":false,"tasks":false,"documentNavigation":false,"teachingNavigation":false,"browserRecovery":false,"owner":null,"ref":null,"timeZone":null,"autoTitle":false,"memoryOf":null,"memoryScope":null,"createdAt":100,"updatedAt":100}'
  assert.equal(await classic.text(), classicJson)
  assert.equal(optionsOf(store, sessionId), '{"files":true}')
  const read = await app.request(path, request("GET"))
  assert.ok((await read.text()).startsWith(`{"session":${classicJson},`))
  assert.deepEqual(calls, [])

  const id = "hs_agent_upgrade"
  const target = `/v1/sessions/${id}`
  assert.equal((await app.request(target, request("PUT", agentChat))).status, 201)
  assert.equal(optionsOf(store, id), null)
  assert.equal((await app.request(target, request("PUT", { ...agentChat, engine: PI_ENGINE }))).status, 200)
  addTurn(store, id)
  for (const update of [{ ...agentChat, title: "Renamed" }, { ...agentChat, engine: PI_ENGINE }]) {
    assert.equal((await app.request(target, request("PUT", update))).status, 200)
    assert.equal(store.getSession(id)?.engine, PI_ENGINE)
    assert.equal(optionsOf(store, id), '{"engine":"pi-durable"}')
  }
  const old = store.createSession(agentChat)
  addTurn(store, old.id)
  const kept = await app.request(`/v1/sessions/${old.id}`, request("PUT", { ...agentChat, engine: PI_ENGINE }))
  assert.equal(kept.status, 200)
  assert.equal("engine" in await kept.json(), false)
  assert.equal(optionsOf(store, old.id), null)
})

test("only the owning engine gets the validated send, abort and delete", async (t) => {
  const { store, app, runner, engine, calls } = setup(t)
  store.putSession(sessionId, { ...agentChat, engine: PI_ENGINE })
  const runnerSend = t.mock.method(runner, "send", () => { throw new Error("unexpected classic send") })
  const runnerAbort = t.mock.method(runner, "abort", () => { throw new Error("unexpected classic abort") })
  const engineSend = t.mock.method(engine, "send")
  for (const flags of [{ execution: "steps" }, { attachments: [`fl_${"0".repeat(32)}`] }]) {
    await expectError(await app.request(`${path}/turns`, request("POST", { ...send, ...flags })), 400, "invalid_agent_chat_turn")
  }
  await expectError(await app.request(`${path}/turns`, request("POST", { ...send, extra: true })), 400, "invalid_request")
  assert.equal(engineSend.mock.callCount(), 0)
  const sent = await app.request(`${path}/turns`, request("POST", send))
  assert.equal(sent.status, 202)
  assert.deepEqual(await sent.json(), { state: "accepted", turn: store.getTurn(sessionId, messageId) })
  assert.deepEqual(engineSend.mock.calls[0]?.arguments, [{ sessionId, ...send }])
  await expectError(await app.request(path, request("DELETE")), 409, "session_busy")
  assert.deepEqual(await (await app.request(`${path}/abort`, request("POST", { messageId }))).json(), { accepted: true })
  await expectError(await app.request(`${path}/turns/${messageId}?after=1`, request("DELETE")), 409, "engine_turn_deletion_unsupported")
  await expectError(await app.request(`${path}/export`, request("GET")), 409, "engine_export_unsupported")
  await expectError(await app.request(`${path}/import`, request("POST", {})), 409, "engine_import_unsupported")
  assert.equal(store.getTurn(sessionId, messageId)?.status, "aborted")
  assert.equal((await app.request(path, request("DELETE"))).status, 204)
  assert.equal(store.getSession(sessionId), null)
  assert.deepEqual(store.pendingPiDeletions(), [])
  assert.deepEqual(calls.filter((call) => !call.startsWith("owns:")), [`send:${sessionId}:${messageId}`, `abort:${sessionId}:${messageId}`, `delete:${sessionId}`])
  assert.equal(runnerSend.mock.callCount(), 0)
  assert.equal(runnerAbort.mock.callCount(), 0)

  const input = { format: "openwork-headless-conversation", version: 1, session: { id: sessionId, options: '{"engine":"pi-durable","files":true}' }, turns: [], messages: [], files: [], saved_files: [] }
  await expectError(await app.request(`${path}/import`, request("POST", input)), 409, "engine_import_unsupported")
  assert.equal(store.getSession(sessionId), null)
})

test("Pi sends share the classic HTTP status mapping and block deletion before admission", async (t) => {
  const { store, app, engine } = setup(t)
  store.putSession(sessionId, { ...agentChat, engine: PI_ENGINE })
  const mappings: Array<[Extract<SendResult, { ok: false }>["error"], number]> = [
    ["unknown_session", 404], ["unknown_file", 400], ["model_required", 400], ["invalid_agent_chat_turn", 400],
    ["model_mismatch", 409], ["agent_chat_unavailable", 503], ["too_many_queued", 429],
  ]
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  t.mock.method(engine, "send", async (): Promise<SendResult> => {
    const next = mappings[0]
    if (!next) {
      entered.resolve()
      await release.promise
      return { ok: false, error: "model_required" }
    }
    return { ok: false, error: next[0] }
  })
  while (mappings.length) {
    const [error, status] = mappings[0]
    await expectError(await app.request(`${path}/turns`, request("POST", send)), status, error)
    mappings.shift()
  }
  const sending = app.request(`${path}/turns`, request("POST", send))
  await entered.promise
  try {
    await expectError(await app.request(path, request("DELETE")), 409, "session_busy")
  } finally {
    release.resolve()
  }
  await expectError(await sending, 400, "model_required")
  assert.equal((await app.request(path, request("DELETE"))).status, 204)
})

test("stored Pi sessions fail closed when the engine is absent or declines ownership", async (t) => {
  const { store, runner, engine } = setup(t)
  store.putSession(sessionId, { ...agentChat, engine: PI_ENGINE })
  const runnerSend = t.mock.method(runner, "send", () => { throw new Error("unexpected classic send") })
  const runnerAbort = t.mock.method(runner, "abort", () => { throw new Error("unexpected classic abort") })
  for (const owner of [undefined, { ...engine, owns: () => false }]) {
    const app = createApp({ store, runner, apiToken, engine: owner })
    await expectError(await app.request(`${path}/turns`, request("POST", send)), 500, "internal_error")
    await expectError(await app.request(`${path}/abort`, request("POST", {})), 500, "internal_error")
    await expectError(await app.request(`${path}/turns/${messageId}`, request("DELETE")), 500, "internal_error")
    await expectError(await app.request(`${path}/export`, request("GET")), 500, "internal_error")
    await expectError(await app.request(`${path}/import`, request("POST", {})), 500, "internal_error")
    await expectError(await app.request(path, request("PUT", agentChat)), 500, "internal_error")
    await expectError(await app.request(path, request("DELETE")), 500, "internal_error")
    assert.equal((await app.request(path, request("GET"))).status, 200)
  }
  const noFactory = createApp({ store, runner, apiToken })
  await expectError(await noFactory.request("/v1/sessions", request("POST", { ...agentChat, engine: PI_ENGINE })), 500, "internal_error")
  await expectError(await noFactory.request("/v1/sessions/hs_refused_engine", request("PUT", { ...agentChat, engine: PI_ENGINE })), 500, "internal_error")
  assert.equal(store.getSession("hs_refused_engine"), null)
  assert.equal((await noFactory.request("/v1/sessions/hs_refused_engine", request("PUT", agentChat))).status, 201)
  assert.equal(store.getSession("hs_refused_engine")?.engine, undefined)
  assert.equal(store.getSession(sessionId)?.engine, PI_ENGINE)
  assert.equal(runnerSend.mock.callCount(), 0)
  assert.equal(runnerAbort.mock.callCount(), 0)
})

test("a standard session's send, abort, transcript and deletion never consult the engine", async (t) => {
  const { app, store, runner, calls } = setup(t)
  store.putSession(sessionId, {})
  assert.equal((await app.request(`${path}/turns`, request("POST", { messageId, prompt }))).status, 202)
  await runner.idle()
  assert.equal(store.getTurn(sessionId, messageId)?.status, "completed")
  assert.equal((await app.request(`${path}/abort`, request("POST", {}))).status, 200)
  const exported = await app.request(`${path}/export`, request("GET"))
  assert.equal(exported.status, 200)
  const archive: unknown = await exported.json()
  assert.deepEqual(await (await app.request(`${path}/turns/${messageId}`, request("DELETE"))).json(), { removed: [messageId] })
  assert.equal((await app.request(path, request("DELETE"))).status, 204)
  assert.equal((await app.request(`${path}/import`, request("POST", archive))).status, 201)
  assert.deepEqual(calls, [])
})

test("only Pi agent chats accept resume grants, while standard grants and startup interruption still work", (t) => {
  const { store } = setup(t)
  const pi = store.createSession({ ...agentChat, engine: PI_ENGINE })
  const classic = store.createSession(agentChat)
  const standard = store.createSession({})
  for (const session of [pi, classic, standard]) {
    addTurn(store, session.id)
    store.setResumeGrant(session.id, messageId, "test-sealed-grant")
  }
  assert.equal(store.recoverInterruptedTurns(), 3)
  for (const session of [pi, classic, standard]) assert.equal(store.getTurn(session.id, messageId)?.error, "runner_restarted")
  assert.equal(store.resumeGrantOf(classic.id, messageId), null)
  assert.equal(z.object({ resume_grant: z.null() }).parse(store.db.prepare("SELECT resume_grant FROM turns WHERE session_id = ?").get(classic.id)).resume_grant, null)
  for (const session of [pi, standard]) {
    assert.deepEqual(store.resumeGrantOf(session.id, messageId), { holder: messageId, sealed: "test-sealed-grant" })
    store.setResumeGrant(session.id, messageId, null)
    assert.equal(store.resumeGrantOf(session.id, messageId), null)
  }
})

test("runtime recovers before the engine and drains persisted Pi deletion after a restart", async (t) => {
  const dbPath = join(await directory(t), "runner.sqlite")
  const first = new Store(nodeSqlite(dbPath))
  first.putSession(sessionId, { ...agentChat, engine: PI_ENGINE })
  addTurn(first, sessionId)
  const failing = await createRuntime(config, first, undefined, {
    createEngine: (options) => ({
      ...fakeEngine(options.store),
      async recover() { assert.equal(options.store.getTurn(sessionId, messageId)?.error, "runner_restarted") },
      async deleteSession() { throw new Error("test filesystem failure") },
    }),
  })
  try {
    assert.equal(failing.recovered, 1)
    await expectError(await failing.app.request(path, request("DELETE")), 503, "engine_cleanup_pending")
    assert.equal(first.getSession(sessionId), null)
    assert.deepEqual(first.pendingPiDeletions(), [sessionId])
    await expectError(await failing.app.request(path, request("PUT", {})), 409, "engine_cleanup_pending")
  } finally {
    await failing.shutdown()
    first.close()
  }

  const calls: string[] = []
  const reopened = new Store(nodeSqlite(dbPath))
  let wake = 0
  const runtime = await createRuntime(config, reopened, undefined, {
    createEngine: (options) => ({
      ...fakeEngine(options.store, calls),
      nextWakeAt: () => wake === 0 ? Date.now() : null,
      async wake() { wake += 1; calls.push("wake") },
      async idle() { calls.push("idle") },
      async shutdown() { calls.push("shutdown") },
    }),
  })
  try {
    assert.deepEqual(reopened.pendingPiDeletions(), [sessionId])
    assert.equal(runtime.background.nextAt(), 0)
    await runtime.background.runDue()
    assert.deepEqual(reopened.pendingPiDeletions(), [])
    assert.equal((await runtime.app.request(path, request("PUT", {}))).status, 201)
    await runtime.idle()
  } finally {
    await runtime.shutdown()
    reopened.close()
  }
  assert.deepEqual(calls, ["wake", `delete:${sessionId}`, "idle", "shutdown"])
})

function lazyEngine(store: Store, loadHost: () => Promise<PiStorageHost>) {
  return new LazyEngine({ store, limits, defaultModel: "test", model: { complete: async () => assert.fail("unexpected model call") } }, loadHost)
}

test("lazy ownership and cold lifecycle do not load the host; concurrent first operations load it once", async (t) => {
  const { store } = setup(t)
  const classic = store.createSession(agentChat)
  addTurn(store, classic.id)
  store.recoverInterruptedTurns()
  store.putSession(sessionId, { ...agentChat, engine: PI_ENGINE })
  let loads = 0
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const lazy = lazyEngine(store, async () => {
    loads += 1
    started.resolve()
    await release.promise
    return nodePiStorageHost(":memory:")
  })
  assert.equal(lazy.owns(classic.id), false)
  assert.equal(lazy.owns(sessionId), true)
  await Promise.all([lazy.recover(), lazy.idle(), lazy.wake(), lazy.shutdown()])
  assert.equal(lazy.nextWakeAt(), null)
  assert.equal(lazy.loaded, false)
  assert.equal(loads, 0)

  const first = lazy.abort(sessionId)
  const second = lazy.signal({ sessionId, callId: "not-registered", allow: false })
  await started.promise
  try {
    assert.equal(lazy.loaded, false)
    assert.equal(loads, 1)
  } finally {
    release.resolve()
  }
  assert.deepEqual(await Promise.all([first, second]), [false, "not_found"])
  assert.equal(lazy.loaded, true)
  assert.equal(loads, 1)
  await lazy.shutdown()
})

test("queued and recoverable interrupted Pi turns and deletion markers each trigger a cold recovery load", async (t) => {
  const { store } = setup(t)
  for (const work of ["queued", "interrupted", "deletion"] as const) {
    store.putSession(sessionId, { ...agentChat, engine: PI_ENGINE })
    addTurn(store, sessionId)
    if (work === "interrupted") store.recoverInterruptedTurns()
    if (work === "deletion") store.deleteSession(sessionId)
    let loads = 0
    const lazy = lazyEngine(store, async () => {
      loads += 1
      return nodePiStorageHost(":memory:")
    })
    await lazy.recover()
    assert.equal(lazy.loaded, true, work)
    assert.equal(loads, 1, work)
    await lazy.shutdown()
    if (work !== "deletion") store.deleteSession(sessionId)
    await store.completePiDeletion(sessionId, () => lazy.deleteSession(sessionId))
  }
})

const context: Parameters<typeof Harness.open>[2] = {
  value: () => undefined,
  telemetry: {
    async startSpan(_options, run) { return run(this) },
    addLink() {},
    addEvent() {},
    setAttributes() {},
    setStatus() {},
  },
}
const marker = defineEntry<string>("test.marker")
const openHarness = async (host: PiStorageHost, id = sessionId) => Harness.open(await host.open(id), { models: createModels(), registry: createRegistry() }, context)

async function writeMarker(host: PiStorageHost, id = sessionId) {
  const harness = await openHarness(host, id)
  try {
    const root = await harness.root(context)
    await root.commit((tx) => tx.appendEntry(marker, root.id, { data: "kept" }), context)
  } finally {
    await harness.close(context)
  }
}

async function readMarkers(host: PiStorageHost, id = sessionId) {
  const harness = await openHarness(host, id)
  try {
    const root = await harness.root(context)
    return (await root.entries({}, 10, undefined, context)).items.filter(marker.is).map((entry) => entry.data)
  } finally {
    await harness.close(context)
  }
}

test("Node host reopens actual Harness data, isolates case-sensitive ids and destroys SQLite sidecars", async (t) => {
  const dir = await directory(t)
  const dbPath = join(dir, "runner.sqlite")
  const host = nodePiStorageHost(dbPath)
  await host.destroy(sessionId)
  await assert.rejects(host.open("../outside"), /invalid_session_id/)
  await assert.rejects(host.destroy("../outside"), /invalid_session_id/)
  await writeMarker(host)
  assert.deepEqual(await readMarkers(nodePiStorageHost(dbPath)), ["kept"])
  assert.deepEqual(await readMarkers(host, "hs_Test_wiring"), [])
  const dbFile = join(dir, "pi", `${Buffer.from(sessionId).toString("hex")}.sqlite`)
  await access(dbFile)
  await writeFile(`${dbFile}-wal`, "")
  await writeFile(`${dbFile}-shm`, "")
  await host.destroy(sessionId)
  for (const suffix of ["", "-wal", "-shm"]) await assert.rejects(access(`${dbFile}${suffix}`), { code: "ENOENT" })
  await host.destroy(sessionId)
  assert.deepEqual(await readMarkers(host), [])
})

test("the memory host keeps isolated transcripts across Harness close until session deletion", async () => {
  const host = nodePiStorageHost(":memory:")
  await writeMarker(host)
  assert.deepEqual(await readMarkers(host), ["kept"])
  assert.deepEqual(await readMarkers(host, "hs_other_wiring"), [])
  assert.deepEqual(await readMarkers(nodePiStorageHost(":memory:")), [])
  await host.destroy(sessionId)
  assert.deepEqual(await readMarkers(host), [])
})
