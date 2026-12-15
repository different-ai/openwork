import assert from "node:assert/strict"
import fs from "node:fs"
import { spawnSync } from "node:child_process"
import { syncBuiltinESMExports } from "node:module"
import http from "node:http"
import { once } from "node:events"
import { test, type TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import type { makeNodeTransport } from "@sentry/hono/node"
import { createSentryDelivery, createSentryDetailLimiter, observeSentryRequest, sentryTransportProtocol } from "@openwork-ee/utils/observability"

type Service = "den-api" | "gateway"
type Row = Record<string, unknown>
type FixtureOptions = Parameters<typeof makeNodeTransport>[0]
type FixtureEnvelope = [Record<string, never>, [[{ type: "event" | "client_report" | "trace_metric" }, string | Uint8Array]]]

function fixtureFactory<E>(factory: (options: FixtureOptions) => { send(envelope: E): PromiseLike<{ statusCode?: number }>; flush(timeout?: number): PromiseLike<boolean> }) {
  return (options: FixtureOptions) => {
    const transport = factory(options)
    return { send: (envelope: FixtureEnvelope) => transport.send(envelope as unknown as E), flush: (...args: [timeout?: number]) => transport.flush(...args) }
  }
}
const revision = "0123456789ABCDEF0123456789ABCDEF01234567"
const baseKeys = ["event", "schema_version", "service", "revision"]
const sendKeys = [...baseKeys, "outcome", "status_class", "request_observed", "content_encoding", "envelope_categories",
  "error_code", "error_syscall", "duration_ms", "shutting_down"]
const windowKeys = [...baseKeys, "window_start_unix_ms", "window_end_unix_ms", "window_ms", "partial", "sends", "http_2xx",
  "http_error", "transport_rejected", "not_dispatched", "missing_status", "http_413", "http_429", "http_5xx",
  "observed_sends", "observed_rejected", "gzip_sends", "gzip_rejected", "none_sends", "none_rejected", "other_sends",
  "other_rejected", "unknown_sends", "unknown_rejected", "metric_gzip_sends", "metric_gzip_rejected", "metric_none_sends",
  "metric_none_rejected", "metric_other_sends", "metric_other_rejected", "metric_unknown_sends", "metric_unknown_rejected", "lines_suppressed"]
const shutdownKeys = [...baseKeys, "sdk_call", "timeout_ms", "result", "sdk_drained", "duration_ms"]

export function assertKeys(row: Row, kind: "send" | "window" | "shutdown") {
  assert.deepEqual(Object.keys(row).sort(), [...{ send: sendKeys, window: windowKeys, shutdown: shutdownKeys }[kind]].sort())
  assert.equal(row.schema_version, 1)
}

export function assertCountIdentities(window: Row) {
  const sum = (...keys: string[]) => keys.reduce((total, key) => {
    const count = window[key]
    assert.ok(typeof count === "number" && Number.isSafeInteger(count) && count >= 0, key)
    return total + count
  }, 0)
  assert.equal(window.sends, sum("http_2xx", "http_error", "transport_rejected", "not_dispatched", "missing_status"))
  assert.equal(window.observed_sends, sum("none_sends", "gzip_sends", "other_sends", "unknown_sends"))
  assert.equal(window.observed_rejected, sum("none_rejected", "gzip_rejected", "other_rejected", "unknown_rejected"))
  assert.ok(sum("observed_rejected") <= sum("transport_rejected"))
  assert.ok(sum("observed_sends") <= sum("sends"))
  assert.ok(sum("http_413", "http_429", "http_5xx") <= sum("http_error"))
  for (const encoding of ["none", "gzip", "other", "unknown"]) {
    assert.ok(sum(`${encoding}_rejected`) <= sum(`${encoding}_sends`))
    assert.ok(sum(`metric_${encoding}_rejected`) <= sum(`metric_${encoding}_sends`))
    for (const field of ["sends", "rejected"]) assert.ok(sum(`metric_${encoding}_${field}`) <= sum(`${encoding}_${field}`))
  }
}

const epoch = 1_700_000_000_000
function harness(service: Service = "den-api", inputRevision = revision) {
  let time = 0
  let wall = epoch
  let queued: (() => void) | undefined
  let starts = 0
  let stops = 0
  const rows: Row[] = []
  const delivery = createSentryDelivery({ service, revision: inputRevision, now: () => time, unixNow: () => wall, write: (line) => rows.push(JSON.parse(line)) })
  return {
    delivery, rows, at: (ms: number) => { time = ms }, wall: (ms: number) => { wall = ms },
    start: () => delivery.startReporting((tick, ms) => {
      assert.equal(ms, 60_000)
      starts++
      queued = tick
      return () => { stops++ }
    }),
    tick: () => queued?.(), starts: () => starts, stops: () => stops,
  }
}

function inline<T>(value: T, beforeCallback: () => void = () => {}): PromiseLike<T> {
  return { then(onfulfilled) {
    assert.ok(onfulfilled)
    beforeCallback()
    return Promise.resolve(onfulfilled(value))
  } }
}

function observeHeader(value: unknown) {
  observeSentryRequest({ getHeader(name) { assert.equal(name, "content-encoding"); return value } })
}

export function registerDeliveryContract(service: Service) {
  test("classifies outcomes without changing the receiver, arguments, response or flush", async () => {
    const envelope = [{}, [[{ type: "event" }, "body"]]]
    type Response = { statusCode?: number; headers?: object }
    const cases: [Response, boolean, boolean, string, string][] = [
      [{ statusCode: 200 }, true, true, "http_2xx", "none"], [{ statusCode: 204 }, true, false, "http_2xx", "none"],
      [{}, true, false, "not_dispatched", "none"], [{}, false, false, "missing_status", "none"],
      [{}, true, true, "missing_status", "none"], [{ statusCode: undefined }, true, false, "missing_status", "none"],
      [{ statusCode: NaN }, true, false, "missing_status", "none"], [{ statusCode: 200.5 }, true, false, "missing_status", "none"],
      [{ statusCode: 700 }, true, false, "missing_status", "none"],
      [{ get statusCode(): number { throw new Error("fixture") } }, true, false, "missing_status", "none"],
      [{ statusCode: 100 }, true, false, "http_error", "none"], [{ statusCode: 302 }, true, false, "http_error", "none"],
      [{ statusCode: 400 }, true, false, "http_error", "4xx"], [{ statusCode: 413 }, true, false, "http_error", "413"],
      [{ statusCode: 429 }, true, false, "http_error", "429"], [{ statusCode: 503 }, true, false, "http_error", "5xx"],
    ]
    for (const [fixture, enabled, observed, outcome, status] of cases) {
      const { delivery, rows } = harness(service)
      if (Object.hasOwn(fixture, "statusCode")) fixture.headers = Object.freeze({ fixture: "untouched" })
      const response = Object.freeze(fixture)
      const originalHeaders = response.headers
      const failure = Object.freeze({ marker: "flush rejection" })
      const thenable = inline(true)
      let calls = 0
      let rejected: Promise<never> | undefined
      const seenFlush: unknown[][] = []
      const inner = {
        send(input: unknown) {
          assert.equal(this, inner)
          assert.equal(input, envelope)
          calls++
          if (observed) observeHeader(undefined)
          return inline(response)
        },
        flush(...args: [timeout?: number]) {
          assert.equal(this, inner)
          seenFlush.push(args)
          if (!args.length) return thenable
          rejected = Promise.reject(failure)
          return rejected
        },
      }
      const transport = delivery.wrap(inner, enabled)
      assert.equal(await transport.send(envelope), response)
      assert.equal(response.headers, originalHeaders)
      const flushDefault = transport.flush()
      assert.equal(flushDefault, thenable)
      assert.equal(await flushDefault, true)
      const flushBudget = transport.flush(123)
      assert.equal(flushBudget, rejected)
      await assert.rejects(Promise.resolve(flushBudget), (reason) => reason === failure)
      assert.deepEqual(seenFlush, [[], [123]])
      assert.equal(calls, 1)
      const counters = delivery.snapshot()
      assert.equal(counters.sends, 1)
      assert.equal(counters.observed_sends, Number(observed))
      assert.equal(Reflect.get(counters, outcome), 1)
      if (outcome === "http_2xx") assert.deepEqual(rows, [])
      else assert.deepEqual(rows, [{
        event: "sentry_transport_send", schema_version: 1, service, revision: revision.toLowerCase(), outcome, status_class: status,
        request_observed: observed, content_encoding: observed ? "none" : "unknown", envelope_categories: ["error"],
        error_code: "unknown", error_syscall: "none", duration_ms: 0, shutting_down: false,
      }])
    }
  })

  test("inline no-dispatch thenables restore the probe before attaching callbacks, including nested sends", async () => {
    const { delivery, rows, at } = harness(service)
    let dispatches = 0
    let staleReads = 0
    const stale = () => observeSentryRequest({ getHeader() { staleReads++; return "gzip" } })
    const noDispatch = delivery.wrap({ send: () => inline({}, stale), flush: () => inline(true) }, true)
    const child = delivery.wrap({ send() { observeHeader("zstd"); return inline({ statusCode: 204 }) }, flush: () => inline(true) })
    const transport = delivery.wrap({ send(kind: string) {
      dispatches++
      assert.equal(kind, "large")
      void child.send(null)
      observeHeader("gzip")
      return inline({ statusCode: 413 }, stale)
    }, flush: () => inline(false) }, true)
    for (const kind of ["queue_overflow", "ratelimit_backoff"]) {
      await transport.send("large")
      assert.deepEqual(await noDispatch.send(kind), {})
      at(60_000)
    }
    assert.equal(dispatches, 2)
    assert.equal(staleReads, 0)
    assert.equal(delivery.snapshot().observed_sends, 2)
    assert.deepEqual(rows.map((row) => [row.outcome, row.request_observed, row.content_encoding]), [
      ["http_error", true, "gzip"], ["not_dispatched", false, "unknown"],
      ["http_error", true, "gzip"], ["not_dispatched", false, "unknown"],
    ])
  })

  test("the request marker canonicalizes encoding and treats ambiguous observations as unknown", async () => {
    const cases: [unknown[], string][] = [[[], "unknown"], [[undefined], "none"], [[" IdentITY "], "none"], [[" GZiP "], "gzip"],
      [["zstd"], "other"], [["gzip, identity"], "other"], [[" "], "unknown"], [[3], "unknown"], [[[]], "unknown"],
      [["gzip", "gzip"], "gzip"], [["gzip", undefined, "gzip"], "unknown"]]
    for (const [headers, encoding] of cases) {
      const { delivery, rows } = harness(service, `${revision.slice(1)}\n`)
      const transport = delivery.wrap({ send() {
        for (const header of headers) observeHeader(header)
        return inline({ statusCode: 413 })
      }, flush: () => inline(true) }, true)
      await transport.send(null)
      assert.deepEqual([rows[0].request_observed, rows[0].content_encoding, rows[0].revision], [headers.length > 0, encoding, "unknown"])
    }
    const { delivery, rows } = harness(service)
    await delivery.wrap({ send() {
      observeSentryRequest({ getHeader() { throw new Error("private fixture header") } })
      return inline({ statusCode: 413 })
    }, flush: () => inline(true) }, true).send(null)
    assert.deepEqual([rows[0].request_observed, rows[0].content_encoding], [true, "unknown"])
    assert.doesNotMatch(JSON.stringify(rows), /private fixture header/)
    assert.equal(sentryTransportProtocol("http://fixture.invalid"), "http:")
    assert.equal(sentryTransportProtocol("https://fixture.invalid"), "https:")
    assert.equal(sentryTransportProtocol("file:///fixture"), undefined)
    assert.equal(sentryTransportProtocol("malformed"), undefined)
  })

  test("a broken clock, classifier, timer or recursive writer cannot replace SDK results", async () => {
    let writeAttempts = 0
    let sends = 0
    let stops = 0
    const response = { get statusCode(): number { throw new Error("fixture") } }
    const delivery = createSentryDelivery({ service, now: () => { throw new Error("clock") }, unixNow: () => NaN, write() {
      writeAttempts++
      if (writeAttempts === 1) void transport.send(null)
      throw new Error("writer")
    } })
    delivery.startReporting(() => { throw new Error("scheduler") })
    delivery.startReporting(() => () => { stops++; throw new Error("cancel") })
    const transport = delivery.wrap({
      send: () => { sends++; return inline(response) },
      flush: () => inline(true),
    })
    assert.equal(await transport.send(null), response)
    assert.equal(sends, 2)
    assert.equal(writeAttempts, 1)
    assert.deepEqual([delivery.snapshot().missing_status, delivery.snapshot().lines_suppressed], [2, 1])
    const reason = Object.freeze({ secret: "not emitted" })
    await assert.rejects(delivery.observeShutdown("flush", 2000, () => { throw reason }), (error) => error === reason)
    assert.equal(stops, 1)
    assert.equal(writeAttempts, 3)
  })
}

export function captureDeliveryRows(t: TestContext) {
  const rows: Row[] = []
  const original = fs.writeSync
  const spy = t.mock.method(fs, "writeSync", (fd: number, chunk: string | NodeJS.ArrayBufferView, ...args: unknown[]) => {
    if (fd === 2 && typeof chunk === "string" && chunk.startsWith('{"event":"sentry_')) {
      assert.ok(chunk.endsWith("\n"))
      rows.push(JSON.parse(chunk))
      return Buffer.byteLength(chunk)
    }
    return Reflect.apply(original, fs, [fd, chunk, ...args])
  })
  syncBuiltinESMExports()
  t.after(() => { spy.mock.restore(); syncBuiltinESMExports() })
  return rows
}

export function isolateLoopback(t: TestContext) {
  for (const key of ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "all_proxy"]) {
    const previous = process.env[key]
    process.env[key] = ""
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
  }
}

export async function loopback(t: TestContext, listener: http.RequestListener) {
  const server = http.createServer(listener)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(async () => {
    const closed = once(server, "close")
    server.close()
    server.closeAllConnections()
    await closed
  })
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  return `http://127.0.0.1:${address.port}`
}

export async function exerciseRealTransport<E>(
  t: TestContext,
  makeTransport: (options: FixtureOptions) => { send(envelope: E): PromiseLike<{ statusCode?: number }>; flush(timeout?: number): PromiseLike<boolean> },
  rows: Row[],
  advance: () => void,
) {
  const factory = fixtureFactory(makeTransport)
  const requests: { encoding: string | undefined; response: http.ServerResponse }[] = []
  const arrived = new EventTarget()
  const url = await loopback(t, (request, response) => {
    request.resume()
    request.on("end", () => {
      requests.push({ encoding: request.headers["content-encoding"], response })
      arrived.dispatchEvent(new Event("request"))
    })
  }) + "/fixture?synthetic-private-query"
  async function requestAt(index: number) {
    while (requests.length <= index) {
      await new Promise<void>((ready) => arrived.addEventListener("request", () => ready(), { once: true }))
    }
    return requests[index]
  }
  const drops: unknown[][] = []
  const headers = Object.freeze({ "x-synthetic-header": "synthetic-private-header" })
  const options = Object.freeze({ url, headers, recordDroppedEvent: (...args: unknown[]) => drops.push(args) })
  const makeEvent = (body: string): FixtureEnvelope => [{}, [[{ type: "event" }, body]]]
  const padding = 32_768 - '{}\n{"type":"event"}\n'.length
  const small = makeEvent("a".repeat(padding))
  const large = makeEvent("a".repeat(padding + 1))
  const unicode = makeEvent("é".repeat(padding - 1))
  const transport = factory(options)
  const first = transport.send(small)
  const firstRequest = await requestAt(0)
  const second = transport.send(large)
  const secondRequest = await requestAt(1)
  assert.equal(firstRequest.encoding, undefined)
  assert.equal(secondRequest.encoding, "gzip")
  secondRequest.response.writeHead(413).end()
  assert.equal((await second).statusCode, 413)
  assert.equal(rows.at(-1)?.content_encoding, "gzip")
  firstRequest.response.writeHead(400).end()
  assert.equal((await first).statusCode, 400)
  assert.equal(rows.at(-1)?.content_encoding, "none")
  const multibyte = transport.send(unicode)
  const third = await requestAt(2)
  assert.equal(third.encoding, undefined)
  third.response.writeHead(503).end()
  await multibyte
  assert.equal(rows.at(-1)?.content_encoding, "none")

  const overflow = factory({ ...options, bufferSize: 1 })
  const held = overflow.send(large)
  const heldRequest = await requestAt(3)
  assert.deepEqual(await overflow.send(small), {})
  assert.equal(rows.at(-1)?.outcome, "not_dispatched")
  assert.equal(rows.at(-1)?.content_encoding, "unknown")
  heldRequest.response.writeHead(200).end()
  await held

  const limited = factory(options)
  const rateLimited = limited.send(large)
  const rateLimitRequest = await requestAt(4)
  rateLimitRequest.response.writeHead(429, { "retry-after": "60" }).end()
  assert.equal((await rateLimited).statusCode, 429)
  advance()
  assert.deepEqual(await limited.send(small), {})
  assert.equal(rows.at(-1)?.outcome, "not_dispatched")
  assert.equal(rows.at(-1)?.content_encoding, "unknown")

  let customCalls = 0
  const custom = factory({ ...options, httpModule: {
    request(opts, callback) {
      customCalls++
      if (typeof opts === "string" || opts instanceof URL) return http.request(opts, callback)
      return http.request(opts, callback)
    },
  } })
  advance()
  const bypass = custom.send(large)
  const customRequest = await requestAt(5)
  assert.equal(customRequest.encoding, "gzip")
  customRequest.response.writeHead(413).end()
  await bypass
  assert.equal(rows.at(-1)?.content_encoding, "unknown")
  assert.equal(rows.at(-1)?.request_observed, false)
  assert.equal(customCalls, 1)

  const unrecognized = factory({ ...options, headers: { "content-encoding": "zstd" } })
  const sentWithOverride = unrecognized.send(small)
  const overrideRequest = await requestAt(6)
  assert.equal(overrideRequest.encoding, "zstd")
  overrideRequest.response.writeHead(204).end()
  assert.equal((await sentWithOverride).statusCode, 204)
  assert.deepEqual(Object.keys(options), ["url", "headers", "recordDroppedEvent"])
  assert.equal(options.headers, headers)
  assert.deepEqual(drops.map(([reason, category]) => [reason, category]), [
    ["send_error", "error"],
    ["queue_overflow", "error"], ["ratelimit_backoff", "error"], ["send_error", "error"],
  ])
  assert.equal(requests.length, 7)
  assert.equal(JSON.stringify(rows).includes("synthetic-private"), false)
  async function checkExtra(body: string | Uint8Array, header: string | undefined, expected: string, nativeHeader = header) {
    advance()
    const pending = factory({ ...options, headers: header === undefined ? {} : { "content-encoding": header } })
      .send([{}, [[{ type: "event" }, body]]])
    const next = await requestAt(requests.length)
    assert.equal(next.encoding, nativeHeader)
    next.response.writeHead(413).end()
    await pending
    assert.deepEqual([rows.at(-1)?.content_encoding, rows.at(-1)?.request_observed], [expected, true])
  }
  return { factory, options, drops, makeEvent, checkExtra, padding }
}

type Scope = { addBreadcrumb: (...args: never[]) => unknown }
type Client = Record<"captureEvent" | "captureException" | "emit", (...args: never[]) => unknown>
export function watchSdkSideEffects(t: TestContext, sdk: { getIsolationScope(): Scope; getCurrentScope(): Scope }, client: Client) {
  const spies = [
    ...(["log", "warn", "error", "debug", "info"] as const).map((key) => t.mock.method(console, key)),
    t.mock.method(client, "captureEvent"), t.mock.method(client, "captureException"),
    t.mock.method(sdk.getIsolationScope(), "addBreadcrumb"), t.mock.method(sdk.getCurrentScope(), "addBreadcrumb"),
  ]
  const sdkEvents = t.mock.method(client, "emit")
  return () => {
    for (const spy of spies) assert.equal(spy.mock.callCount(), 0)
    assert.equal(sdkEvents.mock.calls.some(({ arguments: [event] }) => /capturelog|metric|breadcrumb/i.test(String(event))), false)
  }
}

export function watchReportingTimer(t: TestContext, source: string) {
  const timers: { tick: () => void; timer: NodeJS.Timeout }[] = []
  const schedule = globalThis.setInterval
  t.mock.method(globalThis, "setInterval", (tick: () => void, delay?: number, ...args: unknown[]) => {
    const timer: NodeJS.Timeout = Reflect.apply(schedule, globalThis, [tick, delay, ...args])
    const caller = new Error().stack?.split("\n").find((line) => line.includes(" at ") && !line.includes("sentry-delivery.test") && !line.includes("node:internal"))
    if (caller?.includes(source)) {
      assert.equal(delay, 60_000)
      timers.push({ tick, timer })
    }
    return timer
  })
  return () => {
    assert.equal(timers.length, 1)
    assert.equal(timers[0].timer.hasRef(), false)
    return timers[0].tick
  }
}

function registerDenTests() {
  registerDeliveryContract("den-api")

  test("rejections emit canonical own-data descriptors only and preserve both kinds of throw", async () => {
    const codes = ["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "ECONNABORTED",
      "EHOSTUNREACH", "ENETUNREACH", "EADDRNOTAVAIL", "EPIPE", "EPROTO", "ERR_SOCKET_CLOSED", "ABORT_ERR",
      "ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT"]
    let getters = 0
    const secret = (key: string) => `private-fixture-${key}`
    const cases: [unknown, string, string][] = [
      ...codes.map((code): [object, string, string] => [{ code }, code, "none"]),
      ...["connect", "read", "write", "getaddrinfo"].map((syscall): [object, string, string] => [
        { code: "ECONNRESET", syscall }, "ECONNRESET", syscall,
      ]),
      [{ code: `ERR_TLS_${secret("tls")}` }, "ERR_TLS_OTHER", "none"],
      [{ code: `ERR_SSL_${secret("ssl")}` }, "ERR_SSL_OTHER", "none"],
      [{ code: secret("code"), syscall: secret("syscall") }, "unknown", "other"],
      [{ code: 12, syscall: undefined }, "unknown", "other"],
      [null, "unknown", "none"], [secret("primitive"), "unknown", "none"], [5, "unknown", "none"],
      [Object.create({ code: "EPIPE", syscall: "write" }), "unknown", "none"],
      [{ get code() { getters++; throw 0 }, get syscall() { getters++; throw 0 } }, "unknown", "none"],
      [new Proxy({}, { getOwnPropertyDescriptor() { throw 0 } }), "unknown", "none"],
      [new Proxy({ syscall: "read" }, { getOwnPropertyDescriptor(target, key) {
        if (key === "code") throw 0
        return Reflect.getOwnPropertyDescriptor(target, key)
      } }), "unknown", "read"],
      [{ message: secret("message"), stack: secret("stack"), address: secret("address"), path: secret("path"),
        cause: { code: "EPIPE", message: secret("cause") } }, "unknown", "none"],
    ]
    for (const [reason, code, syscall] of cases) {
      for (const synchronous of [true, false]) {
        const { delivery, at, rows } = harness("den-api", secret("revision"))
        const envelope = [{ dsn: secret("dsn"), url: `http://fixture.invalid/${secret("url")}?${secret("query")}`, headers: secret("headers") },
          [[{ type: "trace_metric" }, { toJSON() { getters++; throw new Error(secret("body")) } }]]]
        const wrapped = delivery.wrap({ send() {
          observeHeader("gzip")
          at(143.92)
          if (synchronous) throw reason
          return Promise.reject(reason)
        }, flush: () => inline(true) }, true)
        if (synchronous) assert.throws(() => wrapped.send(envelope), (value) => value === reason)
        else await assert.rejects(Promise.resolve(wrapped.send(envelope)), (value) => value === reason)
        assert.deepEqual(rows, [{
          event: "sentry_transport_send", schema_version: 1, service: "den-api", revision: "unknown", outcome: "transport_rejected",
          status_class: "none", envelope_categories: ["trace_metric"], error_code: code, error_syscall: syscall,
          request_observed: true, content_encoding: "gzip", duration_ms: 143, shutting_down: false,
        }])
        assert.equal(JSON.stringify(rows).includes("private-fixture-"), false)
      }
    }
    assert.equal(getters, 0)
  })

  test("only the first header is read; singleton categories and unclassified remainder are distinct", async () => {
    const cases: [unknown, string[]][] = [
      ...["event", "trace_metric", "transaction", "log", "client_report", "span", "session", "metric"].map((type): [unknown, string[]] =>
        [[{}, [[{ type }, "payload"]]], [type === "event" ? "error" : type === "metric" ? "other" : type]]),
      [null, ["other"]], [[{}, []], ["other"]], [[{}, [null]], ["other"]],
    ]
    let reads = 0
    const first = [{ type: "trace_metric" }, null]
    Object.defineProperty(first, 1, { get() { reads++; throw new Error("body") } })
    const mixed = [first, first]
    Object.defineProperty(mixed, 1, { get() { reads++; throw new Error("second item") } })
    cases.push([[{}, mixed], ["trace_metric", "other"]])
    for (const [input, expected] of cases) {
      const { delivery, rows } = harness()
      await delivery.wrap({ send: () => inline({ statusCode: 413 }), flush: () => inline(true) }).send(input)
      assert.deepEqual(rows[0].envelope_categories, expected)
    }
    assert.equal(reads, 0)
  })

  test("60s reporting exports nonempty settlement deltas, including healthy and idle-last-send windows", async () => {
    const { delivery, rows, at, wall, start, tick, starts } = harness()
    start()
    start()
    assert.equal(starts(), 1)
    const pending = Promise.withResolvers<{ statusCode: number }>()
    const transport = delivery.wrap({ send(kind: string) {
      observeHeader(undefined)
      return kind === "pending" ? pending.promise : inline({ statusCode: kind === "healthy" ? 204 : 429 })
    }, flush: () => inline(true) }, true)
    for (let i = 0; i < 104_000; i++) void transport.send("healthy")
    const crossing = transport.send("pending")
    at(59_999)
    assert.equal(rows.length, 0)
    at(60_000)
    tick()
    assertKeys(rows[0], "window")
    assertCountIdentities(rows[0])
    assert.deepEqual([rows[0].sends, rows[0].http_2xx, rows[0].partial, rows[0].window_start_unix_ms, rows[0].window_end_unix_ms, rows[0].window_ms],
      [104_000, 104_000, false, epoch, epoch + 60_000, 60_000])
    at(120_000)
    tick()
    assert.equal(rows.length, 1)
    wall(0)
    at(180_005.8)
    pending.resolve({ statusCode: 200 })
    await crossing
    await transport.send("failure")
    const snapshot = delivery.snapshot()
    Reflect.set(snapshot, "sends", 0)
    assert.equal(delivery.snapshot().sends, 2)
    at(245_000.7)
    tick()
    assert.equal(rows.length, 3)
    const window = rows[2]
    assertKeys(window, "window")
    assertCountIdentities(window)
    assert.deepEqual([window.window_start_unix_ms, window.window_end_unix_ms, window.window_ms, window.sends, window.http_2xx, window.http_429],
      [epoch + 120_000, epoch + 245_000, 125_000, 2, 1, 1])
    assert.equal(delivery.snapshot().sends, 0)
  })

  test("a settlement during window output belongs to the next delta", async () => {
    let tick = () => {}
    let first = true
    const windows: Row[] = []
    const delivery = createSentryDelivery({ service: "den-api", now: () => 0, unixNow: () => 0, write(line) {
      windows.push(JSON.parse(line))
      if (first) {
        first = false
        void transport.send(null)
      }
    } })
    const transport = delivery.wrap({ send: () => inline({ statusCode: 200 }), flush: () => inline(true) })
    delivery.startReporting((run) => { tick = run; return () => {} })
    await transport.send(null)
    tick()
    assert.equal(delivery.snapshot().sends, 1)
    tick()
    assert.deepEqual(windows.map((window) => window.sends), [1, 1])
  })

  test("rolling dedup covers 28 signatures without refreshing repeats or resetting on export", async () => {
    const h = harness()
    h.start()
    const codes = ["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "ECONNABORTED",
      "EHOSTUNREACH", "ENETUNREACH", "EADDRNOTAVAIL", "EPIPE", "EPROTO", "ERR_SOCKET_CLOSED", "ABORT_ERR",
      "ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT",
      "ERR_TLS_fixture", "ERR_SSL_fixture", "private-unknown"]
    type Input = { code?: string; status?: number; missing?: boolean }
    const transport = h.delivery.wrap({ send(input: Input) {
      if (input.code) throw { code: input.code }
      if (input.missing) return inline({ statusCode: undefined })
      return inline(input.status === undefined ? {} : { statusCode: input.status })
    }, flush: () => inline(true) }, true)
    const cycle = () => {
      for (const status of [429, 413, 400, 503, 302]) void transport.send({ status })
      for (const code of codes) assert.throws(() => transport.send({ code }))
      void transport.send({})
      void transport.send({ missing: true })
    }
    for (let i = 0; i < 100; i++) void transport.send({ status: 429 })
    cycle()
    assert.equal(h.rows.length, 28)
    assert.equal(h.rows.some((row) => row.error_code === "ECONNRESET"), true)
    assert.equal(h.rows.some((row) => row.error_code === "ENOTFOUND"), true)
    const before = h.delivery.snapshot()
    assert.equal(before.lines_suppressed, 100)
    cycle()
    const after = h.delivery.snapshot()
    assert.equal(h.rows.length, 28)
    assert.equal(after.sends - before.sends, 28)
    assert.equal(after.lines_suppressed - before.lines_suppressed, 28)
    h.at(10_000)
    h.tick()
    h.at(59_999)
    cycle()
    h.at(NaN)
    void transport.send({ status: 429 })
    h.at(-1)
    void transport.send({ status: 429 })
    assert.equal(h.rows.length, 29)
    assert.equal(h.delivery.snapshot().lines_suppressed, 30)
    h.at(60_000)
    cycle()
    assert.equal(h.rows.length, 57)
    assertCountIdentities(h.delivery.snapshot())
    const allow = createSentryDetailLimiter()
    for (let i = 0; i < 28; i++) assert.equal(allow(`synthetic-${i}`, i), true)
    assert.equal(allow("unseen-future-signature", 59_999), false)
    assert.equal(allow("unseen-future-signature", 60_000), true)
    assert.equal(allow("another-future-signature", 60_000), false)
    assert.equal(allow("another-future-signature", 60_001), true)

    const staggered = harness()
    staggered.start()
    const report = staggered.delivery.wrap({ send(statusCode: number) { return inline({ statusCode }) }, flush: () => inline(true) })
    staggered.at(25_000)
    void report.send(429)
    staggered.at(50_000)
    void report.send(413)
    staggered.at(60_000)
    staggered.tick()
    staggered.at(85_000)
    void report.send(429)
    void report.send(413)
    assert.deepEqual(staggered.rows.filter((row) => row.event === "sentry_transport_send").map((row) => row.status_class), ["429", "413", "429"])
    assert.equal(staggered.delivery.snapshot().lines_suppressed, 1)
  })

  test("observed totals and metric-only subsets cover every encoding and exclude unobserved settlements", async () => {
    const { delivery, rows } = harness()
    type Outcome = "before-request" | "empty" | "recovered"
    const transport = delivery.wrap({ send(outcome: Outcome) {
      if (outcome === "before-request") throw { code: "ECONNRESET" }
      observeHeader(outcome === "recovered" ? "gzip" : " ")
      if (outcome === "recovered") observeHeader("gzip")
      return inline(outcome === "empty" ? {} : { statusCode: 200 })
    }, flush: () => inline(true) }, true)
    const metric = [{ type: "trace_metric" }, "fixture"]
    const event = [{ type: "event" }, "fixture"]
    const observed = delivery.wrap({ send(_envelope: unknown) { observeHeader(undefined); return inline({ statusCode: 204 }) }, flush: () => inline(true) }, true)
    for (const headers of [undefined, "gzip", "zstd", " "]) {
      for (const items of [[metric], [event], [metric, event]]) {
        const envelope = [{}, items]
        const make = (reject: boolean) => delivery.wrap({ send(_input: unknown) {
          observeHeader(headers)
          return reject ? Promise.reject({ code: "ECONNRESET" }) : inline({ statusCode: 200 })
        }, flush: () => inline(true) }, true)
        await make(false).send(envelope)
        await assert.rejects(Promise.resolve(make(true).send(envelope)), { code: "ECONNRESET" })
      }
    }
    await observed.send([{}, []])
    const beforeRetry = delivery.snapshot()
    await transport.send("recovered")
    const afterRetry = delivery.snapshot()
    assert.deepEqual([afterRetry.observed_sends - beforeRetry.observed_sends, afterRetry.observed_rejected - beforeRetry.observed_rejected], [1, 0])
    await transport.send("empty")
    assert.throws(() => transport.send("before-request"))
    await delivery.wrap({ send: () => inline({ statusCode: 503 }), flush: () => inline(true) }).send([{}, [metric]])
    const snap = delivery.snapshot()
    assertCountIdentities(snap)
    assert.deepEqual([snap.sends, snap.observed_sends, snap.observed_rejected, snap.transport_rejected, snap.http_2xx,
      snap.missing_status, snap.not_dispatched, snap.http_5xx], [29, 27, 12, 13, 14, 1, 0, 1])
    for (const encoding of ["none", "gzip", "other", "unknown"] as const) {
      assert.equal(snap[`${encoding}_sends`], encoding === "other" ? 6 : 7)
      assert.equal(snap[`${encoding}_rejected`], 3)
      assert.equal(snap[`metric_${encoding}_sends`], 2)
      assert.equal(snap[`metric_${encoding}_rejected`], 1)
    }
    assert.equal(rows.find((row) => row.outcome === "missing_status")?.request_observed, true)
  })

  for (const mode of ["drained", "not_drained", "throw", "reject"] as const) {
    test(`close ${mode}: cancel before SDK call, preserve result, and report only work settled by shutdown`, async () => {
      const h = harness()
      h.start()
      const pending = Promise.withResolvers<{ statusCode: number }>()
      const late = Promise.withResolvers<{ statusCode: number }>()
      const transport = h.delivery.wrap({ send(kind: string) { return kind === "late" ? late.promise : pending.promise }, flush: () => inline(true) })
      const send = transport.send("before-close")
      const lateSend = transport.send("late")
      const reason = { message: "private-close-fixture" }
      const result = Promise.withResolvers<boolean>()
      let calls = 0
      const close = h.delivery.observeShutdown("close", 2000, () => {
        assert.equal(h.stops(), 1)
        calls++
        if (mode === "throw") { h.at(17.9); throw reason }
        return result.promise
      })
      h.tick()
      h.start()
      assert.equal(h.starts(), 1)
      if (mode !== "throw") {
        assert.equal(h.rows.length, 0)
        pending.resolve({ statusCode: 503 })
        await send
        assert.equal(h.rows[0].shutting_down, true)
        h.tick()
        assert.equal(h.rows.length, 1)
        h.at(2_147_483_648.9)
        if (mode === "reject") result.reject(reason)
        else result.resolve(mode === "drained")
      }
      if (mode === "throw" || mode === "reject") await assert.rejects(close, (error) => error === reason)
      else assert.equal(await close, mode === "drained")
      if (mode !== "throw") {
        const window = h.rows.at(-2)!
        assertKeys(window, "window")
        assert.equal(window.partial, true)
        assert.equal(window.sends, 1)
      } else assert.equal(h.rows.length, 1)
      assert.equal(calls, 1)
      assert.deepEqual(h.rows.at(-1), {
        event: "sentry_shutdown_flush", schema_version: 1, service: "den-api", revision: revision.toLowerCase(), sdk_call: "close",
        timeout_ms: 2000, result: mode === "throw" || mode === "reject" ? "rejected" : mode,
        sdk_drained: mode === "throw" || mode === "reject" ? null : mode === "drained", duration_ms: mode === "throw" ? 17 : 2_147_483_648,
      })
      const size = h.rows.length
      late.resolve({ statusCode: 200 })
      await lateSend
      h.tick()
      assert.equal(h.rows.length, size)
      if (mode === "throw") { pending.resolve({ statusCode: 200 }); await send }
    })
  }

  test("forced child exit before settlement does not invent a shutdown result", () => {
    const child = spawnSync(process.execPath, ["--conditions=development", "--import", "tsx", "--input-type=module", "--eval", `
      import { writeSync } from "node:fs"
      import { createSentryDelivery } from "@openwork-ee/utils/observability"
      const observer = createSentryDelivery({ service: "den-api", now: () => 0, unixNow: () => 0, write: (line) => writeSync(2, line + "\\n") })
      void observer.observeShutdown("close", 2000, () => new Promise(() => {}))
      process.exit(0)
    `], { cwd: new URL("../", import.meta.url), env: {}, encoding: "utf8", timeout: 5000 })
    assert.equal(child.status, 0, child.error?.message ?? child.stderr)
    assert.equal(child.stderr, "")
  })

  test("Den's real Hono factory observes dispatch without changing SDK loss accounting", { timeout: 15_000 }, async (t) => {
    isolateLoopback(t)
    process.env.DEN_OBSERVABILITY_BACKEND = "sentry"
    process.env.SENTRY_TRACES_SAMPLE_RATE = "0"
    process.env.SENTRY_LOG_LEVEL = "debug"
    let sdkRequests = 0
    const sdkSink = new URL(await loopback(t, (request, response) => {
      sdkRequests++
      request.resume()
      response.writeHead(200).end()
    }))
    sdkSink.username = "0123456789abcdef0123456789abcdef"
    sdkSink.pathname = "/1"
    process.env.SENTRY_DSN = sdkSink.href
    process.env.RENDER_GIT_COMMIT = revision
    let now = performance.now()
    t.mock.method(performance, "now", () => now)
    const advance = () => { now += 60_001 }
    const timer = watchReportingTimer(t, "/observability/runtime.ts")
    const sdk = await import("@sentry/hono/node")
    const runtime = await import("../src/observability/runtime.js")
    await runtime.initializeObservability()
    await runtime.initializeObservability()
    const tick = timer()
    const client = sdk.getClient()
    assert.ok(client)
    const checkSideEffects = watchSdkSideEffects(t, sdk, client)
    const rows = captureDeliveryRows(t)
    const { factory, options, drops, makeEvent, checkExtra, padding } = await exerciseRealTransport(t, client.getOptions().transport, rows, advance)
    const reset = await loopback(t, (request) => request.socket.destroy())
    const failed = factory({ ...options, url: reset })
    await assert.rejects(Promise.resolve(failed.send(makeEvent("synthetic"))), { code: "ECONNRESET" })
    assert.deepEqual(drops.at(-1)?.slice(0, 2), ["network_error", "error"])
    const dropCount = drops.length
    await assert.rejects(Promise.resolve(failed.send([{}, [[{ type: "client_report" }, "synthetic"]]])), { code: "ECONNRESET" })
    assert.equal(drops.length, dropCount)
    checkSideEffects()
    assert.equal(sdkRequests, 0)
    tick()
    const window = rows.at(-1)!
    assertKeys(window, "window")
    assertCountIdentities(window)
    assert.deepEqual([window.sends, window.observed_sends, window.observed_rejected, window.gzip_sends, window.none_sends,
      window.other_sends, window.unknown_sends, window.not_dispatched, window.http_413, window.http_429, window.http_5xx],
      [11, 8, 2, 3, 4, 1, 0, 2, 2, 1, 1])

    await checkExtra("fixture", "IdEnTiTy", "none")
    await checkExtra("fixture", "GZiP", "gzip")
    await checkExtra(new Uint8Array(padding), undefined, "none")
    await checkExtra(new Uint8Array(padding + 1), undefined, "gzip", "gzip")
    const native = http.request
    const broken = t.mock.method(http, "request", (...args: unknown[]): http.ClientRequest => {
      const request: http.ClientRequest = Reflect.apply(native, http, args)
      const getHeader = request.getHeader
      request.getHeader = function (name) {
        if (name === "content-encoding") throw new Error("private-fixture-header-read")
        return getHeader.call(this, name)
      }
      return request
    })
    syncBuiltinESMExports()
    try {
      await checkExtra("fixture", undefined, "unknown")
    } finally {
      broken.mock.restore()
      syncBuiltinESMExports()
    }
    tick()
    assert.deepEqual([rows.at(-1)?.observed_sends, rows.at(-1)?.unknown_sends], [5, 1])
    checkSideEffects()

    await t.test("fresh and reused sockets each reject exactly once and a concurrent drain still returns true", async (nested) => {
      for (const keepAlive of [false, true]) {
        advance()
        const requests: http.ClientRequest[] = []
        const spy = nested.mock.method(http, "request", (...args: unknown[]): http.ClientRequest => {
          const request: http.ClientRequest = Reflect.apply(native, http, args)
          requests.push(request)
          return request
        })
        syncBuiltinESMExports()
        try {
          let hits = 0
          const seen = Promise.withResolvers<void>()
          const allowReset = Promise.withResolvers<void>()
          const url = await loopback(nested, (request, response) => {
            request.resume()
            hits++
            if (hits === 1) response.writeHead(200).end()
            else {
              seen.resolve()
              void allowReset.promise.then(() => request.socket.destroy())
            }
          })
          const losses: unknown[][] = []
          const transport = factory({ ...options, url, keepAlive, recordDroppedEvent: (...args) => losses.push(args) })
          const metric: FixtureEnvelope = [{}, [[{ type: "trace_metric" }, '{"items":[]}']]]
          const first = transport.send(metric)
          assert.equal(requests.length, 1)
          const released = new Promise<void>((done) => requests[0].once("close", done))
          assert.equal((await first).statusCode, 200)
          await released
          await new Promise<void>((done) => setImmediate(done))
          const rejected = assert.rejects(Promise.resolve(transport.send(metric)), { code: "ECONNRESET" })
          await seen.promise
          const draining = transport.flush(2000)
          allowReset.resolve()
          await rejected
          assert.equal(await draining, true)
          assert.equal(requests.length, 2)
          assert.equal(requests[1].reusedSocket, keepAlive)
          assert.equal(hits, 2)
          assert.deepEqual(losses.map((loss) => loss.slice(0, 2)), [["network_error", "trace_metric"]])
          tick()
          const delta = rows.at(-1)!
          assertKeys(delta, "window")
          assertCountIdentities(delta)
          assert.deepEqual([delta.sends, delta.observed_sends, delta.observed_rejected, delta.metric_none_sends, delta.metric_none_rejected], [2, 2, 1, 2, 1])
        } finally {
          spy.mock.restore()
          syncBuiltinESMExports()
        }
      }
    })
    assert.equal(sdkRequests, 0)
    const before = rows.length
    assert.equal(await runtime.shutdownObservability(), undefined)
    const shutdown = rows.at(-1)!
    assertKeys(shutdown, "shutdown")
    assert.deepEqual([shutdown.sdk_call, shutdown.result, shutdown.sdk_drained, shutdown.timeout_ms], ["close", "drained", true, 2000])
    if (sdkRequests) {
      assert.equal(rows.length, before + 2)
      const partial = rows[before]
      assertKeys(partial, "window")
      assertCountIdentities(partial)
      assert.deepEqual([partial.partial, partial.sends, partial.observed_sends], [true, sdkRequests, sdkRequests])
    } else assert.equal(rows.length, before + 1)
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) registerDenTests()
