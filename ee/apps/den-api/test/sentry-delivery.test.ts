import assert from "node:assert/strict"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import http from "node:http"
import { once } from "node:events"
import { test, type TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import type { makeNodeTransport } from "@sentry/hono/node"
import { createSentryDelivery, observeSentryEncoding, sentryTransportProtocol } from "@openwork-ee/utils/observability"

type Service = "den-api" | "gateway"
type Row = Record<string, unknown>
type FixtureOptions = Parameters<typeof makeNodeTransport>[0]
type FixtureEnvelope = [Record<string, never>, [[{ type: "event" | "client_report" }, string]]]

// Both installed SDKs serialize string payloads, although their public types omit them for these item types.
function fixtureFactory<E>(factory: (options: FixtureOptions) => { send(envelope: E): PromiseLike<{ statusCode?: number }> }) {
  return (options: FixtureOptions) => {
    const transport = factory(options)
    return { send: (envelope: FixtureEnvelope) => transport.send(envelope as unknown as E) }
  }
}
const revision = "0123456789ABCDEF0123456789ABCDEF01234567"
const sendKeys = ["event", "service", "revision", "outcome", "status_class", "envelope_categories", "error_code",
  "error_syscall", "payload_size_bucket", "duration_ms", "shutting_down"]
const windowKeys = ["event", "service", "revision", "window_s", "sends", "accepted", "http_error", "transport_rejected",
  "missing_status", "gt32k_sends", "gt32k_rejected", "le32k_sends", "le32k_rejected", "unknown_size_sends", "lines_suppressed"]
const shutdownKeys = ["event", "service", "revision", "sdk_call", "timeout_ms", "result", "duration_ms"]

export function assertKeys(row: Row, kind: "send" | "window" | "shutdown") {
  assert.deepEqual(Object.keys(row).sort(), [...{ send: sendKeys, window: windowKeys, shutdown: shutdownKeys }[kind]].sort())
}

function harness(service: Service = "den-api", inputRevision = revision) {
  let time = 0
  const rows: Row[] = []
  const delivery = createSentryDelivery({ service, revision: inputRevision, now: () => time, write: (line) => rows.push(JSON.parse(line)) })
  return { delivery, rows, at: (ms: number) => { time = ms } }
}

function inline<T>(value: T, beforeCallback: () => void = () => {}): PromiseLike<T> {
  return {
    then(onfulfilled) {
      assert.ok(onfulfilled)
      beforeCallback()
      const result = onfulfilled(value)
      // These fixtures always use callbacks that return the original response.
      return Promise.resolve(result)
    },
  }
}

export function registerDeliveryContract(service: Service) {
  test("send preserves the SDK receiver, arguments and response; flush delegates without observation", async () => {
    const envelope = [{}, [[{ type: "event" }, "body"]]]
    const { delivery, rows } = harness(service)
    const cases = [
      [200, "accepted", "2xx"], [204, "accepted", "2xx"], [undefined, "missing_status", "none"],
      [NaN, "missing_status", "none"], [200.5, "missing_status", "none"], [700, "missing_status", "none"],
      [100, "http_error", "none"], [302, "http_error", "none"], [400, "http_error", "4xx"],
      [413, "http_error", "413"], [429, "http_error", "429"], [503, "http_error", "5xx"],
    ] as const
    for (const [code, outcome, status] of cases) {
      const response = Object.freeze(code === undefined ? {} : { statusCode: code, headers: { fixture: "untouched" } })
      const failure = Object.freeze({ marker: "flush rejection" })
      const thenable = inline(true)
      const rejected = Promise.reject(failure)
      let calls = 0
      const seenFlush: unknown[][] = []
      const inner = {
        send(input: unknown) {
          assert.equal(this, inner)
          assert.equal(input, envelope)
          calls++
          return inline(response)
        },
        flush(...args: [timeout?: number]) {
          assert.equal(this, inner)
          seenFlush.push(args)
          return args.length ? rejected : thenable
        },
      }
      const transport = delivery.wrap(inner)
      const before = rows.length
      assert.equal(await transport.send(envelope), response)
      const flushDefault = transport.flush()
      assert.equal(flushDefault, thenable)
      assert.equal(await flushDefault, true)
      const flushBudget = transport.flush(123)
      assert.equal(flushBudget, rejected)
      await assert.rejects(Promise.resolve(flushBudget), (reason) => reason === failure)
      assert.deepEqual(seenFlush, [[], [123]])
      assert.equal(calls, 1)
      if (outcome === "accepted") assert.equal(rows.length, before)
      else {
        assert.equal(rows.length, before + 1)
        assertKeys(rows[before], "send")
        assert.deepEqual(rows[before], {
          event: "sentry_transport_send", service, revision: "0123456789ab", outcome, status_class: status,
          envelope_categories: ["error"], error_code: "unknown", error_syscall: "none", payload_size_bucket: "unknown",
          duration_ms: 0, shutting_down: false,
        })
      }
    }
    assert.deepEqual([delivery.snapshot().sends, delivery.snapshot().accepted, delivery.snapshot().missing_status], [12, 2, 4])
  })

  test("inline thenables cannot overwrite a restored probe on overflow or fully filtered sends", async () => {
    const { delivery, rows } = harness(service)
    let dispatched = 0
    const transport = delivery.wrap({
      send(kind: string) {
        if (kind === "large") {
          dispatched++
          observeSentryEncoding({ headers: { "content-encoding": "gzip" } })
          return inline({ statusCode: 413 }, () => observeSentryEncoding({ headers: {} }))
        }
        return inline({}, () => observeSentryEncoding({ headers: { "content-encoding": "gzip" } }))
      },
      flush: () => inline(false),
    })
    // The options getter runs only if there is still an active probe.
    let markerRead = false
    const { delivery: second } = harness(service)
    await second.wrap({
      send: () => inline({}, () => observeSentryEncoding({ get headers() { markerRead = true; return {} } })),
      flush: () => inline(false),
    }).send(null)
    assert.equal(markerRead, false)
    for (const noDispatch of ["queue_overflow", "ratelimit_backoff"]) {
      await transport.send("large")
      assert.deepEqual(await transport.send(noDispatch), {})
    }
    assert.equal(dispatched, 2)
    assert.deepEqual(rows.map((row) => [row.outcome, row.payload_size_bucket]), [
      ["http_error", ">32KiB"], ["missing_status", "unknown"], ["http_error", ">32KiB"], ["missing_status", "unknown"],
    ])
  })

  test("only the SDK marker on a plain options and headers object classifies size", async () => {
    const { delivery, rows, at } = harness(service, `${revision.slice(1)}\n`)
    const transport = delivery.wrap({ send(options: unknown) {
      observeSentryEncoding(options)
      at(2_147_483_649)
      return inline({ statusCode: 413 })
    }, flush: () => inline(true) })
    for (const options of [null, { headers: [] }, { headers: { "content-encoding": undefined } },
      { headers: { "content-encoding": "private-encoding" } }, new Proxy({}, { getPrototypeOf() { throw 0 } })]) {
      await transport.send(options)
      assert.equal(rows.at(-1)?.payload_size_bucket, "unknown")
      assert.equal(rows.at(-1)?.revision, "unknown")
    }
    assert.equal(rows[1].duration_ms, 2_147_483_647)
    assert.equal(sentryTransportProtocol("http://fixture.invalid"), "http:")
    assert.equal(sentryTransportProtocol("https://fixture.invalid"), "https:")
    assert.equal(sentryTransportProtocol("file:///fixture"), undefined)
    assert.equal(sentryTransportProtocol("malformed"), undefined)
  })

  test("a broken clock, classifier or recursive writer cannot replace SDK results", async () => {
    let writeAttempts = 0
    let sends = 0
    const response = { get statusCode(): number { throw new Error("fixture") } }
    const delivery = createSentryDelivery({ service, now: () => { throw new Error("clock") }, write() {
      writeAttempts++
      if (writeAttempts === 1) void transport.send(null)
      throw new Error("writer")
    } })
    const transport = delivery.wrap({
      send: () => { sends++; return inline(response) },
      flush: () => inline(true),
    })
    assert.equal(await transport.send(null), response)
    assert.equal(sends, 2) // Only the explicit extra send in the fixture.
    assert.equal(writeAttempts, 1)
    assert.deepEqual([delivery.snapshot().missing_status, delivery.snapshot().lines_suppressed], [2, 1])
    const reason = Object.freeze({ secret: "not emitted" })
    await assert.rejects(delivery.observeShutdown("flush", 2000, () => { throw reason }), (error) => error === reason)
    assert.equal(writeAttempts, 3) // Each shutdown row was attempted independently.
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
  makeTransport: (options: FixtureOptions) => { send(envelope: E): PromiseLike<{ statusCode?: number }> },
  rows: Row[],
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
  assert.equal(rows.at(-1)?.payload_size_bucket, ">32KiB")
  firstRequest.response.writeHead(400).end()
  assert.equal((await first).statusCode, 400)
  assert.equal(rows.at(-1)?.payload_size_bucket, "<=32KiB")
  const multibyte = transport.send(unicode)
  const third = await requestAt(2)
  assert.equal(third.encoding, undefined)
  third.response.writeHead(503).end()
  await multibyte
  assert.equal(rows.at(-1)?.payload_size_bucket, "<=32KiB")

  const overflow = factory({ ...options, bufferSize: 1 })
  const held = overflow.send(large)
  const heldRequest = await requestAt(3)
  assert.deepEqual(await overflow.send(small), {})
  assert.equal(rows.at(-1)?.outcome, "missing_status")
  assert.equal(rows.at(-1)?.payload_size_bucket, "unknown")
  heldRequest.response.writeHead(200).end()
  await held

  const limited = factory(options)
  const rateLimited = limited.send(large)
  const rateLimitRequest = await requestAt(4)
  rateLimitRequest.response.writeHead(429, { "retry-after": "60" }).end()
  assert.equal((await rateLimited).statusCode, 429)
  assert.deepEqual(await limited.send(small), {})
  assert.equal(rows.at(-1)?.outcome, "missing_status")
  assert.equal(rows.at(-1)?.payload_size_bucket, "unknown")

  let customCalls = 0
  const custom = factory({ ...options, httpModule: {
    request(opts, callback) {
      customCalls++
      if (typeof opts === "string" || opts instanceof URL) return http.request(opts, callback)
      return http.request(opts, callback)
    },
  } })
  const bypass = custom.send(large)
  const customRequest = await requestAt(5)
  assert.equal(customRequest.encoding, "gzip")
  customRequest.response.writeHead(413).end()
  await bypass
  assert.equal(rows.at(-1)?.payload_size_bucket, "unknown")
  assert.equal(customCalls, 1)

  const unrecognized = factory({ ...options, headers: { "content-encoding": "synthetic-encoding" } })
  const sentWithOverride = unrecognized.send(small)
  const overrideRequest = await requestAt(6)
  assert.equal(overrideRequest.encoding, "synthetic-encoding")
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
  return { factory, options, drops, makeEvent }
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
          observeSentryEncoding({ headers: { "content-encoding": "gzip" } })
          at(143.92)
          if (synchronous) throw reason
          return Promise.reject(reason)
        }, flush: () => inline(true) })
        if (synchronous) assert.throws(() => wrapped.send(envelope), (value) => value === reason)
        else await assert.rejects(Promise.resolve(wrapped.send(envelope)), (value) => value === reason)
        assert.deepEqual(rows, [{
          event: "sentry_transport_send", service: "den-api", revision: "unknown", outcome: "transport_rejected",
          status_class: "none", envelope_categories: ["trace_metric"], error_code: code, error_syscall: syscall,
          payload_size_bucket: ">32KiB", duration_ms: 143, shutting_down: false,
        }])
        assert.equal(JSON.stringify(rows).includes("private-fixture-"), false)
      }
    }
    assert.equal(getters, 0)
  })

  test("category copy is bounded, ordered, deduplicated and does not read payloads", async () => {
    const { delivery, rows } = harness()
    const wrapped = delivery.wrap({ send: () => inline({ statusCode: 413 }), flush: () => inline(true) })
    const item = [{ type: "event" }, null]
    let traversed = 0
    Object.defineProperty(item, 1, { get() { traversed++; throw new Error("body getter") } })
    const types = ["session", "span", "client_report", "log", "transaction", "trace_metric", "metric", "event", "event"]
    const items = [item, ...types.map((type) => [{ type }, "payload"])]
    await wrapped.send([{}, items])
    assert.deepEqual(rows.at(-1)?.envelope_categories, ["error", "trace_metric", "transaction", "log", "client_report", "span", "session", "other"])
    for (const envelope of [null, [{}, []], [{}, [null]], [{}, [[{}]]]]) {
      await wrapped.send(envelope)
      assert.deepEqual(rows.at(-1)?.envelope_categories, ["other"])
    }
    const truncated = Array.from({ length: 65 }, () => item)
    Object.defineProperty(truncated, 64, { get() { traversed++; throw new Error("beyond limit") } })
    await wrapped.send([{}, truncated])
    assert.deepEqual(rows.at(-1)?.envelope_categories, ["error", "other"])
    assert.equal(traversed, 0)
  })

  test("104,000 successes remain aggregate-only; failure cap, rollover and snapshots are independent", async () => {
    const { delivery, rows, at } = harness()
    type Fixture = { status?: number; encoding?: unknown; rejected?: boolean }
    const transport = delivery.wrap({ send({ status, encoding, rejected }: Fixture) {
      if (encoding !== undefined) observeSentryEncoding(encoding)
      if (rejected) throw new Error("fixture")
      return inline({ statusCode: status })
    }, flush: () => inline(true) })
    const small = { headers: {} }
    const large = { headers: { "content-encoding": "gzip" } }
    const malformed = { get headers() { throw new Error("fixture") } }
    for (let i = 0; i < 104_000; i++) void transport.send({ status: 204, encoding: small })
    assert.equal(rows.length, 0)
    for (let i = 0; i < 10; i++) assert.throws(() => transport.send({ encoding: large, rejected: true }))
    at(59_999)
    await transport.send({ encoding: malformed })
    assert.equal(rows.length, 10)
    assert.equal(delivery.snapshot().lines_suppressed, 1)
    at(60_000)
    assert.throws(() => transport.send({ encoding: small, rejected: true }))
    assert.throws(() => transport.send({ rejected: true }))
    assert.equal(rows.length, 12)
    at(899_999)
    await transport.send({ status: 413, encoding: { headers: { "content-encoding": "fixture" } } })
    assert.equal(rows.at(-1)?.payload_size_bucket, "unknown")
    const snapshot = delivery.snapshot()
    assert.notEqual(snapshot, delivery.snapshot())
    Reflect.set(snapshot, "sends", 0)
    assert.equal(delivery.snapshot().sends, 104_014)
    at(900_000)
    await transport.send({ status: 200 })
    const window = rows.at(-1)!
    assert.deepEqual(window, {
      event: "sentry_transport_window", service: "den-api", revision: "0123456789ab", window_s: 900,
      sends: 104_014, accepted: 104_000, http_error: 1, transport_rejected: 12, missing_status: 1,
      gt32k_sends: 10, gt32k_rejected: 10, le32k_sends: 104_001, le32k_rejected: 1, unknown_size_sends: 3,
      lines_suppressed: 1,
    })
    const beforeGap = rows.length
    at(3_600_000)
    await transport.send({ status: 200 })
    assert.equal(rows.length, beforeGap + 1)
    assert.equal(rows.at(-1)?.window_s, 2700)
    at(3_601_250)
    assert.equal(await delivery.observeShutdown("close", 2000, () => inline(true)), true)
    assert.equal(rows.at(-2)?.window_s, 1)
    assert.equal(rows.at(-2)?.sends, 1)
    assertKeys(rows.at(-1)!, "shutdown")
  })

  for (const mode of ["complete", "incomplete", "throw", "reject"] as const) {
    test(`close ${mode} preserves its result and emits a final window first`, async () => {
      const { delivery, rows, at } = harness()
      const pending = Promise.withResolvers<{ statusCode: number }>()
      const send = delivery.wrap({ send: () => pending.promise, flush: () => inline(true) }).send(null)
      const reason = { message: "private-close-fixture" }
      const result = Promise.withResolvers<boolean>()
      let calls = 0
      const close = delivery.observeShutdown("close", 2000, () => {
        calls++
        if (mode === "throw") { at(17.9); throw reason }
        return result.promise
      })
      if (mode !== "throw") {
        assert.equal(rows.length, 0)
        pending.resolve({ statusCode: 503 })
        await send
        assert.equal(rows[0].shutting_down, true)
        at(17.9)
        if (mode === "reject") result.reject(reason)
        else result.resolve(mode === "complete")
      }
      if (mode === "throw" || mode === "reject") await assert.rejects(close, (error) => error === reason)
      else assert.equal(await close, mode === "complete")
      assert.equal(calls, 1)
      assertKeys(rows.at(-2)!, "window")
      assert.equal(rows.at(-2)?.sends, mode === "throw" ? 0 : 1)
      assert.deepEqual(rows.at(-1), {
        event: "sentry_shutdown_flush", service: "den-api", revision: "0123456789ab", sdk_call: "close",
        timeout_ms: 2000, result: mode === "throw" || mode === "reject" ? "rejected" : mode, duration_ms: 17,
      })
    })
  }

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
    const sdk = await import("@sentry/hono/node")
    const runtime = await import("../src/observability/runtime.js")
    await runtime.initializeObservability()
    const client = sdk.getClient()
    assert.ok(client)
    const checkSideEffects = watchSdkSideEffects(t, sdk, client)
    const rows = captureDeliveryRows(t)
    const { factory, options, drops, makeEvent } = await exerciseRealTransport(t, client.getOptions().transport, rows)
    const reset = await loopback(t, (request) => request.socket.destroy())
    const failed = factory({ ...options, url: reset })
    await assert.rejects(Promise.resolve(failed.send(makeEvent("synthetic"))), { code: "ECONNRESET" })
    assert.deepEqual(drops.at(-1)?.slice(0, 2), ["network_error", "error"])
    const dropCount = drops.length
    await assert.rejects(Promise.resolve(failed.send([{}, [[{ type: "client_report" }, "synthetic"]]])), { code: "ECONNRESET" })
    assert.equal(drops.length, dropCount)
    checkSideEffects()
    assert.equal(sdkRequests, 0)
    assert.equal(await runtime.shutdownObservability(), undefined)
    assert.equal(rows.at(-1)?.sdk_call, "close")
    assert.equal(rows.at(-1)?.result, "complete")
    const window = rows.at(-2)!
    assertKeys(window, "window")
    assert.deepEqual([window.sends, window.gt32k_sends, window.le32k_sends, window.unknown_size_sends, window.le32k_rejected], [11 + sdkRequests, 3, 4 + sdkRequests, 4, 2], JSON.stringify(rows))
  })
}

// Gateway imports the shared fixtures without registering Den's service-specific tests.
if (process.argv[1] === fileURLToPath(import.meta.url)) registerDenTests()
