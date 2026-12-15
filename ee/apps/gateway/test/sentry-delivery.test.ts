import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import http from "node:http"
import { test, type Mock } from "node:test"
import {
  assertKeys, captureDeliveryRows, exerciseRealTransport, isolateLoopback, loopback, registerDeliveryContract,
  watchSdkSideEffects,
} from "../../den-api/test/sentry-delivery.test.js"

registerDeliveryContract("gateway")

test("Gateway's Hono transport and client flush preserve dispatch, network errors and SDK results", { timeout: 15_000 }, async (t) => {
  isolateLoopback(t)
  process.env.SENTRY_DSN = "http://0123456789abcdef0123456789abcdef@127.0.0.1:1/1"
  process.env.SENTRY_TRACES_SAMPLE_RATE = "0"
  process.env.SENTRY_LOG_LEVEL = "debug"
  process.env.RENDER_GIT_COMMIT = "0123456789ABCDEF0123456789ABCDEF01234567"
  const instrumentation = await import("../src/instrumentation.js")
  const sdk = await import("@sentry/hono/node")
  const client = sdk.getClient()
  assert.ok(client)
  assert.equal(await import("../src/instrumentation.js"), instrumentation)
  assert.equal(sdk.getClient(), client)
  const rows = captureDeliveryRows(t)
  const checkSideEffects = watchSdkSideEffects(t, sdk, client)
  const { factory, options, makeEvent } = await exerciseRealTransport(t, client.getOptions().transport, rows)

  const stopped = http.createServer()
  stopped.listen(0, "127.0.0.1")
  await once(stopped, "listening")
  const address = stopped.address()
  const closed = once(stopped, "close")
  stopped.close()
  await closed
  assert.ok(address && typeof address !== "string")
  const refused = factory({ ...options, url: `http://127.0.0.1:${address.port}/synthetic-refused` })
  const reset = factory({ ...options, url: await loopback(t, (request) => request.socket.destroy()) })
  const hostname = "synthetic-dns.invalid"
  const dnsError = Object.assign(new Error("synthetic lookup failure"), { code: "ENOTFOUND", syscall: "getaddrinfo", hostname })
  let lookups = 0
  const dns = factory({ ...options, url: `http://${hostname}/synthetic-dns`, httpModule: {
    request(opts, callback) {
      assert.ok(typeof opts === "object" && !(opts instanceof URL))
      return http.request({ ...opts, family: 4, lookup(host, _options, done) {
        assert.equal(host, hostname)
        lookups++
        done(dnsError, "", 4)
      } }, callback)
    },
  } })
  for (const [transport, code, syscall] of [
    [refused, "ECONNREFUSED", "connect"], [reset, "ECONNRESET", "none"], [dns, "ENOTFOUND", "getaddrinfo"],
  ] as const) {
    await assert.rejects(Promise.resolve(transport.send(makeEvent("synthetic"))), (reason: unknown) => {
      assert.equal(Object.getOwnPropertyDescriptor(reason, "code")?.value, code)
      assert.equal(Object.getOwnPropertyDescriptor(reason, "syscall")?.value, syscall === "none" ? undefined : syscall)
      if (transport === dns) assert.equal(reason, dnsError)
      return true
    })
    const row = rows.at(-1)!
    assertKeys(row, "send")
    assert.deepEqual([row.outcome, row.error_code, row.error_syscall, row.payload_size_bucket],
      ["transport_rejected", code, syscall, transport === dns ? "unknown" : "<=32KiB"])
  }
  assert.equal(lookups, 1)
  assert.doesNotMatch(JSON.stringify(rows), /127\.0\.0\.1|synthetic-dns|synthetic-refused|lookup failure/)
  checkSideEffects()

  const close = t.mock.method(client, "close")
  let now = performance.now()
  t.mock.method(performance, "now", () => now)
  for (const result of [true, false, Object.freeze({ secret: "synthetic-rejected" })]) {
    const pending = Promise.withResolvers<boolean>()
    const flush: Mock<(timeout?: number) => PromiseLike<boolean>> = t.mock.method(client, "flush", () => pending.promise)
    const before = rows.length
    const operation = instrumentation.flushSentryForShutdown(123)
    assert.deepEqual(flush.mock.calls.map((call) => call.arguments), [[123]])
    await Promise.resolve()
    assert.equal(rows.length, before)
    now += 17.5
    if (typeof result === "boolean") {
      pending.resolve(result)
      assert.equal(await operation, result)
    } else {
      pending.reject(result)
      await assert.rejects(operation, (reason) => reason === result)
    }
    flush.mock.restore()
    assert.equal(rows.length, before + 2)
    assertKeys(rows[before], "window")
    assert.equal(rows[before].sends, result === true ? 12 : 0)
    if (result === true) {
      const window = rows[before]
      assert.deepEqual([window.gt32k_sends, window.le32k_sends, window.unknown_size_sends, window.le32k_rejected], [3, 4, 5, 2])
    }
    assert.deepEqual(rows[before + 1], {
      event: "sentry_shutdown_flush", service: "gateway", revision: "0123456789ab", sdk_call: "flush", timeout_ms: 123,
      result: result === true ? "complete" : result === false ? "incomplete" : "rejected", duration_ms: 17,
    })
  }
  assert.equal(close.mock.callCount(), 0)
})

test("a blank DSN does not initialize the gateway client or time its original flush", () => {
  const child = spawnSync(process.execPath, ["--conditions=development", "--import", "tsx", "--input-type=module", "--eval", `
    import assert from "node:assert/strict"
    import { getClient, init } from "@sentry/node"
    const instrumentation = await import("./src/instrumentation.ts")
    assert.equal(instrumentation.isSentryEnabled, false)
    assert.equal(getClient(), undefined)
    init({ defaultIntegrations: false, skipOpenTelemetrySetup: true })
    const client = getClient()
    let calls = 0
    let reads = 0
    const now = performance.now.bind(performance)
    Object.defineProperty(performance, "now", { value() { reads++; return now() } })
    client.flush = async (...args) => { calls++; assert.deepEqual(args, [42]); return false }
    assert.equal(await instrumentation.flushSentryForShutdown(42), false)
    assert.equal(calls, 1)
    assert.equal(reads, 0)
  `], { cwd: new URL("../", import.meta.url), env: { SENTRY_DSN: " " }, encoding: "utf8", timeout: 10_000 })
  assert.equal(child.status, 0, child.error?.message ?? child.stderr)
  assert.doesNotMatch(child.stderr, /sentry_(transport|shutdown)_/)
})

test("gateway preloads one instrumentation URL and preserves queue, database and flush order", () => {
  const instrumentation = readFileSync(new URL("../src/instrumentation.ts", import.meta.url), "utf8")
  const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8")
  const manifest = readFileSync(new URL("../package.json", import.meta.url), "utf8")
  assert.ok(instrumentation.startsWith('import "./load-env.js"'))
  assert.ok(server.startsWith('import { flushSentryForShutdown } from "./instrumentation.js"'))
  assert.equal(JSON.parse(manifest).scripts.start, "node --import ./dist/instrumentation.js dist/server.js")
  assert.match(server, /afterDrainTimeoutMs: 4_000,\s+async afterDrain\(\) \{\s+await waitForQueueIdle\([^\n]+\)\s+await closeUsageWriteDatabase\(\)\s+await flushSentryForShutdown\(2_000\)/)
})
