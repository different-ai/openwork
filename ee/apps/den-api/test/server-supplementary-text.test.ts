import assert from "node:assert/strict"
import { once } from "node:events"
import test from "node:test"
import { supplementaryTextFoldingEnabled } from "@openwork-ee/den-db"
import { serveDenHttp } from "../src/http-server.js"
import { createSupplementaryTextStartup } from "../src/supplementary-text-startup.js"

type Options = Parameters<typeof createSupplementaryTextStartup>[0]

async function listen(probe: Options["probe"], budgetMs?: number) {
  const warnings: Record<string, unknown>[] = []
  const errors: Record<string, unknown>[] = []
  let workers = 0
  let requests = 0
  const startup = createSupplementaryTextStartup({
    probe, budgetMs, version: "fixture",
    logger: { info() {}, warn: (_, details) => warnings.push(details), error: (_, details) => errors.push(details) },
    fetch(request, bindings) {
      assert.equal(bindings.incoming.method, request.method)
      requests++
      return Response.json({ ok: true })
    },
    startBackgroundWork() { workers++ },
  })
  const server = serveDenHttp({ fetch: startup.fetch, port: 0, hostname: "127.0.0.1" }, () => void startup.start())
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  return {
    startup, warnings, errors,
    workers: () => workers,
    requests: () => requests,
    async status(path: string, method = "GET") {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method })
      await response.arrayBuffer()
      return response.status
    },
    async close() {
      startup.invalidate()
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    },
  }
}

async function assertFenced(server: Awaited<ReturnType<typeof listen>>) {
  assert.equal(await server.status("/health"), 200)
  assert.equal(await server.status("/health", "HEAD"), 200)
  assert.equal(await server.status("/ready"), 503)
  assert.equal(await server.status("/v1/config-objects", "POST"), 503)
  assert.equal(server.workers(), 0)
  assert.equal(server.requests(), 0)
}

for (const code of [
  "ECONNREFUSED", "ER_SERVER_SHUTDOWN", "ER_LOCK_WAIT_TIMEOUT", "ER_LOCK_DEADLOCK",
  "PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR", "PROTOCOL_CONNECTION_LOST", "ECONNABORTED",
]) {
  test(`the real listener stays live and fenced while startup retries ${code}`, async () => {
    const { promise, resolve } = Promise.withResolvers<string[]>()
    let attempts = 0
    const server = await listen(async () => {
      if (++attempts === 1) throw Object.assign(new Error("raw driver details"), { code })
      return promise
    })
    try {
      await assertFenced(server)
      resolve(["config_object.description"])
      await server.startup.start()
      assert.equal(attempts, 2)
      assert.equal(server.workers(), 1)
      assert.ok(supplementaryTextFoldingEnabled())
      assert.equal(await server.status("/ready"), 200)
      assert.equal(await server.status("/v1/config-objects", "POST"), 200)
      assert.deepEqual(server.errors, [])
      assert.equal(server.warnings[0]?.errorCode, code)
      assert.deepEqual(server.warnings[1]?.columns, ["config_object.description"])
    } finally {
      await server.close()
    }
  })
}

for (const [code, reason, errno] of [
  ["SUPPLEMENTARY_TEXT_REPAIR_INCOMPLETE", "repair_incomplete", undefined],
  ["SUPPLEMENTARY_TEXT_REPAIR_STATE_UNKNOWN", "repair_state_unknown", undefined],
  ["SUPPLEMENTARY_TEXT_METADATA_INCOMPLETE", "metadata_incomplete", undefined],
  ["ER_TABLEACCESS_DENIED_ERROR", "query_failed", 1142],
] as const) {
  test(`${reason} never retries or admits traffic`, async () => {
    let attempts = 0
    const server = await listen(async () => {
      attempts++
      throw Object.assign(new Error("raw driver details"), { code, errno, sql: "raw SQL" })
    })
    try {
      await server.startup.start()
      await assertFenced(server)
      assert.equal(attempts, 1)
      assert.equal(server.errors[0]?.reason, reason)
      assert.equal(server.errors[0]?.errno, errno)
      assert.doesNotMatch(JSON.stringify(server.errors), /raw driver details|raw SQL/)
    } finally {
      await server.close()
    }
  })
}

test("a stalled generation cannot overwrite the codec state of an accepted generation", async () => {
  const { promise, resolve } = Promise.withResolvers<string[]>()
  let attempts = 0
  const stalled = await listen(() => { attempts++; return promise }, 20)
  try {
    await stalled.startup.start()
    await assertFenced(stalled)
    assert.equal(stalled.errors[0]?.reason, "timeout")
    assert.equal(attempts, 1)
    const healthy = await listen(async () => [])
    try {
      await healthy.startup.start()
      assert.equal(await healthy.status("/ready"), 200)
      resolve(["config_object.description"])
      await promise
      await assertFenced(stalled)
      assert.equal(supplementaryTextFoldingEnabled(), false)
      assert.equal(healthy.workers(), 1)
    } finally {
      await healthy.close()
    }
  } finally {
    await stalled.close()
  }
})

test("draining invalidates a still-pending startup", async () => {
  const { promise, resolve } = Promise.withResolvers<string[]>()
  const server = await listen(() => promise)
  try {
    await assertFenced(server)
    server.startup.invalidate()
    resolve(["config_object.description"])
    await server.startup.start()
    await assertFenced(server)
    assert.equal(supplementaryTextFoldingEnabled(), false)
    assert.deepEqual(server.errors, [])
  } finally {
    await server.close()
  }
})
