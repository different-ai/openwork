import assert from "node:assert/strict"
import test from "node:test"
import { chatCellDeps, chatCellRequest } from "../src/remote-sessions/chat-cell.ts"
import { cloudChatOperation } from "../src/remote-sessions/cloud-chats.ts"

const scope = { organizationId: "org_fixture", userId: "user_one" }
const chat = { title: "Planning", sessionId: "ses_fixture" }
const env = {
  OPENWORK_CHAT_CELL_URL: "http://127.0.0.1:41990",
  OPENWORK_CHAT_CELL_TOKEN: "test-cell-token",
  OPENWORK_CHAT_MODEL_ID: "local-test",
}
const legacy = {
  getOpenWorkWebAccess: async () => ({ hasAccess: true }),
  resolveRuntime: () => { assert.fail("legacy runtime was called") },
  createClient: () => { assert.fail("legacy client was called") },
}

function configure(t, overrides = {}) {
  for (const [name, value] of Object.entries({ ...env, ...overrides })) {
    const original = process.env[name]
    t.after(() => {
      if (original === undefined) delete process.env[name]
      else process.env[name] = original
    })
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

function headers(init, owner) {
  assert.equal(init.redirect, "error")
  const forwarded = new Headers(init.headers)
  assert.equal(forwarded.get("authorization"), `Bearer ${env.OPENWORK_CHAT_CELL_TOKEN}`)
  assert.equal(forwarded.get("x-openwork-chat-owner"), owner)
  assert.equal(forwarded.get("cookie"), null)
  assert.equal(forwarded.get("x-openwork-host-token"), null)
}

test("V2 create and list use the native path and the resolved owner, never legacy", async (t) => {
  configure(t)
  const expectedCreate = { id: chat.sessionId, title: chat.title, model: { providerID: "openwork", id: "local-test" } }
  const requests = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const endpoint = new URL(url)
    const owner = new Headers(init.headers).get("x-openwork-chat-owner")
    assert.equal(endpoint.origin, env.OPENWORK_CHAT_CELL_URL)
    assert.equal(endpoint.pathname, "/api/session")
    requests.push([owner, init.method])
    if (init.method === "POST") {
      headers(init, "org_fixture:user_one")
      assert.deepEqual(JSON.parse(init.body), expectedCreate)
      if (requests.length === 1) throw new Error("lost receipt")
      return Response.json({ data: { id: chat.sessionId, title: chat.title } })
    }
    assert.equal(endpoint.searchParams.get("cursor"), "opaque+/=")
    headers(init, "org_fixture:user_two")
    return Response.json({ data: [] })
  })
  const deps = chatCellDeps(legacy)
  assert.equal(deps.cloudAvailable(), true)
  assert.equal(deps.getOpenWorkWebAccess, legacy.getOpenWorkWebAccess)
  assert.equal((await cloudChatOperation(scope, { kind: "create", chat }, deps)).status, 503)
  assert.deepEqual(await cloudChatOperation(scope, { kind: "create", chat }, deps), { status: 200, payload: chat })
  assert.deepEqual(await cloudChatOperation({ ...scope, userId: "user_two" }, { kind: "list", cursor: "opaque+/=" }, deps), {
    status: 200, payload: { chats: [], nextCursor: null },
  })
  assert.deepEqual(requests, [["org_fixture:user_one", "POST"], ["org_fixture:user_one", "POST"], ["org_fixture:user_two", "GET"]])
})

test("computer requests forward only the service identity and reject unrelated paths", async (t) => {
  configure(t)
  const body = JSON.stringify({ computerId: null, revision: null })
  const downstream = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, `${env.OPENWORK_CHAT_CELL_URL}/binding/${chat.sessionId}`)
    assert.equal(init.method, "PUT")
    assert.equal(init.body, body)
    headers(init, "org_fixture:user_one")
    return Response.json({ computerId: null, revision: null, label: null, folder: null })
  })
  const valid = await chatCellRequest(scope, `/binding/${chat.sessionId}`, {
    method: "PUT", body, redirect: "follow", headers: {
      authorization: "Bearer unwanted", cookie: "unwanted", "x-openwork-chat-owner": "different:owner", "x-openwork-host-token": "unwanted",
    },
  })
  assert.equal(valid.status, 200)
  for (const path of ["/api/session", "//127.0.0.1:8787/computers", "/binding/ses_fixture?owner=other", "/binding/../computers"]) {
    assert.equal((await chatCellRequest(scope, path)).status, 400)
  }
  assert.equal(downstream.mock.callCount(), 1)
})

test("missing config and non-loopback config never contact a VM or another endpoint", async (t) => {
  configure(t, { OPENWORK_CHAT_CELL_URL: "http://192.0.2.1:8787", OPENWORK_CHAT_CELL_TOKEN: undefined })
  const downstream = t.mock.method(globalThis, "fetch", async () => assert.fail("network was called"))
  const deps = chatCellDeps(legacy)
  for (const values of [
    { url: env.OPENWORK_CHAT_CELL_URL, token: undefined },
    { url: "http://192.0.2.1:8787", token: env.OPENWORK_CHAT_CELL_TOKEN },
    { url: "http://name:secret@127.0.0.1:8787", token: env.OPENWORK_CHAT_CELL_TOKEN },
  ]) {
    process.env.OPENWORK_CHAT_CELL_URL = values.url
    if (values.token === undefined) delete process.env.OPENWORK_CHAT_CELL_TOKEN
    else process.env.OPENWORK_CHAT_CELL_TOKEN = values.token
    assert.equal(deps.cloudAvailable(), false)
    assert.equal((await cloudChatOperation(scope, { kind: "list" }, deps)).payload.error, "cloud_not_available")
    assert.equal((await chatCellRequest(scope, "/computers")).status, 503)
  }
  assert.equal(downstream.mock.callCount(), 0)
})

test("the private chat address is valid only inside Render on the chat service port", async t => {
  configure(t, { RENDER: "true", OPENWORK_CHAT_CELL_URL: "http://chat-workerd-test:10000" })
  const deps = chatCellDeps(legacy)
  assert.equal(deps.cloudAvailable(), true)
  for (const url of ["http://other-service:10000", "http://chat-workerd-test:7000", "http://chat-workerd-test.example.org:10000", "http://chat-workerd-test:10000/path"]) {
    process.env.OPENWORK_CHAT_CELL_URL = url
    assert.equal(deps.cloudAvailable(), false)
  }
  process.env.OPENWORK_CHAT_CELL_URL = "http://chat-workerd:10000"
  assert.equal(deps.cloudAvailable(), true)
  delete process.env.RENDER
  assert.equal(deps.cloudAvailable(), false)
})

test("backend failures do not expose raw responses", async (t) => {
  configure(t)
  t.mock.method(globalThis, "fetch", async () => Response.json({ message: "private upstream detail" }, { status: 503 }))
  const result = await chatCellRequest(scope, "/computers")
  assert.equal(result.status, 503)
  assert.doesNotMatch(await result.text(), /private upstream detail/)
})
