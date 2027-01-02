import assert from "node:assert/strict"
import test from "node:test"
import { appLogger } from "../src/observability/logger.ts"
import { chatCellDeps, chatCellEngineRequest } from "../src/remote-sessions/chat-cell.ts"

const scope = { organizationId: "org_fixture", userId: "user_one" }
const origin = "http://127.0.0.1:41990"
const token = "test-cell-token"
const event = new TextEncoder().encode("data: {\"type\":\"session.updated\"}\n\n")

function mockCell(t, fetch, modelId = "local-test") {
  for (const [key, value] of Object.entries({
    OPENWORK_CHAT_CELL_URL: origin, OPENWORK_CHAT_CELL_TOKEN: token, OPENWORK_CHAT_MODEL_ID: modelId,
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
  for (const path of ["/api", "/computers", "/internal/history", "/api//event", "/api/../live", "/api/v1..2", "/api/%2e./live", "/api/./event", "/api/%2Fsession", "/api/%5csession", "/api/\\event", "/api/session?other=1", "/api/session#fragment"]) {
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

const catalogUnavailable = {
  error: "cloud_catalog_unavailable", message: "Couldn’t load the Cloud chat models. Try again.", retryable: true,
}
const runtimeFailed = {
  error: "cloud_runtime_failed", message: "The Cloud chat service couldn’t complete the request. Try again.", retryable: true,
}
const runtimeUnreachable = {
  error: "cloud_runtime_unreachable", message: "Couldn’t reach Cloud chats on this deployment. Try again.", retryable: true,
}

function failureLog(kind, status, method, pathKind) {
  return ["cloud_chat_cell_request_failed", {
    kind, cell_status: status, method, path_kind: pathKind, organization_id: scope.organizationId,
  }]
}

test("cell auth and server failures return a safe status error and log once", async t => {
  let upstream
  mockCell(t, () => upstream)
  const warn = t.mock.method(appLogger, "warn", () => {})
  const cases = [
    Response.json({ error: "cloud_catalog_unavailable", private: token }, { status: 401 }),
    Response.json({ error: "cloud_catalog_unavailable", private: token }, { status: 500 }),
    Response.json({ error: "private upstream detail" }, { status: 503 }),
    new Response("malformed JSON", { status: 503 }),
    new Response(new ReadableStream({ start: controller => controller.error(new Error("lost body")) }), { status: 503 }),
  ]
  for (upstream of cases) {
    const result = await chatCellEngineRequest(scope, { method: "GET", path: "/api/event", search: "?cursor=private" })
    assert.equal(result.status, 503)
    assert.equal(result.headers.get("x-accel-buffering"), null)
    assert.deepEqual(await result.json(), runtimeFailed)
  }
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), cases.map(({ status }) => failureLog("cell_status", status, "GET", "/api/event")))
})

test("only the recognized cell 503 is normalized; other 4xx responses still pass through", async t => {
  let status = 503
  const body = { error: "cloud_catalog_unavailable", message: "private upstream detail", retryable: false }
  mockCell(t, () => Response.json(status === 503 ? body : { error: "no_models_available" }, { status }))
  const warn = t.mock.method(appLogger, "warn", () => {})
  const request = { method: "POST", path: "/api/session/ses_fixture/prompt" }
  for (const retryable of [false, undefined, true]) {
    body.retryable = retryable
    const catalog = await chatCellEngineRequest(scope, request)
    assert.equal(catalog.status, 503)
    assert.deepEqual(await catalog.json(), { ...catalogUnavailable, retryable: retryable === true })
  }
  status = 409
  const noModels = await chatCellEngineRequest(scope, request)
  assert.equal(noModels.status, 409)
  assert.deepEqual(await noModels.json(), { error: "no_models_available" })
  assert.equal(warn.mock.callCount(), 0)
})

test("network failures and cell timeouts are unreachable; caller abort still propagates", async t => {
  let kind = "unreachable"
  let timeout
  t.mock.method(AbortSignal, "timeout", () => {
    timeout = new AbortController()
    return timeout.signal
  })
  const caller = new AbortController()
  mockCell(t, (_url, init) => {
    if (kind === "unreachable") throw new Error(`private detail: ${token}`)
    if (kind === "caller") caller.abort()
    else timeout.abort(new DOMException("timed out", "TimeoutError"))
    init.signal.throwIfAborted()
  })
  const warn = t.mock.method(appLogger, "warn", () => {})
  const request = { method: "POST", path: "/api/session/ses_fixture/prompt", search: "?cursor=private", signal: caller.signal }
  for (kind of ["unreachable", "timeout"]) {
    const result = await chatCellEngineRequest(scope, request)
    assert.equal(result.status, 503)
    assert.deepEqual(await result.json(), runtimeUnreachable)
  }
  kind = "caller"
  await assert.rejects(chatCellEngineRequest(scope, request), { name: "AbortError" })
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [
    failureLog("unreachable", null, "POST", "/api/session/:id/prompt"),
    failureLog("timeout", null, "POST", "/api/session/:id/prompt"),
  ])
})

test("managed turns classify catalog failures without fetching; create preserves the original error", async t => {
  const downstream = mockCell(t, () => assert.fail("unexpected cell request"), "gwm_fixture")
  const noModels = {
    error: "no_models_available",
    message: "No models are available to you for Cloud chats. Ask an admin for model access.",
  }
  const notConfigured = {
    error: "cloud_model_not_configured",
    message: "Cloud chats don’t have a model configured. Contact an admin.",
    retryable: false,
  }
  for (const [code, status, body] of [
    [noModels.error, 409, noModels],
    [notConfigured.error, 503, notConfigured],
    [catalogUnavailable.error, 503, catalogUnavailable],
    [undefined, 503, catalogUnavailable],
  ]) {
    const error = Object.assign(new Error("private catalog detail"), { code })
    const deps = chatCellDeps({}, async () => { throw error })
    const result = await deps.sendCloudChatTurn(scope, {
      sessionId: "ses_fixture", messageId: "msg_fixture", prompt: "Test prompt", expectedBindingRevision: null,
      model: { providerId: "openwork", modelId: "gwm_fixture" },
    })
    assert.equal(result.status, status)
    assert.deepEqual(await result.json(), body)
    const resolved = await deps.resolveRuntime(scope)
    assert.equal(resolved.ok, true)
    await assert.rejects(deps.createClient(resolved.runtime).createThread({ title: "Test chat" }), actual => actual === error)
  }
  assert.equal(downstream.mock.callCount(), 0)
})

test("Cloud project reads and writes require the member's Chat and Projects setting", async t => {
  const downstream = mockCell(t, () => Response.json({}))
  for (const method of ["GET", "POST"]) {
    const request = { method, path: "/api/chat-projects", search: method === "GET" ? "?revision=1" : "" }
    for (const chatAndProjects of [undefined, false]) {
      const response = await chatCellEngineRequest({ ...scope, chatAndProjects }, request)
      assert.equal(response.status, 404)
      assert.equal((await response.json()).feature, "chatAndProjects")
    }
    assert.equal((await chatCellEngineRequest({ ...scope, chatAndProjects: true }, request)).status, 200)
  }
  assert.equal(downstream.mock.callCount(), 2)
})

test("only enabled Cloud turns request project instructions", async t => {
  const downstream = mockCell(t, () => Response.json({}))
  const deps = chatCellDeps({})
  for (const chatAndProjects of [undefined, false, true]) {
    await deps.sendCloudChatTurn({ ...scope, chatAndProjects }, { sessionId: "ses_fixture", messageId: "msg_fixture", prompt: "Hello" })
    const headers = new Headers(downstream.mock.calls.at(-1).arguments[1].headers)
    assert.equal(headers.get("x-openwork-chat-projects"), chatAndProjects ? "1" : null)
  }
})
