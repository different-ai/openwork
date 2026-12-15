import assert from "node:assert/strict"
import { once } from "node:events"
import test from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { supplementaryTextFoldingEnabled } from "@openwork-ee/den-db"
import { serveDenHttp } from "../src/http-server.js"
import { createSupplementaryTextStartup } from "../src/supplementary-text-startup.js"

type Options = Parameters<typeof createSupplementaryTextStartup>[0]

async function listen(probe: Options["probe"], options: Partial<Options> & { startBackgroundWork?: () => void } = {}) {
  const warnings: Record<string, unknown>[] = []
  const errors: Record<string, unknown>[] = []
  const info: Record<string, unknown>[] = []
  let workers = 0
  let requests = 0
  const startup = createSupplementaryTextStartup({
    ...options, probe, version: "fixture",
    logger: { info: (_, details) => info.push(details), warn: (_, details) => warnings.push(details), error: (_, details) => errors.push(details) },
    loadAuth: options.loadAuth ?? (async () => ({ auth: { $context: Promise.resolve() } })),
    loadRuntime: options.loadRuntime ?? (async () => ({
      fetch(request, bindings) {
        assert.equal(bindings.incoming.method, request.method)
        requests++
        return Response.json({ ok: true })
      },
      startBackgroundWork() {
        options.startBackgroundWork?.()
        workers++
      },
    })),
  })
  const server = serveDenHttp({ fetch: startup.fetch, port: 0, hostname: "127.0.0.1" }, () => void startup.start())
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  return {
    startup, warnings, errors, info,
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
  ["ER_TABLEACCESS_DENIED_ERROR", "access_denied", 1142],
] as const) {
  test(`${reason} reports terminal failure once and never admits traffic`, async () => {
    let attempts = 0
    const server = await listen(async () => {
      attempts++
      const failure = Object.assign(new Error("raw driver details"), { code, errno, sql: "raw SQL" })
      if (errno !== undefined) throw Object.assign(new Error("raw transport wrapper", { cause: failure }), { code: "ECONNREFUSED" })
      throw failure
    })
    try {
      assert.equal(await server.startup.start(), "failed")
      assert.equal(await server.startup.start(), "failed")
      await assertFenced(server)
      assert.equal(attempts, 1)
      assert.equal(server.errors.length, 1)
      assert.equal(server.errors[0]?.reason, reason)
      assert.equal(server.errors[0]?.errno, errno)
      assert.doesNotMatch(JSON.stringify(server.errors), /raw driver details|raw SQL/)
    } finally {
      await server.close()
    }
  })
}

test("one listener self-heals after the initial recovery warning without flooding logs", async () => {
  let recovered = false
  let attempts = 0
  const server = await listen(() => {
    attempts++
    if (!recovered) {
      const cause = Object.assign(new Error("private driver detail"), { code: "ER_SERVER_SHUTDOWN" })
      throw Object.assign(new Error("outer wrapper", { cause }), { code: "DB_ERROR" })
    }
    return Promise.resolve([])
  }, { recoveryWarningMs: 180 })
  try {
    await sleep(200)
    await assertFenced(server)
    assert.equal(server.errors.length, 1)
    assert.equal(server.warnings.length, 1)
    assert.equal(server.errors[0]?.errorCode, "ER_SERVER_SHUTDOWN")
    assert.doesNotMatch(JSON.stringify(server.errors), /private driver detail|outer wrapper/)
    recovered = true
    await server.startup.start()
    assert.ok(attempts >= 3)
    assert.equal(await server.status("/ready"), 200)
    assert.equal(server.workers(), 1)
  } finally {
    await server.close()
  }
})

test("a timed-out attempt cannot overwrite the accepted codec on the same listener", async () => {
  const { promise, resolve } = Promise.withResolvers<string[]>()
  let attempts = 0
  let firstSignal: AbortSignal | undefined
  const server = await listen(async (signal) => {
    if (++attempts !== 1) return []
    firstSignal = signal
    return promise
  }, { attemptTimeoutMs: 100 })
  try {
    await server.startup.start()
    assert.equal(attempts, 2)
    assert.ok(firstSignal?.aborted)
    assert.equal(server.warnings[0]?.reason, "timeout")
    assert.equal(await server.status("/ready"), 200)
    resolve(["config_object.description"])
    await promise
    assert.equal(await server.status("/ready"), 200)
    assert.equal(supplementaryTextFoldingEnabled(), false)
    assert.equal(server.workers(), 1)
  } finally {
    await server.close()
  }
})

test("a synchronous permanent probe error is fenced without an unhandled timer rejection", async () => {
  const server = await listen(() => { throw Object.assign(new Error("private error"), { code: "PRIVATE_SECRET_IN_CODE" }) })
  try {
    await server.startup.start()
    await assertFenced(server)
    assert.equal(server.errors[0]?.reason, "query_failed")
    assert.equal(server.errors[0]?.attempt, 1)
    assert.doesNotMatch(JSON.stringify(server.errors), /private error|PRIVATE_SECRET_IN_CODE/)
  } finally {
    await server.close()
  }
})

test("a wrapped invalid certificate is terminal even under a retryable transport code", async () => {
  const server = await listen(async () => {
    const cause = Object.assign(new Error("private certificate details"), { code: "CERT_HAS_EXPIRED" })
    throw Object.assign(new Error("private transport details", { cause }), { code: "ECONNREFUSED" })
  })
  try {
    assert.equal(await server.startup.start(), "failed")
    assert.equal(server.warnings.length, 0)
    assert.equal(server.errors.length, 1)
    assert.equal(server.errors[0]?.reason, "tls_verification_failed")
    assert.equal(server.errors[0]?.errorCode, "CERT_HAS_EXPIRED")
    assert.doesNotMatch(JSON.stringify(server.errors), /private .* details/)
    await assertFenced(server)
  } finally {
    await server.close()
  }
})

test("worker startup errors log safe metadata and keep the listener fenced", async () => {
  const server = await listen(async () => [], {
    startBackgroundWork() { throw Object.assign(new Error("private worker details"), { code: "WORKER_INIT_FAILED" }) },
  })
  try {
    await server.startup.start()
    await assertFenced(server)
    assert.equal(server.errors[0]?.phase, "workers")
    assert.doesNotMatch(JSON.stringify(server.errors), /private worker details|WORKER_INIT_FAILED/)
  } finally {
    await server.close()
  }
})

test("draining invalidates a still-pending startup", async () => {
  const { promise, resolve } = Promise.withResolvers<string[]>()
  const server = await listen(() => promise)
  try {
    await assertFenced(server)
    server.startup.invalidate()
    resolve(["config_object.description"])
    assert.equal(await server.startup.start(), "cancelled")
    await assertFenced(server)
    assert.equal(supplementaryTextFoldingEnabled(), false)
    assert.deepEqual(server.errors, [])
  } finally {
    await server.close()
  }
})


test("selects the codec before awaiting auth and activates only after auth succeeds", { timeout: 5_000 }, async () => {
  const auth = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<boolean>()
  const server = await listen(async () => ["config_object.description"], {
    async loadAuth() {
      return { auth: {
        get $context() {
          entered.resolve(supplementaryTextFoldingEnabled())
          return auth.promise
        },
      } }
    },
  })
  try {
    assert.equal(await Promise.race([entered.promise, server.startup.start()]), true)
    await assertFenced(server)
    auth.resolve()
    assert.equal(await server.startup.start(), "ready")
    assert.equal(await server.status("/ready"), 200)
    assert.equal(server.workers(), 1)
  } finally {
    await server.close()
  }
})

test("auth timeout stays terminal even if auth later rejects", async () => {
  const auth = Promise.withResolvers<void>()
  const server = await listen(async () => [], {
    loadAuth: async () => ({ auth: { $context: auth.promise } }),
    authContextTimeoutMs: 30,
  })
  try {
    assert.equal(await server.startup.start(), "failed")
    assert.equal(server.errors[0]?.phase, "auth")
    assert.equal(server.errors[0]?.reason, "timeout")
    const { phase_elapsed_ms: phaseElapsed, elapsed_ms: totalElapsed } = server.errors[0]
    assert.ok(typeof phaseElapsed === "number" && phaseElapsed >= 29)
    assert.ok(typeof totalElapsed === "number" && totalElapsed >= phaseElapsed)
    assert.equal(server.errors[0].auth_elapsed_ms, phaseElapsed)
    auth.reject(new Error("late private auth error"))
    await assertFenced(server)
    assert.equal(server.errors.length, 1)
  } finally {
    await server.close()
  }
})


test("slow module loads do not consume the auth context budget", { timeout: 5_000 }, async () => {
  const server = await listen(async () => [], {
    authContextTimeoutMs: 20,
    moduleLoadTimeoutMs: 2_000,
    async loadAuth() {
      await sleep(60)
      return { auth: { $context: Promise.resolve() } }
    },
    async loadRuntime() {
      await sleep(60)
      return { fetch: () => new Response(null), startBackgroundWork() {} }
    },
  })
  try {
    assert.equal(await server.startup.start(), "ready")
    const [{ elapsed_ms: total, storage_elapsed_ms: storage, auth_load_elapsed_ms: authLoad,
      auth_elapsed_ms: auth, application_elapsed_ms: application, workers_elapsed_ms: workers }] = server.info
    assert.ok(typeof authLoad === "number" && authLoad >= 59)
    assert.ok(typeof application === "number" && application >= 59)
    assert.ok(typeof total === "number" && total >= 118)
    assert.equal(typeof storage, "number")
    assert.equal(typeof auth, "number")
    assert.equal(typeof workers, "number")
    assert.deepEqual(server.errors, [])
  } finally {
    await server.close()
  }
})

test("terminal query diagnostics keep a standard MySQL code and errno but no driver details", async () => {
  const server = await listen(async () => {
    const cause = Object.assign(new Error("private database name"), { code: "ER_BAD_DB_ERROR", errno: 1049 })
    throw Object.assign(new Error("private driver details", { cause }), { code: "PRIVATE_SECRET_IN_CODE", errno: 5000 })
  })
  try {
    assert.equal(await server.startup.start(), "failed")
    assert.equal(server.errors[0]?.reason, "query_failed")
    assert.equal(server.errors[0]?.errorCode, "ER_BAD_DB_ERROR")
    assert.equal(server.errors[0]?.errno, 1049)
    assert.doesNotMatch(JSON.stringify(server.errors), /private database name|private driver details|PRIVATE_SECRET_IN_CODE/)
  } finally {
    await server.close()
  }
})
