import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import http from "node:http"
import { test, type Mock } from "node:test"
import {
  assertCountIdentities, assertKeys, captureDeliveryRows, exerciseRealTransport, isolateLoopback, loopback, registerDeliveryContract,
  watchReportingTimer, watchSdkSideEffects,
} from "../../den-api/test/sentry-delivery.test.js"

registerDeliveryContract("gateway")

test("Gateway's Hono transport and client flush preserve dispatch, network errors and SDK results", { timeout: 15_000 }, async (t) => {
  isolateLoopback(t)
  process.env.SENTRY_DSN = "http://0123456789abcdef0123456789abcdef@127.0.0.1:1/1"
  process.env.SENTRY_TRACES_SAMPLE_RATE = "0"
  process.env.SENTRY_LOG_LEVEL = "debug"
  process.env.RENDER_GIT_COMMIT = "0123456789ABCDEF0123456789ABCDEF01234567"
  const timer = watchReportingTimer(t, "/src/instrumentation.ts")
  let now = performance.now()
  t.mock.method(performance, "now", () => now)
  const advance = () => { now += 60_001 }
  const instrumentation = await import("../src/instrumentation.js")
  const sdk = await import("@sentry/hono/node")
  const client = sdk.getClient()
  assert.ok(client)
  assert.equal(await import("../src/instrumentation.js"), instrumentation)
  assert.equal(sdk.getClient(), client)
  const staleTick = timer()
  const rows = captureDeliveryRows(t)
  const checkSideEffects = watchSdkSideEffects(t, sdk, client)
  const { factory, options, makeEvent } = await exerciseRealTransport(t, client.getOptions().transport, rows, advance)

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
    assert.deepEqual([row.outcome, row.error_code, row.error_syscall, row.request_observed, row.content_encoding],
      ["transport_rejected", code, syscall, transport !== dns, transport === dns ? "unknown" : "none"])
  }
  assert.equal(lookups, 1)
  assert.doesNotMatch(JSON.stringify(rows), /127\.0\.0\.1|synthetic-dns|synthetic-refused|lookup failure/)
  checkSideEffects()

  const close = t.mock.method(client, "close")
  for (const result of [true, false, Object.freeze({ secret: "synthetic-rejected" })]) {
    const pending = Promise.withResolvers<boolean>()
    const flush: Mock<(timeout?: number) => PromiseLike<boolean>> = t.mock.method(client, "flush", () => pending.promise)
    const before = rows.length
    const operation = instrumentation.flushSentryForShutdown(123)
    assert.deepEqual(flush.mock.calls.map((call) => call.arguments), [[123]])
    await Promise.resolve()
    staleTick()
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
    assert.equal(rows.length, before + (result === true ? 2 : 1))
    if (result === true) {
      const window = rows[before]
      assertKeys(window, "window")
      assertCountIdentities(window)
      assert.deepEqual([window.partial, window.sends, window.observed_sends, window.transport_rejected, window.observed_rejected,
        window.gzip_sends, window.none_sends, window.other_sends, window.unknown_sends, window.not_dispatched],
        [true, 12, 8, 3, 2, 3, 4, 1, 0, 2])
    }
    assert.deepEqual(rows.at(-1), {
      event: "sentry_shutdown_flush", schema_version: 1, service: "gateway", revision: "0123456789abcdef0123456789abcdef01234567",
      sdk_call: "flush", timeout_ms: 123, result: result === true ? "drained" : result === false ? "not_drained" : "rejected",
      sdk_drained: typeof result === "boolean" ? result : null, duration_ms: 17,
    })
  }
  assert.equal(close.mock.callCount(), 0)
})

test("a blank DSN does not initialize the gateway client or time its original flush", () => {
  const child = spawnSync(process.execPath, ["--conditions=development", "--import", "tsx", "--input-type=module", "--eval", `
    import assert from "node:assert/strict"
    import { getClient, init } from "@sentry/node"
    const schedule = globalThis.setInterval
    let intervals = 0
    globalThis.setInterval = (...args) => { intervals++; return schedule(...args) }
    const instrumentation = await import("./src/instrumentation.ts")
    assert.equal(intervals, 0)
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

test("the real Gateway preload is singleton and its reporting interval does not retain a child process", () => {
  const setup = `
    import { resolve } from "node:path"
    import { pathToFileURL } from "node:url"
    const schedule = globalThis.setInterval
    globalThis.sentryFixtureTimers = []
    globalThis.setInterval = (tick, ms, ...args) => {
      const timer = schedule(tick, ms, ...args)
      const caller = new Error().stack.split("\\n")[2]
      if (caller.includes("/src/instrumentation.ts")) globalThis.sentryFixtureTimers.push({ timer, ms })
      return timer
    }
    globalThis.sentryFixturePreload = await import(pathToFileURL(resolve("src/instrumentation.ts")))
  `
  const child = spawnSync(process.execPath, ["--conditions=development", "--import", "tsx", "--import",
    `data:text/javascript,${encodeURIComponent(setup)}`, "--input-type=module", "--eval", `
    import assert from "node:assert/strict"
    import { getClient } from "@sentry/node"
    const client = getClient()
    assert.ok(client)
    assert.notEqual(client.getOptions().debug, true)
    assert.equal(globalThis.sentryFixturePreload, await import("./src/instrumentation.ts"))
    assert.equal(getClient(), client)
    assert.equal(globalThis.sentryFixtureTimers.length, 1)
    const [{ timer, ms }] = globalThis.sentryFixtureTimers
    assert.equal(ms, 60_000)
    assert.equal(timer.hasRef(), false)
  `], { cwd: new URL("../", import.meta.url), env: {
    SENTRY_DSN: "http://0123456789abcdef0123456789abcdef@127.0.0.1:1/1", SENTRY_TRACES_SAMPLE_RATE: "0",
  }, encoding: "utf8", timeout: 5000 })
  assert.equal(child.status, 0, child.error?.message ?? child.stderr)
})

test("a duplicate signal in an isolated Gateway fixture invokes no extra terminal SDK operation", () => {
  const child = spawnSync(process.execPath, ["--conditions=development", "--import", "tsx", "--input-type=module", "--eval", `
    import assert from "node:assert/strict"
    import http from "node:http"
    import { EventEmitter } from "node:events"
    import { getClient } from "@sentry/node"
    import { flushSentryForShutdown } from "./src/instrumentation.ts"
    import { installGracefulShutdown } from "./src/shutdown.ts"
    const nextFlush = Promise.withResolvers()
    const reached = Promise.withResolvers()
    const client = getClient()
    let calls = 0
    client.flush = (...args) => { calls++; assert.deepEqual(args, [2000]); reached.resolve(); return nextFlush.promise }
    client.close = () => assert.fail("no SDK close")
    const target = new EventEmitter()
    const exits = []
    const server = http.createServer()
    await new Promise((ready) => server.listen(0, "127.0.0.1", ready))
    const controller = installGracefulShutdown(server, {
      drainTimeoutMs: 100, afterDrainTimeoutMs: 4000, afterDrain: () => flushSentryForShutdown(2000),
      log() {}, processTarget: target, exit(code) { exits.push(code) },
    })
    target.emit("SIGTERM")
    await reached.promise
    target.emit("SIGINT")
    assert.deepEqual(exits, [1])
    assert.equal(calls, 1)
    nextFlush.resolve(true)
    await controller.shutdown("fixture")
    assert.equal(calls, 1)
    controller.dispose()
  `], { cwd: new URL("../", import.meta.url), env: {
    SENTRY_DSN: "http://0123456789abcdef0123456789abcdef@127.0.0.1:1/1", SENTRY_TRACES_SAMPLE_RATE: "0",
  }, encoding: "utf8", timeout: 5000 })
  assert.equal(child.status, 0, child.error?.message ?? child.stderr)
  const rows = child.stderr.split("\n").filter((line) => line.startsWith('{"event":"sentry_')).map((line) => JSON.parse(line))
  assert.equal(rows.length, 1)
  assertKeys(rows[0], "shutdown")
  assert.deepEqual([rows[0].event, rows[0].sdk_call, rows[0].result], ["sentry_shutdown_flush", "flush", "drained"])
})
