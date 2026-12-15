import assert from "node:assert/strict"
import { Server } from "node:http"
import { Readable } from "node:stream"
import test from "node:test"
import { modelOptions } from "./model.mjs"
import { startTestModel } from "./test-model.mjs"

const env = {
  OPENWORK_CHAT_MODEL_URL: "http://127.0.0.1:12345/v1/",
  OPENWORK_CHAT_MODEL_ID: "local-test",
  OPENWORK_CHAT_MODEL_KEY: "local-only",
}
const url = "http://127.0.0.1:12345/v1/chat/completions"

function input(model = "local-test") {
  return { method: "POST", body: JSON.stringify({ model, stream: true }), headers: { authorization: "Bearer untrusted", cookie: "untrusted" } }
}

test("the workerd model adapter uses only the configured model endpoint and key", async t => {
  const adapter = modelOptions(env)
  const { providers, model } = adapter.config
  assert.deepEqual(model, { providerID: "openwork", model: "local-test" })
  assert.deepEqual(Object.keys(providers.openwork.models), ["local-test"])
  assert.equal(providers.openwork.settings.baseURL, "http://127.0.0.1:12345/v1")
  const stream = new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  const outbound = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "http://127.0.0.1:12345/v1/chat/completions")
    assert.equal(init.method, "POST")
    assert.equal(init.redirect, "manual")
    assert.deepEqual(JSON.parse(init.body), { model: "local-test", stream: true })
    assert.equal(init.headers.authorization, "Bearer local-only")
    assert.equal(init.headers.cookie, undefined)
    return stream
  })
  for (const other of ["https://example.invalid/v1/chat/completions", `${url}?extra=1`, `${url}/extra`]) {
    assert.equal((await adapter.fetch(other, input())).status, 403)
  }
  assert.equal((await adapter.fetch(url, input("different-model"))).status, 403)
  assert.equal((await adapter.fetch(url, { method: "POST", body: "invalid JSON" })).status, 400)
  assert.equal((await adapter.fetch(url)).status, 403)
  assert.equal(outbound.mock.callCount(), 0)
  assert.equal(await adapter.fetch(new Request(url, input())), stream)
  assert.equal(outbound.mock.callCount(), 1)
  outbound.mock.mockImplementation(async () => Response.redirect("https://example.invalid/", 307))
  assert.equal((await adapter.fetch(url, input())).status, 502)
  assert.equal(outbound.mock.callCount(), 2)
})

test("model URL fails closed when unset, plaintext off-loopback, or ambiguous", () => {
  for (const value of ["", "http://example.invalid/v1", "http://user:pass@localhost/v1", "http://localhost/v1?other", "http://localhost/v1#other"]) {
    assert.throws(() => modelOptions({ ...env, OPENWORK_CHAT_MODEL_URL: value }), /Cloud chat model/)
  }
})

test("managed model calls only the Den service as the configured owner", async t => {
  const managed = {
    OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:9999/",
    OPENWORK_CHAT_DEN_TOKEN: "service-test-token",
    OPENWORK_CHAT_MODEL_ID: "gwm_test-alias",
  }
  const adapter = modelOptions(managed, "org_owner:user_current")
  const baseURL = "http://127.0.0.1:9999/v1/internal/cloud-chats"
  const endpoint = `${baseURL}/chat/completions`
  assert.equal(adapter.config.providers.openwork.settings.baseURL, baseURL)
  assert.doesNotMatch(JSON.stringify(adapter.config), /service-test-token/)
  const outbound = t.mock.method(globalThis, "fetch", async (address, init) => {
    assert.equal(address, endpoint)
    assert.equal(init.headers.authorization, "Bearer service-test-token")
    assert.equal(init.headers["x-openwork-chat-owner"], "org_owner:user_current")
    assert.equal(init.redirect, "manual")
    return new Response("data: [DONE]\n\n")
  })
  const request = input("gwm_test-alias")
  request.headers["x-openwork-chat-owner"] = "org_invalid:user_other"
  assert.equal((await adapter.fetch(`${baseURL}/responses`, request)).status, 403)
  assert.equal((await adapter.fetch(endpoint, input("other-alias"))).status, 403)
  assert.equal(outbound.mock.callCount(), 0)
  assert.equal((await adapter.fetch(endpoint, request)).status, 200)
  assert.equal(outbound.mock.callCount(), 1)
  assert.throws(() => modelOptions(managed), /Cloud chat model/)
  assert.throws(() => modelOptions({ ...managed, OPENWORK_CHAT_DEN_URL: `${baseURL}/` }, "org_owner:user_current"), /Cloud chat model/)
  assert.throws(() => modelOptions({ ...managed, OPENWORK_CHAT_DEN_TOKEN: "" }, "org_owner:user_current"), /Cloud chat model/)
  assert.throws(() => modelOptions({ ...managed, OPENWORK_CHAT_MODEL_URL: "" }, "org_owner:user_current"), /Cloud chat model/)
  assert.equal(modelOptions({ ...managed, ...env }).config.providers.openwork.settings.baseURL, env.OPENWORK_CHAT_MODEL_URL.slice(0, -1))
})

test("test model emits deterministic SSE and relays the supplied read result", async t => {
  let handler
  t.mock.method(Server.prototype, "listen", function (port, host) {
    assert.equal(port, 0)
    assert.equal(host, "127.0.0.1")
    handler = this.listeners("request")[0]
    queueMicrotask(() => this.emit("listening"))
    return this
  })
  t.mock.method(Server.prototype, "address", () => ({ port: 12345 }))
  t.mock.method(Server.prototype, "close", callback => callback())
  const fixture = await startTestModel()
  t.after(() => fixture.close())
  assert.equal(fixture.url, "http://127.0.0.1:12345/v1")

  async function request(messages, options = {}) {
    const req = Readable.from([Buffer.from(JSON.stringify({ model: "local-test", stream: true, messages, ...options }))])
    req.url = "/v1/chat/completions"
    req.method = "POST"
    const chunks = []
    let status, headers
    await handler(req, {
      writeHead(code, head) { status = code; headers = head },
      write(chunk) { chunks.push(chunk) },
      end(chunk) { chunks.push(chunk) },
    })
    if (status !== 200) return { status }
    assert.match(headers["content-type"], /^text\/event-stream/)
    const events = chunks.join("").trim().split("\n\n")
    assert.equal(events.pop(), "data: [DONE]")
    return events.map(event => JSON.parse(event.slice(6)).choices[0])
  }

  const echo = [{ role: "user", content: [{ type: "text", text: "demonstration marker" }] }]
  const expectedEcho = await request(echo)
  assert.deepEqual(await request(echo), expectedEcho)
  assert.equal(expectedEcho[1].delta.content, "Echo: demonstration marker")
  assert.equal(expectedEcho[2].finish_reason, "stop")
  const marker = await request([{ role: "user", content: "Echo exactly this marker: proof-123" }])
  assert.equal(marker[1].delta.content, "proof-123")

  const read = { role: "user", content: "Please read `/shared/notes.txt`." }
  const events = await request([read], { tools: [{ type: "function", function: { name: "read" } }] })
  assert.equal(events[2].finish_reason, "tool_calls")
  const [call] = events[1].delta.tool_calls
  assert.equal(call.function.name, "read")
  assert.deepEqual(JSON.parse(call.function.arguments), { path: "/shared/notes.txt" })
  const assistant = { role: "assistant", tool_calls: [call] }
  for (const content of ["laptop marker\nline 2", "studio marker", "Permission denied"]) {
    const tool = { role: "tool", content, tool_call_id: call.id }
    const result = await request([read, assistant, tool])
    assert.equal(result[1].delta.content, content)
    assert.equal(result[2].finish_reason, "stop")
    const next = await request([read, assistant, tool, ...echo])
    assert.equal(next[1].delta.content, "Echo: demonstration marker")
  }
  assert.deepEqual(await request(echo, { model: "different" }), { status: 404 })
  assert.deepEqual(await request(echo, { stream: false }), { status: 400 })
})
