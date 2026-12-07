import assert from "node:assert/strict"
import { test } from "node:test"
import { z } from "zod"
import { createApp } from "../src/app.js"
import { nodeSqlite } from "../src/node-sqlite.js"
import { Runner } from "../src/runner.js"
import { Store } from "../src/store.js"
import { TRACE_SCHEMA_VERSION, traceEventSchema } from "../src/trace/events.js"
import { TraceJournal } from "../src/trace/journal.js"

const sessionA = "hs_synthetic_alpha"
const sessionB = "hs_synthetic_beta"
const ownerA = "synthetic-owner-alpha"
const ownerB = "synthetic-owner-beta"
const token = "synthetic-test-bearer-not-a-credential"
const prompt = "Synthetic prompt canary that must not be in trace responses."
const now = () => 1_000
const eventsPage = z.object({ version: z.literal(TRACE_SCHEMA_VERSION), events: z.array(traceEventSchema), nextAfter: z.number().nullable(), unreadable: z.number() })

function fixture(mode: "enabled" | "disabled" | "omitted" = "enabled") {
  const store = new Store(nodeSqlite(":memory:"), now)
  const trace = new TraceJournal(store.db, { enabled: mode !== "disabled", now, transaction: (fn) => store.transaction(fn) })
  const runner = new Runner({
    store, now, model: { complete: async () => { throw new Error("Trace reads must not call the model.") } }, defaultModel: "synthetic-model",
    limits: { maxConcurrentTurns: 1, maxSteps: 1, turnTimeoutMs: 1_000, credentialRefreshMs: 1_000, contextCharBudget: 1_000 },
  })
  store.trace = trace
  const app = createApp({ store, runner, apiToken: token, ...(mode === "omitted" ? {} : { trace }) })
  return {
    app, store,
    read: (id: string, query: Record<string, string> = {}) => app.request(`/v1/sessions/${id}/trace?${new URLSearchParams(query)}`, { headers: { authorization: `Bearer ${token}` } }),
    [Symbol.dispose]: () => store.close(),
  }
}

function completeTurn(store: Store, sessionId: string, messageId: string) {
  store.admitTurn({ sessionId, messageId, prompt, model: null })
  store.setTurnStatus(sessionId, messageId, "running")
  store.setTurnStatus(sessionId, messageId, "completed")
}

async function successfulText(response: Response) {
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("Cache-Control"), "no-store")
  const text = await response.text()
  assert.ok(!text.includes(prompt))
  return text
}

async function unknownSession(response: Response) {
  assert.equal(response.status, 404)
  assert.deepEqual(await response.json(), { error: "unknown_session" })
}

test("a disabled or omitted journal makes the trace route unavailable", async () => {
  for (const mode of ["disabled", "omitted"] as const) {
    using f = fixture(mode)
    f.store.putSession(sessionA, {})
    completeTurn(f.store, sessionA, "synthetic-turn")
    const response = await f.read(sessionA)
    assert.equal(response.status, 404, mode)
    assert.deepEqual(await response.json(), { error: "trace_not_enabled" })
  }
})

test("the trace route requires the same bearer token as other session reads", async () => {
  using f = fixture()
  f.store.putSession(sessionA, {})
  for (const authorization of [undefined, "Bearer synthetic-incorrect"]) {
    const init = authorization ? { headers: { authorization } } : {}
    const session = await f.app.request(`/v1/sessions/${sessionA}`, init)
    const trace = await f.app.request(`/v1/sessions/${sessionA}/trace`, init)
    assert.equal(session.status, 401)
    assert.equal(trace.status, session.status)
    assert.deepEqual(await trace.json(), { error: "unauthorized" })
  }
})

test("trace reads require an exact owner match including for sessions with no owner", async () => {
  using f = fixture()
  f.store.putSession(sessionA, { owner: ownerA })
  f.store.putSession(sessionB, {})
  completeTurn(f.store, sessionA, "synthetic-owned")
  completeTurn(f.store, sessionB, "synthetic-unowned")
  await unknownSession(await f.read("hs_synthetic_missing", { expectedOwner: ownerA }))
  await unknownSession(await f.read(sessionA))
  await unknownSession(await f.read(sessionA, { expectedOwner: ownerB }))
  await unknownSession(await f.read(sessionB, { expectedOwner: ownerA }))
  const owned = eventsPage.parse(JSON.parse(await successfulText(await f.read(sessionA, { expectedOwner: ownerA }))))
  const unowned = eventsPage.parse(JSON.parse(await successfulText(await f.read(sessionB))))
  assert.deepEqual(owned.events.map((e) => e.sessionId), [sessionA, sessionA, sessionA])
  assert.deepEqual(unowned.events.map((e) => e.sessionId), [sessionB, sessionB, sessionB])
})

test("neither owner's trace contains the other session's identifiers", async () => {
  using f = fixture()
  const a = { session: sessionA, owner: ownerA, turn: "synthetic-turn-alpha" }
  const b = { session: sessionB, owner: ownerB, turn: "synthetic-turn-beta" }
  for (const { session, owner, turn } of [a, b]) {
    f.store.putSession(session, { owner })
    completeTurn(f.store, session, turn)
  }
  for (const [allowed, other] of [[a, b], [b, a]]) {
    await unknownSession(await f.read(other.session, { expectedOwner: allowed.owner }))
    const text = await successfulText(await f.read(allowed.session, { expectedOwner: allowed.owner }))
    const { events } = eventsPage.parse(JSON.parse(text))
    assert.equal(events.length, 3)
    for (const event of events) assert.deepEqual([event.sessionId, event.messageId], [allowed.session, allowed.turn])
    for (const id of [other.session, other.turn, other.owner]) assert.ok(!text.includes(id))
  }
})

test("filtered event pages advance by their returned cursor and summaries omit prompts", async (t) => {
  t.mock.method(Date, "now", now)
  using f = fixture()
  f.store.putSession(sessionA, { owner: ownerA })
  completeTurn(f.store, sessionA, "synthetic-first")
  completeTurn(f.store, sessionA, "synthetic-second")
  const query = { expectedOwner: ownerA, messageId: "synthetic-second", limit: "2" }
  const page = eventsPage.parse(JSON.parse(await successfulText(await f.read(sessionA, query))))
  assert.deepEqual(page.events.map((e) => [e.messageId, e.type]), [[query.messageId, "turn.admitted"], [query.messageId, "turn.started"]])
  assert.equal(page.nextAfter, page.events[1].seq)
  assert.equal(page.unreadable, 0)
  const last = eventsPage.parse(JSON.parse(await successfulText(await f.read(sessionA, { ...query, after: String(page.nextAfter) }))))
  assert.deepEqual(last.events.map((e) => [e.messageId, e.type]), [[query.messageId, "turn.ended"]])
  assert.equal(last.nextAfter, null)
  const summary = z.object({ version: z.literal(TRACE_SCHEMA_VERSION), summary: z.object({ turns: z.array(z.object({ sessionId: z.string(), messageId: z.string(), state: z.string() })) }) })
    .parse(JSON.parse(await successfulText(await f.read(sessionA, { expectedOwner: ownerA, view: "summary" }))))
  assert.deepEqual(summary.summary.turns, [
    { sessionId: sessionA, messageId: "synthetic-first", state: "ended" },
    { sessionId: sessionA, messageId: "synthetic-second", state: "ended" },
  ])
})

test("invalid trace queries return a bad request", async () => {
  using f = fixture()
  f.store.putSession(sessionA, {})
  for (const [key, value] of [["after", "-1"], ["limit", "0"], ["limit", "1001"], ["view", "synthetic-unknown"], ["expectedOwner", ""]]) {
    const response = await f.read(sessionA, { [key]: value })
    assert.equal(response.status, 400, `${key}=${value}`)
    assert.deepEqual(z.object({ error: z.string() }).parse(await response.json()), { error: "invalid_request" })
  }
})
