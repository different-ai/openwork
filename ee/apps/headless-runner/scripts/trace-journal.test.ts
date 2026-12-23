import assert from "node:assert/strict"
import { mkdtempDisposableSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { z } from "zod"
import { nodeSqlite } from "../src/node-sqlite.js"
import type { SqlDriver } from "../src/sql.js"
import { Store } from "../src/store.js"
import { describeThrowable, traceCauseSchema, traceEventSchema, type TraceEventInput } from "../src/trace/events.js"
import { TraceJournal, type TraceJournalOptions } from "../src/trace/journal.js"

const sessionId = "hs_synthetic_journal"
const otherSession = "hs_synthetic_other"
const input: TraceEventInput = { sessionId, messageId: "synthetic-turn", kind: "message", type: "step.committed" }

function fixture(options: Partial<Pick<TraceJournalOptions, "enabled" | "limits" | "onError">> = {}, wrap = (db: SqlDriver) => db) {
  const temp = mkdtempDisposableSync(join(import.meta.dirname, ".trace-journal-"))
  const clock = { ms: 1_000 }
  const now = () => clock.ms
  const store = new Store(wrap(nodeSqlite(join(temp.path, "runner.sqlite"))), now)
  const trace = new TraceJournal(store.db, { enabled: true, ...options, transaction: (fn) => store.transaction(fn), now })
  store.trace = trace
  store.putSession(sessionId, {})
  return {
    clock, store, trace,
    [Symbol.dispose]() {
      try {
        store.close()
      } finally {
        temp.remove()
      }
    },
  }
}

const admit = (store: Store, messageId: string, fields: Partial<Pick<Parameters<Store["admitTurn"]>[0], "sessionId" | "kind" | "parent">> = {}) =>
  store.admitTurn({ sessionId, messageId, prompt: "Synthetic journal prompt.", model: null, ...fields })

test("disabled and unattached journals leave no trace rows", () => {
  using f = fixture({ enabled: false })
  assert.equal(f.trace.append(input), null)
  admit(f.store, "disabled")
  f.store.setTurnStatus(sessionId, "disabled", "running")
  f.store.trace = null
  admit(f.store, "unattached")
  f.store.setTurnStatus(sessionId, "unattached", "running")
  f.store.setTurnStatus(sessionId, "unattached", "completed")
  assert.deepEqual(f.store.db.prepare("SELECT seq FROM trace_events").all(), [])
})

test("each task status records its boundary, parent and outcome in journal order", () => {
  using f = fixture()
  const cases = [["completed", "ok", null], ["failed", "error", "synthetic_failure"], ["aborted", "cancelled", "synthetic_stop"], ["interrupted", null, "synthetic_pause"]] as const
  let previous = 0
  for (const [status, outcome, code] of cases) {
    const messageId = `synthetic-${status}.t1`
    const parent = `synthetic-${status}`
    admit(f.store, messageId, { kind: "task", parent })
    f.clock.ms += 1
    f.store.setTurnStatus(sessionId, messageId, "running")
    f.clock.ms += 1
    f.store.setTurnStatus(sessionId, messageId, status, code)
    const { events, unreadable } = f.trace.list(sessionId, { messageId })
    assert.equal(unreadable, 0)
    assert.deepEqual(events.map((e) => [e.type, e.data.status, e.outcome]), [
      ["turn.admitted", "queued", null], ["turn.started", "running", null], ["turn.ended", status, outcome],
    ])
    assert.equal(events[2].data.errorCode, code ?? undefined)
    for (const event of events) {
      assert.deepEqual(traceEventSchema.parse(event), event)
      assert.deepEqual([event.kind, event.parentMessageId, event.sessionId, event.messageId], ["task", parent, sessionId, messageId])
      assert.ok(event.seq > previous)
      previous = event.seq
    }
  }
})

test("a rolled back status change leaves neither the status nor its trace event", () => {
  using f = fixture()
  admit(f.store, input.messageId)
  const status = () => f.store.getTurn(sessionId, input.messageId)?.status
  const types = () => f.trace.list(sessionId).events.map((event) => event.type)
  assert.throws(() => f.store.transaction(() => {
    f.store.setTurnStatus(sessionId, input.messageId, "running")
    assert.equal(status(), "running")
    assert.deepEqual(types(), ["turn.admitted", "turn.started"])
    throw new Error("synthetic_rollback")
  }), /synthetic_rollback/)
  assert.equal(status(), "queued")
  assert.deepEqual(types(), ["turn.admitted"])
  f.store.setTurnStatus(sessionId, input.messageId, "running")
  assert.equal(status(), "running")
  assert.deepEqual(types(), ["turn.admitted", "turn.started"])
})

test("a trace write failure notifies the observer but does not roll back the status", () => {
  const failure = new Error("synthetic_storage_failure")
  const errors: Array<[string, unknown]> = []
  let fail = false
  using f = fixture({ onError: (operation, error) => errors.push([operation, error]) }, (db) => ({
    ...db,
    prepare(sql) {
      if (fail && /trace_events/i.test(sql)) throw failure
      return db.prepare(sql)
    },
  }))
  admit(f.store, input.messageId)
  fail = true
  assert.equal(f.trace.append(input), null)
  assert.equal(f.trace.failures, 1)
  f.store.setTurnStatus(sessionId, input.messageId, "running")
  assert.equal(f.store.getTurn(sessionId, input.messageId)?.status, "running")
  assert.equal(f.trace.failures, 2)
  assert.deepEqual(errors, [["append", failure], ["append", failure]])
  fail = false
  assert.deepEqual(f.trace.list(sessionId).events.map((e) => e.type), ["turn.admitted"])
})

test("only allowlisted data and plain optional identifiers reach the stored body", () => {
  using f = fixture()
  const secret = "sk-synthetic-not-a-key-0000"
  const tooLong = "synthetic-too-long-".repeat(10)
  const seq = f.trace.append({ ...input, callId: "synthetic/call", parentMessageId: "synthetic parent", data: {
    prompt: secret, inputBytes: "synthetic-wrong-type", reason: tooLong, tool: "synthetic tool", readOnly: false, textChars: 0,
  } })
  assert.ok(seq !== null)
  const { body } = z.object({ body: z.string() }).parse(f.store.db.prepare("SELECT body FROM trace_events WHERE session_id = ? AND seq = ?").get(sessionId, seq))
  for (const canary of [secret, "synthetic-too-long-", "synthetic-wrong-type", "synthetic tool", "synthetic/call", "synthetic parent"]) {
    assert.ok(!body.includes(canary))
  }
  const stored = traceEventSchema.parse(JSON.parse(body))
  assert.deepEqual(stored.data, { readOnly: false, textChars: 0 })
  assert.equal(stored.callId, null)
  assert.equal(stored.parentMessageId, null)
})

test("a capped turn records truncation once and still records its ending", () => {
  using f = fixture({ limits: { maxEventsPerTurn: 5 } })
  for (let i = 0; i < 9; i++) f.trace.append(input)
  assert.equal(f.trace.append({ ...input, type: "tool.dispatched" }), null)
  assert.notEqual(f.trace.append({ ...input, type: "turn.ended", outcome: "ok" }), null)
  assert.deepEqual(f.trace.list(sessionId).events.map((e) => e.type), [
    "step.committed", "step.committed", "step.committed", "step.committed", "trace.truncated", "turn.ended",
  ])
})

test("a session evicts its oldest events and never reuses a sequence after pruning", () => {
  using f = fixture({ limits: { maxEventsPerSession: 10, retentionMs: 50 } })
  for (let seq = 1; seq <= 13; seq++) assert.equal(f.trace.append(input), seq)
  assert.deepEqual(f.trace.list(sessionId).events.map((e) => e.seq), [4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
  f.clock.ms += 51
  assert.equal(f.trace.prune(), 10)
  assert.deepEqual(f.trace.list(sessionId).events, [])
  assert.equal(f.trace.append(input), 14)
})

test("explicit pruning and the six hour append sweep keep unexpired events", () => {
  const sixHours = 6 * 3_600_000
  using f = fixture({ limits: { retentionMs: sixHours } })
  const start = f.clock.ms
  const sequences = () => f.trace.list(sessionId).events.map((e) => e.seq)
  f.trace.append(input)
  f.clock.ms += 10
  f.trace.append(input)
  f.clock.ms = start + sixHours + 1
  assert.equal(f.trace.prune(), 1)
  assert.deepEqual(sequences(), [2])
  f.trace.append(input)
  f.clock.ms += sixHours - 1
  f.trace.append(input)
  assert.deepEqual(sequences(), [2, 3, 4], "no sweep before six hours")
  f.clock.ms += 1
  f.trace.append(input)
  assert.deepEqual(sequences(), [3, 4, 5], "the newest rows and the exact retention boundary survive")
})

test("journal pages and message filters stay inside the selected session", () => {
  using f = fixture()
  f.store.putSession(otherSession, {})
  for (const messageId of ["synthetic-a", "synthetic-b", "synthetic-a", "synthetic-a"]) {
    f.trace.append({ ...input, messageId })
    f.trace.append({ ...input, sessionId: otherSession, messageId })
  }
  const first = f.trace.list(sessionId, { messageId: "synthetic-a", limit: 2 })
  assert.deepEqual(first.events.map((e) => [e.seq, e.sessionId, e.messageId]), [[1, sessionId, "synthetic-a"], [3, sessionId, "synthetic-a"]])
  assert.equal(first.nextAfterSeq, 3)
  const next = f.trace.list(sessionId, { afterSeq: first.nextAfterSeq, messageId: "synthetic-a", limit: 2 })
  assert.deepEqual(next.events.map((e) => [e.seq, e.sessionId, e.messageId]), [[4, sessionId, "synthetic-a"]])
  assert.equal(next.nextAfterSeq, null)
  assert.deepEqual(f.trace.list(sessionId).events.map((e) => e.sessionId), Array(4).fill(sessionId))
})

test("an oversized journal page is clamped to one thousand events", () => {
  using f = fixture({ limits: { maxEventsPerTurn: 2_000 } })
  f.store.transaction(() => {
    for (let i = 0; i < 1_001; i++) f.trace.append(input)
  })
  const page = f.trace.list(sessionId, { limit: 2_000 })
  assert.equal(page.events.length, 1_000)
  assert.equal(page.nextAfterSeq, 1_000)
  assert.deepEqual(f.trace.list(sessionId, { afterSeq: page.nextAfterSeq }).events.map((e) => e.seq), [1_001])
})

test("an unreadable row is counted and skipped without hiding the next page", () => {
  using f = fixture()
  f.trace.append(input)
  f.trace.append(input)
  f.store.db.prepare("UPDATE trace_events SET body = ? WHERE session_id = ? AND seq = 1").run("{synthetic-bad-json", sessionId)
  const all = f.trace.list(sessionId)
  assert.equal(all.unreadable, 1)
  assert.deepEqual(all.events.map((e) => e.seq), [2])
  const first = f.trace.list(sessionId, { limit: 1 })
  assert.equal(first.unreadable, 1)
  assert.deepEqual(first.events, [])
  assert.equal(first.nextAfterSeq, 1, "more rows remain after the unreadable row")
  assert.deepEqual(f.trace.list(sessionId, { afterSeq: first.nextAfterSeq }).events.map((e) => e.seq), [2])
})

test("deleting a turn removes its task and report traces and deleting a session removes its cursor", () => {
  using f = fixture()
  f.store.putSession(otherSession, {})
  for (const id of [sessionId, otherSession]) {
    admit(f.store, "root", { sessionId: id })
    admit(f.store, "root.t1", { sessionId: id, kind: "task", parent: "root" })
    admit(f.store, "root.t1.r", { sessionId: id, kind: "report", parent: "root.t1" })
    admit(f.store, "kept", { sessionId: id })
    for (const messageId of ["root", "root.t1", "root.t1.r", "kept"]) f.store.setTurnStatus(id, messageId, "completed")
  }
  const before = f.trace.list(sessionId).events
  const other = f.trace.list(otherSession)
  const cursors = () => f.store.db.prepare("SELECT session_id FROM trace_cursors ORDER BY session_id").all().map((row) => z.object({ session_id: z.string() }).parse(row).session_id)
  assert.equal(before.length, 8)
  assert.equal(other.events.length, 8)
  assert.deepEqual(cursors(), [sessionId, otherSession])
  f.store.trace = null
  assert.deepEqual(f.store.deleteTurns(sessionId, "root")?.sort(), ["root", "root.t1", "root.t1.r"])
  assert.deepEqual(f.trace.list(sessionId).events, before.filter((e) => e.messageId === "kept"))
  assert.equal(f.store.deleteSession(sessionId), true)
  assert.deepEqual(f.trace.list(sessionId).events, [])
  assert.deepEqual(cursors(), [otherSession])
  assert.deepEqual(f.trace.list(otherSession), other)
})

test("throwable descriptions keep codes, count prose, shorten frames and stop after two causes", () => {
  const secret = "sk-synthetic-not-a-key-0000"
  const message = `Synthetic failure with ${secret}.`
  const nested = new Error("synthetic_outer", { cause: new Error("synthetic_middle", { cause: new Error("synthetic_deep") }) })
  const error = Object.assign(new Error(message, { cause: nested }), { code: "synthetic_code" })
  error.stack = `Error: ${message}\n    at syntheticFn (/synthetic/tree/synthetic.js:31:9)\n    at /synthetic/second.js:12:2`
  const described = traceCauseSchema.parse(describeThrowable(error))
  assert.equal(described.message, null)
  assert.equal(described.messageChars, message.length)
  assert.equal(described.code, "synthetic_code")
  assert.deepEqual(described.frames, ["syntheticFn synthetic.js:31", "second.js:12"])
  assert.equal(described.cause?.message, "synthetic_outer")
  assert.equal(described.cause?.cause?.message, "synthetic_middle")
  assert.equal(described.cause?.cause?.cause, null)
  assert.ok(!JSON.stringify(described).includes(secret))
  assert.deepEqual(describeThrowable(error, { scoped: true }), {
    kind: "error", valueType: "object", messageChars: message.length, name: null, code: null, message: null, frames: [], cause: null,
  })
})

test("non Error throws and unreadable properties are described without throwing", () => {
  for (const [value, type, message, chars] of [["synthetic_code", "string", "synthetic_code", 14], [42, "number", null, 0], [undefined, "undefined", null, 0], [null, "null", null, 0]] as const) {
    const result = traceCauseSchema.parse(describeThrowable(value))
    assert.deepEqual([result.kind, result.valueType, result.message, result.messageChars], ["non_error", type, message, chars])
  }
  const secret = "sk-synthetic-not-a-key-0000"
  const record = { code: "synthetic_code", message: `Synthetic object with ${secret}.` }
  const object = describeThrowable(record)
  assert.deepEqual([object.kind, object.valueType, object.code, object.message, object.messageChars], ["non_error", "object", record.code, null, record.message.length])
  assert.ok(!JSON.stringify(object).includes(secret))
  const unreadable = describeThrowable({ get message() { throw new Error("synthetic_getter") } })
  assert.equal(traceCauseSchema.parse(unreadable).kind, "non_error")
})
