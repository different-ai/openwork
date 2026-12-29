import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { test } from "node:test"
import descriptor from "../workerd/echo.json" with { type: "json" }
import { Fault } from "../../protocol.mjs"
import { remoteBackend, workerdBackend } from "../transports.mjs"

const origin = "https://service.example:8443"
const token = "fixture-only"
const call = {
  protocol: "openwork.backend.v1", id: "echo", revision: "1", name: "echo",
  requestId: "run1", input: { text: "Hello" }, permissions: [],
  actor: { organizationId: "org", installationId: "install", memberId: "member", actorId: "agent", kind: "agent" },
}
const success = { requestId: call.requestId, result: call.input.text }
const headers = { "Content-Type": "application/json; charset=utf-8" }
const fault = (code = "backend_failed", status = 502) => error => {
  assert.ok(error instanceof Fault)
  assert.equal(error.code, code)
  assert.equal(error.status, status)
  assert.doesNotMatch(error.message, /private|fixture-only/)
  assert.equal(error.cause, undefined)
  return true
}

test("remote backend uses a real loopback service and never follows a redirect", async t => {
  const seen = []
  const server = createServer(async (req, res) => {
    let body = ""
    for await (const chunk of req) body += chunk
    seen.push([req.method, req.url, req.headers.authorization, req.headers.cookie, body])
    if (seen.length > 2) return res.writeHead(307, { location: "/unexpected" }).end()
    res.writeHead(200, headers).end(JSON.stringify(req.method === "GET" ? descriptor : success))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => { server.close(); server.closeAllConnections() })
  const backend = remoteBackend({ origin: "http://127.0.0.1:" + server.address().port, token })
  assert.deepEqual(await backend.describe(), descriptor)
  assert.equal(await backend.invoke(call), call.input.text)
  await assert.rejects(backend.invoke(call), fault())
  assert.deepEqual(seen, [
    ["GET", "/v1/describe", "Bearer " + token, undefined, ""],
    ["POST", "/v1/invoke", "Bearer " + token, undefined, JSON.stringify(call)],
    ["POST", "/v1/invoke", "Bearer " + token, undefined, JSON.stringify(call)],
  ])
})

test("operator configuration requires an origin or service, a bearer token and a finite deadline", () => {
  const invalid = fault("invalid_backend", 400)
  for (const url of [
    "http://localhost", "http://127.1", "http://2130706433", "http://127.0.0.2", "http://[::2]", "http://example.org",
    "http://0177.0.0.1", "https://user:private@example.org", "https://@example.org", "https://example.org?x",
    "https://example.org#", origin + "/path", origin + "/../", origin + "\\bad", "file:///tmp", "https://bad:99999", {},
  ]) assert.throws(() => remoteBackend({ origin: url, token }), invalid)
  for (const url of [origin, origin + "/", "http://[::1]:8040/", "http://127.0.0.1"]) {
    assert.doesNotThrow(() => remoteBackend({ origin: url, token }))
  }
  for (const options of [
    { token: "" }, { token: "private\r\nx-header: private" }, { token: null }, { token: 5 }, { fetch: false },
    { timeoutMs: -1 }, { timeoutMs: 0 }, { timeoutMs: Infinity }, { timeoutMs: 300_001 }, { timeoutMs: 0.5 },
  ]) assert.throws(() => remoteBackend({ origin, token, ...options }), invalid)
  assert.throws(() => workerdBackend({ token, service: {} }), invalid)
  assert.throws(() => workerdBackend({ service: { fetch() {} } }), invalid)
})

const transports = [
  ["remote", origin, (fetch, timeoutMs) => remoteBackend({ origin: origin + "/", token, fetch, timeoutMs })],
  ["workerd", "https://backend.invalid", (fetch, timeoutMs) => {
    const service = { fetch(request) { assert.equal(this, service); return fetch(request) } }
    return workerdBackend({ service, token, timeoutMs })
  }],
]

for (const [name, target, create] of transports) {
  test(name + " pins the destination, omits ambient credentials and preserves actor and permissions", async () => {
    const seen = []
    const backend = create(async request => {
      seen.push(request)
      return Response.json(request.method === "GET" ? descriptor : success)
    })
    const options = { origin: "https://other.example", headers: { Cookie: "private" }, token: "private" }
    assert.deepEqual(await backend.describe(options), descriptor)
    assert.equal(await backend.invoke(call, options), success.result)
    assert.deepEqual(seen.map(req => [req.method, req.url]), [["GET", target + "/v1/describe"], ["POST", target + "/v1/invoke"]])
    for (const req of seen) {
      assert.equal(req.headers.get("authorization"), "Bearer " + token)
      assert.equal(req.credentials, "omit")
      assert.equal(req.headers.has("cookie"), false)
      assert.equal(req.cache, "no-store")
      assert.equal(req.redirect, "manual")
    }
    assert.equal(seen[1].headers.get("content-type"), "application/json")
    assert.deepEqual(await seen[1].json(), call)
  })

  test(name + " only unwraps exact matching response envelopes, including nullable results", async () => {
    for (const value of [{}, [], null, true, { ...success, extra: "private" }, { ...success, requestId: "run2" },
      { requestId: "run1" }, { result: "private" }, { ...success, requestId: 1 }]) {
      await assert.rejects(create(() => Response.json(value)).invoke(call), fault())
    }
    for (const result of [null, 0, false, ["ok"], { answer: true }]) {
      assert.deepEqual(await create(() => Response.json({ ...success, result })).invoke(call), result)
    }
    let dispatched = false
    const backend = create(() => { dispatched = true })
    await assert.rejects(backend.invoke({}), fault("invalid", 400))
    for (const requestId of ["", " ", "a".repeat(97), ":first"]) {
      await assert.rejects(backend.invoke({ ...call, requestId }), fault("invalid", 400))
    }
    await assert.rejects(backend.invoke({ ...call, input: { text: "x".repeat(1_048_576) } }), fault("too_large", 413))
    assert.equal(dispatched, false)
  })

  test(name + " sanitizes rejected responses, malformed JSON, invalid UTF-8 and transport failures", async () => {
    for (const status of [202, 206, 301, 401, 403, 404, 429, 500]) {
      let read = false, cancelled = false
      const stream = new ReadableStream({ pull() { read = true }, cancel() { cancelled = true } }, { highWaterMark: 0 })
      await assert.rejects(create(() => new Response(stream, { headers, status })).describe(), fault())
      assert.equal(read, false)
      assert.equal(cancelled, true)
    }
    for (const fetch of [
      () => new Response('{"id":"private","id":"other"}', { headers }),
      () => new Response('{"id":"one","\\u0069d":"other"}', { headers }),
      () => new Response("private", { headers }), () => new Response("{}"), () => Response.json([]),
      () => new Response(new Uint8Array([123, 34, 255, 34, 58, 49, 125]), { headers }),
      () => new Response(null, { status: 204 }), () => { throw new Fault(500, "private", "private " + token) },
      () => Promise.reject(new Error("private " + token)),
    ]) await assert.rejects(create(fetch).describe(), fault())
  })

  test(name + " bounds actual streamed bytes and decodes characters split between chunks", async () => {
    const utf8 = new TextEncoder()
    const payload = utf8.encode(JSON.stringify({ text: "a".repeat(1_048_576 - 14) + "€" }))
    assert.equal(payload.length, 1_048_576)
    let stopped = false
    const stream = extra => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(payload.subarray(0, -3))
        controller.enqueue(payload.subarray(-3))
        if (extra) controller.enqueue(utf8.encode(" "))
        else controller.close()
      },
      cancel() { stopped = true },
    }), { headers })
    assert.equal((await create(() => stream(false)).describe()).text.at(-1), "€")
    await assert.rejects(create(() => stream(true)).describe(), fault())
    assert.equal(stopped, true)
    await assert.rejects(create(() => new Response("{}", { headers: { ...headers, "Content-Length": "1048577" } })).describe(), fault())
  })

  test(name + " propagates cancellation before dispatch, during fetch and while reading a body", async () => {
    const cancelled = fault("cancelled", 409)
    const controller = new AbortController()
    let request
    const late = Promise.withResolvers()
    const backend = create(req => { request = req; return late.promise })
    const pending = backend.invoke(call, { signal: controller.signal })
    controller.abort(new Error("private reason"))
    await assert.rejects(pending, cancelled)
    assert.ok(request.signal.aborted)
    const discarded = Promise.withResolvers()
    late.resolve(new Response(new ReadableStream({ cancel() { discarded.resolve() } }), { headers }))
    await discarded.promise
    request = undefined
    await assert.rejects(backend.describe({ signal: controller.signal }), cancelled)
    assert.equal(request, undefined)

    const reading = Promise.withResolvers()
    const next = new AbortController()
    let stopped = false
    const stream = new ReadableStream({ pull() { reading.resolve() }, cancel() { stopped = true } }, { highWaterMark: 0 })
    const description = create(() => new Response(stream, { headers })).describe({ signal: next.signal })
    await reading.promise
    next.abort()
    await assert.rejects(description, cancelled)
    assert.equal(stopped, true)
  })

  test(name + " enforces the deadline for both an unresponsive binding and a stalled stream", async () => {
    let request
    const timeout = fault("backend_timeout", 504)
    await assert.rejects(create(req => { request = req; return new Promise(() => {}) }, 20).describe(), timeout)
    assert.ok(request.signal.aborted)
    let stopped = false
    const stream = new ReadableStream({ cancel() { stopped = true } })
    await assert.rejects(create(() => new Response(stream, { headers }), 20).invoke(call), timeout)
    assert.equal(stopped, true)
  })
}
