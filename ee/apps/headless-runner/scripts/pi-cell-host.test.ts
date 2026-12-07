import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { loadConfig } from "../src/config.js"
import { nodeSqlite } from "../src/node-sqlite.js"
import type { Engine, PiWake } from "../src/pi/contract.js"
import { createRuntime } from "../src/runtime.js"
import { Store } from "../src/store.js"
import { durableObjectPiStorageHost, PiCellStorageQueue, piTablePrefix } from "../src/worker/pi-host.js"

const ids = ["hs_Cell_example", "hs_cell_example", "hs_cell-example", "hs_cell_example_more"]

test("per-session prefixes are distinct SQLite identifiers, including under case folding", () => {
  const prefixes = ids.map(piTablePrefix)
  for (const [index, prefix] of prefixes.entries()) {
    assert.match(prefix, /^pi_[a-f0-9]+_$/)
    assert.ok(!prefixes.some((other, otherIndex) => otherIndex !== index && other.toLowerCase().startsWith(prefix.toLowerCase())))
  }
  assert.throws(() => piTablePrefix("hs_bad'identifier"), /invalid_session_id/)
})

test("destroy drops only the selected session's schema atomically, and wake values reach the host", async (t) => {
  const db = new DatabaseSync(":memory:")
  t.after(() => db.close())
  const [first, second] = ids.map(piTablePrefix)
  const similar = first.replaceAll("_", "x")
  db.exec(`CREATE TABLE ${first}entries (id INTEGER); CREATE INDEX ${first}idx ON ${first}entries(id);
    CREATE TABLE ${second}entries (id INTEGER); CREATE INDEX ${second}idx ON ${second}entries(id);
    CREATE TABLE ${similar}entries (id INTEGER); CREATE TABLE sessions (id TEXT)`)
  let failDrop = true
  const wakes: Array<{ id: string; wake: PiWake }> = []
  function transactionSync<T>(fn: () => T): T {
    db.exec("BEGIN")
    try {
      const result = fn()
      db.exec("COMMIT")
      return result
    } catch (error) {
      db.exec("ROLLBACK")
      throw error
    }
  }
  const host = durableObjectPiStorageHost({
    abort() { assert.fail("unexpected cell reset") },
    storage: {
      sql: { exec(query, ...bindings) {
        if (failDrop && query.startsWith("DROP TABLE")) throw new Error("test drop failure")
        const rows = db.prepare(query).all(...bindings.map(value => value instanceof ArrayBuffer ? new Uint8Array(value) : value))
          .map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => {
            if (typeof value === "bigint") throw new Error("unexpected bigint")
            return [key, value instanceof Uint8Array ? Uint8Array.from(value).buffer : value]
          })))
        const cursor = rows.values()
        return { toArray: () => rows, next: () => cursor.next() }
      } },
      transactionSync,
      async transaction() { throw new Error("test expected a synchronous transaction") },
    },
  }, (id, wake) => { wakes.push({ id, wake }) })
  const schema = () => db.prepare("SELECT name FROM sqlite_master ORDER BY name").all().map(({ name }) => name)
  const initial = schema()
  await assert.rejects(host.destroy(ids[0]), /test drop failure/)
  assert.deepEqual(schema(), initial)
  failDrop = false
  await host.destroy(ids[0])
  await host.destroy(ids[0])
  assert.deepEqual(schema(), initial.filter((name) => typeof name === "string" && !name.startsWith(first)))
  host.externalWake?.(ids[1], { active: false, at: 123 })
  assert.deepEqual(wakes, [{ id: ids[1], wake: { active: false, at: 123 } }])
})

test("Pi storage failure aborts the cell without including backend details", () => {
  const aborted: Array<string | undefined> = []
  const host = durableObjectPiStorageHost({
    abort(reason) { aborted.push(reason) },
    storage: {
      sql: { exec() { assert.fail("unexpected SQL") } },
      transactionSync() { assert.fail("unexpected transaction") },
      async transaction() { assert.fail("unexpected transaction") },
    },
  }, () => {})
  assert.ok(host.storageFailed)
  host.storageFailed(ids[0], new Error("backend diagnostic must not be exposed"))
  assert.deepEqual(aborted, ["headless_pi_storage_failed"])
})

test("the cell storage queue keeps alarm and cleanup operations outside failed transactions", async () => {
  const queue = new PiCellStorageQueue()
  const sequence: string[] = []
  const hold = Promise.withResolvers<void>()
  const transaction = queue.run(async () => {
    sequence.push("transaction open")
    await hold.promise
    sequence.push("rollback")
    throw new Error("rollback")
  })
  const rejected = assert.rejects(transaction, /rollback/)
  const alarm = queue.run(() => { sequence.push("arm alarm") })
  const cleanup = queue.run(() => { sequence.push("drop tables") })
  await Promise.resolve()
  assert.deepEqual(sequence, ["transaction open"])
  hold.resolve()
  await Promise.all([rejected, alarm, cleanup])
  assert.deepEqual(sequence, ["transaction open", "rollback", "arm alarm", "drop tables"])
})

test("the runtime uses the Pi wake job only when work has a time, and includes the engine in idle", async (t) => {
  const store = new Store(nodeSqlite(":memory:"))
  t.after(() => store.close())
  const config = loadConfig({
    HEADLESS_PI_ENGINE: "on", HEADLESS_API_TOKEN: "r".repeat(32), HEADLESS_FILES: "off",
    HEADLESS_MODEL_PROTOCOL: "openai", HEADLESS_MODEL_BASE_URL: "http://127.0.0.1:44599", HEADLESS_MODEL: "test-model",
    HEADLESS_DEN_API_URL: "http://127.0.0.1:44599", HEADLESS_DEN_CALLBACK_TOKEN: "c".repeat(32), HEADLESS_GRANT_KEY: "g".repeat(32),
  })
  let phase: "idle" | "parked" | "sleeping" | "active" = "idle"
  let wakes = 0
  let idleCalls = 0
  const engine: Engine = {
    owns: () => true, send: async () => ({ ok: false, error: "unknown_session" }), abort: async () => false,
    deleteSession: async () => {}, recover: async () => {}, shutdown: async () => {},
    nextWakeAt: () => phase === "sleeping" ? 200 : phase === "active" ? 100 : null,
    wake: async () => { wakes++; phase = "idle" },
    idle: async () => { idleCalls++ },
  }
  const runtime = await createRuntime(config, store, undefined, { createEngine: () => engine })
  store.putSession(ids[0], { title: "Idle", profile: "agent_chat", engine: "pi-durable" })
  await runtime.background.runDue()
  for (const empty of ["idle", "parked"] as const) {
    phase = empty
    assert.equal(runtime.background.nextAt(), null, empty)
    assert.equal(runtime.selfResume?.nextSweepAt() ?? null, null)
    assert.equal(runtime.runner.nextStepAt(), null)
    await runtime.background.runDue()
  }
  assert.equal(wakes, 0)
  phase = "sleeping"
  assert.equal(runtime.background.nextAt(), 200)
  phase = "active"
  assert.equal(runtime.background.nextAt(), 100)
  await runtime.background.runDue()
  assert.equal(runtime.background.nextAt(), null)
  assert.equal(wakes, 1)
  await runtime.idle()
  assert.equal(idleCalls, 1)
})
