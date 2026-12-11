import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { initializeSupplementaryTextStorage } from "../src/supplementary-text-startup.js"

const failureMessage = "could not check database character sets; refusing to start"

function captureLogs() {
  const warnings: unknown[] = []
  const errors: unknown[] = []
  return {
    warnings, errors,
    warn: (...args: unknown[]) => { warnings.push(args) },
    error: (...args: unknown[]) => { errors.push(args) },
  }
}

test("the entrypoint awaits storage configuration before starting workers or serving", () => {
  const source = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8")
  const gate = source.indexOf("\nawait initializeSupplementaryTextStorage(() => configureSupplementaryTextStorage(client), appLogger)")
  assert.ok(gate !== -1)
  assert.doesNotMatch(source.slice(0, gate), /(?:=|^)\s*(?:start\w+|serveDenHttp)\(/m)
  assert.match(source.slice(gate), /startSlackAssistantWorker\(\)[\s\S]*serveDenHttp\(/)
})

test("storage startup stays pending until the probe settles and warns about folding", async () => {
  const { promise, resolve } = Promise.withResolvers<string[]>()
  const logs = captureLogs()
  let ready = false
  const boot = initializeSupplementaryTextStorage(() => promise, logs).then(() => { ready = true })
  await Promise.resolve()
  assert.equal(ready, false)
  resolve(["config_object.description"])
  await boot
  assert.equal(ready, true)
  assert.equal(logs.warnings.length, 1)
  assert.deepEqual(logs.errors, [])
})

test("storage startup retries a connection refusal", async () => {
  const logs = captureLogs()
  let attempts = 0
  await initializeSupplementaryTextStorage(async () => {
    if (++attempts === 1) throw Object.assign(new Error("raw driver details"), { code: "ECONNREFUSED" })
    return []
  }, logs)
  assert.equal(attempts, 2)
  assert.deepEqual(logs.errors, [])
})

test("a connection refusal with no retry time left reports db_unreachable without raw details", async () => {
  const logs = captureLogs()
  const failure = Object.assign(new Error("raw driver details"), { code: "ECONNREFUSED", errno: -61 })
  await assert.rejects(initializeSupplementaryTextStorage(async () => { throw failure }, logs, 10), { message: /\(db_unreachable\)/ })
  assert.deepEqual(logs.errors, [[failureMessage, { component: "server", reason: "db_unreachable", errorCode: "ECONNREFUSED", errno: -61 }]])
})

test("an unfinished repair fails immediately without retrying", async () => {
  const logs = captureLogs()
  let attempts = 0
  await assert.rejects(initializeSupplementaryTextStorage(async () => {
    attempts++
    throw Object.assign(new Error("raw repair details"), { code: "SUPPLEMENTARY_TEXT_REPAIR_INCOMPLETE" })
  }, logs), { message: /\(repair_incomplete\)/ })
  assert.equal(attempts, 1)
  assert.deepEqual(logs.errors, [[failureMessage, { component: "server", reason: "repair_incomplete" }]])
})

test("nontransient errors log safe metadata only and do not retry", async () => {
  const logs = captureLogs()
  const errors = [
    Object.assign(new Error("raw driver details"), { code: "ER_TABLEACCESS_DENIED_ERROR", errno: 1142, sql: "raw SQL" }),
    Object.assign(new Error("raw driver details"), { code: "private driver data", errno: "not an errno" }),
  ]
  for (const error of errors) {
    let attempts = 0
    await assert.rejects(initializeSupplementaryTextStorage(async () => { attempts++; throw error }, logs), { message: /\(query_failed\)/ })
    assert.equal(attempts, 1)
  }
  assert.deepEqual(logs.errors, [
    [failureMessage, { component: "server", reason: "query_failed", errorCode: "ER_TABLEACCESS_DENIED_ERROR", errno: 1142 }],
    [failureMessage, { component: "server", reason: "query_failed" }],
  ])
})

test("a stalled probe times out and cannot authorize startup even if it later succeeds", async () => {
  const logs = captureLogs()
  const { promise, resolve } = Promise.withResolvers<string[]>()
  await assert.rejects(initializeSupplementaryTextStorage(() => promise, logs, 10), { message: /\(timeout\)/ })
  resolve(["config_object.description"])
  await promise
  assert.deepEqual(logs.warnings, [])
  assert.deepEqual(logs.errors, [[failureMessage, { component: "server", reason: "timeout" }]])
})
