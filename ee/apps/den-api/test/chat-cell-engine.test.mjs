import assert from "node:assert/strict"
import test from "node:test"
import { chatCellEngineRequest } from "../src/remote-sessions/chat-cell.ts"

const scope = { organizationId: "org_fixture", userId: "user_one" }
const origin = "http://127.0.0.1:41990"
const token = "test-cell-token"
const event = new TextEncoder().encode("data: {\"type\":\"session.updated\"}\n\n")

function mockCell(t, fetch) {
  for (const [key, value] of Object.entries({
    OPENWORK_CHAT_CELL_URL: origin, OPENWORK_CHAT_CELL_TOKEN: token, OPENWORK_CHAT_MODEL_ID: "local-test",
  })) {
    const original = process.env[key]
    t.after(() => {
      if (original === undefined) delete process.env[key]
      else process.env[key] = original
    })
    process.env[key] = value
  }
  return t.mock.method(globalThis, "fetch", fetch)
}

test("engine path and method guards reject malformed requests before contacting the cell", async t => {
  const downstream = mockCell(t, () => assert.fail("unexpected cell request"))
  for (const path of ["/api", "/computers", "/api//event", "/api/../live", "/api/v1..2", "/api/%2e./live", "/api/./event", "/api/%2Fsession", "/api/%5csession", "/api/\\event", "/api/session?other=1", "/api/session#fragment"]) {
    const result = await chatCellEngineRequest(scope, { method: "GET", path })
    assert.equal(result.status, 400, path)
  }
  for (const method of ["HEAD", "OPTIONS", "PUT", "TRACE"]) {
    const result = await chatCellEngineRequest(scope, { method, path: "/api/session" })
    assert.equal(result.status, 405, method)
    assert.equal(result.headers.get("allow"), "GET, POST, PATCH, DELETE")
  }
  assert.equal(downstream.mock.callCount(), 0)
})

test("native path, query and JSON pass through without exposing private headers", async t => {
  const downstream = mockCell(t, () => new Response("{\"data\":true}", {
    headers: { "Content-Type": "application/json", "Set-Cookie": "private=cookie", "X-Private-Cell": origin },
  }))
  const query = "?cursor=a%2Fb+c&limit=12&cursor=second%20value"
  const body = '{ "name": "Renamed" }'
  const result = await chatCellEngineRequest(scope, {
    method: "PATCH", path: "/api/session/ses_fixture", search: query,
    body: new Response(body).body, contentType: "application/json; charset=utf-8",
  })
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), { data: true })
  assert.deepEqual(Object.fromEntries(result.headers), { "cache-control": "no-store", "content-type": "application/json" })
  const [url, init] = downstream.mock.calls[0].arguments
  assert.equal(url, `${origin}/api/session/ses_fixture${query}`)
  assert.equal(init.method, "PATCH")
  assert.equal(init.redirect, "error")
  assert.equal(new TextDecoder().decode(init.body), body)
  assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
    accept: "application/json", authorization: `Bearer ${token}`,
    "content-type": "application/json; charset=utf-8", "x-openwork-chat-owner": "org_fixture:user_one",
    "x-openwork-chat-surface": "member",
  })
})

test("event chunks stream immediately and client disconnect aborts the upstream", async t => {
  const requestedTimeouts = []
  const timeout = AbortSignal.timeout
  t.mock.method(AbortSignal, "timeout", ms => { requestedTimeouts.push(ms); return timeout(ms) })
  let upstream
  const downstream = mockCell(t, (_url, { signal }) => {
    upstream = new ReadableStream({
      start(controller) {
        controller.enqueue(event)
        signal.addEventListener("abort", () => controller.error(signal.reason), { once: true })
      },
    })
    return new Response(upstream, { headers: { "content-type": "text/event-stream; charset=utf-8" } })
  })
  const client = new AbortController()
  const result = await chatCellEngineRequest(scope, { method: "GET", path: "/api/event", signal: client.signal })
  assert.equal(result.status, 200)
  assert.equal(result.body, upstream)
  assert.deepEqual(requestedTimeouts, [300_000])
  assert.deepEqual(Object.fromEntries(result.headers), {
    "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no",
  })
  const [, init] = downstream.mock.calls[0].arguments
  assert.equal(new Headers(init.headers).get("accept"), "text/event-stream")
  const reader = result.body.getReader()
  assert.deepEqual(await reader.read(), { done: false, value: event })
  const pendingRead = reader.read()
  client.abort()
  await assert.rejects(pendingRead, { name: "AbortError" })
  assert.equal(init.signal.aborted, true)
})

function sizedJson(size, onCancel) {
  const encoder = new TextEncoder()
  const payload = encoder.encode(`"${"a".repeat(size - 2)}"`)
  let offset = 0
  return new ReadableStream({
    pull(controller) {
      if (offset === payload.length) controller.close()
      else {
        const chunk = payload.subarray(offset, offset + 128 * 1024)
        offset += chunk.byteLength
        controller.enqueue(chunk)
      }
    },
    cancel: onCancel,
  }, { highWaterMark: 0 })
}

test("body caps count actual bytes without forwarding any oversize request", async t => {
  const requestedTimeouts = []
  const timeout = AbortSignal.timeout
  t.mock.method(AbortSignal, "timeout", ms => { requestedTimeouts.push(ms); return timeout(ms) })
  const downstream = mockCell(t, () => new Response(null, { status: 204 }))
  const limits = [["/api/session", 512 * 1024], ["/api/session/ses_fixture/prompt", 30 * 1024 * 1024]]
  for (const [path, limit] of limits) {
    const request = { method: "POST", path, search: "?test=1" }
    const onCancel = t.mock.fn()
    const tooLarge = await chatCellEngineRequest(scope, { ...request, body: sizedJson(limit + 1, onCancel) })
    assert.equal(tooLarge.status, 413)
    assert.equal(onCancel.mock.callCount(), 1)
    const forwarded = await chatCellEngineRequest(scope, { ...request, body: sizedJson(limit) })
    assert.equal(forwarded.status, 204)
  }
  assert.deepEqual(downstream.mock.calls.map(({ arguments: [, init] }) => init.body.byteLength), limits.map(([, size]) => size))
  assert.deepEqual(requestedTimeouts, [10_000, 90_000])
})

test("cell auth and server failures return the shared unavailable response", async t => {
  let status = 401
  mockCell(t, () => Response.json({ private: origin }, { status }))
  for (status of [401, 500, 503]) {
    const result = await chatCellEngineRequest(scope, { method: "GET", path: "/api/event" })
    assert.equal(result.status, 503)
    assert.equal(result.headers.get("x-accel-buffering"), null)
    assert.deepEqual(await result.json(), {
      error: "cloud_runtime_unreachable", message: "Couldn’t reach Cloud chats on this deployment. Try again.", retryable: true,
    })
  }
})
