import assert from "node:assert/strict"
import test from "node:test"
import { createHeadlessThreadClient } from "@openwork/headless-threads"
import { createGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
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

const createChat = { kind: "create", chat }
const errorDeps = {
  ...legacy,
  resolveRuntime: async () => ({ ok: true, runtime: { workspaceId: "fixture" } }),
}

for (const [code, status, message, retryable] of [
  ["no_models_available", 409, "No models are available to you for Cloud chats. Ask an admin for model access."],
  ["cloud_model_not_configured", 503, "Cloud chats don’t have a model configured. Contact an admin.", false],
  ["cloud_catalog_unavailable", 503, "Couldn’t load the models for Cloud chats. Try again.", true],
  ["cloud_runtime_unreachable", 503, "Couldn’t reach the Cloud chat service. Try again.", true],
  ["cloud_runtime_failed", 503, "The Cloud chat service couldn’t complete the request. Try again.", true],
]) {
  const expected = { status, payload: { error: code, message, ...(retryable === undefined ? {} : { retryable }) } }
  test(`Cloud chat create maps ${code} from a local error`, async () => {
    const result = await cloudChatOperation(scope, createChat, {
      ...errorDeps,
      createClient: () => ({ async createThread() { throw Object.assign(new Error("internal detail"), { code }) } }),
    })
    assert.deepEqual(result, expected)
  })

  test(`Cloud chat create maps ${code} from the cell HTTP error body`, async () => {
    const client = createHeadlessThreadClient({
      baseUrl: env.OPENWORK_CHAT_CELL_URL,
      workspaceId: "fixture",
      token: "",
      engine: "v2",
      defaultModel: { providerId: "openwork", modelId: env.OPENWORK_CHAT_MODEL_ID },
      fetch: async () => Response.json({ error: code, message: "internal detail" }, { status }),
    })
    assert.deepEqual(await cloudChatOperation(scope, createChat, { ...errorDeps, createClient: () => client }), expected)
  })
}

for (const [code, status, error, message, retryable] of [
  ["engine_not_supported", 409, "engine_not_supported", "This deployment does not support Cloud chats."],
  ["invalid_payload", 409, "engine_not_supported", "This deployment does not support Cloud chats."],
  ["model_required", 409, "model_required", "The Cloud chat model is not available on this deployment."],
  ["model_access_lost", 409, "model_access_lost", "The Cloud chat model is not available on this deployment."],
  ["unexpected", 503, "cloud_chat_unavailable", "Couldn’t reach your Cloud chats. Try again.", true],
]) {
  test(`Cloud chat create keeps existing handling for ${code}`, async () => {
    const result = await cloudChatOperation(scope, createChat, {
      ...errorDeps,
      createClient: () => ({ async createThread() { throw Object.assign(new Error("internal detail"), { code }) } }),
    })
    assert.deepEqual(result, { status, payload: { error, message, ...(retryable === undefined ? {} : { retryable }) } })
  })
}

const managedId = "gwm_configured_model"
const selectedId = "gwm_member_model"
const turn = {
  sessionId: chat.sessionId,
  messageId: "msg_fixture",
  prompt: "Plan the week",
  expectedBindingRevision: null,
  agent: "plan",
  promptContext: "Existing context",
}
const turnWire = {
  id: turn.messageId,
  text: turn.prompt,
  expectedBindingRevision: turn.expectedBindingRevision,
  agent: turn.agent,
  promptContext: turn.promptContext,
}

function mockPrompt(t, expected) {
  return t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, `${env.OPENWORK_CHAT_CELL_URL}/api/session/${chat.sessionId}/prompt`)
    assert.equal(init.method, "POST")
    headers(init, "org_fixture:user_one")
    assert.deepEqual(JSON.parse(init.body), expected)
    return Response.json({ data: { id: turn.messageId, sessionID: chat.sessionId } })
  })
}

test("managed native create uses the member default when only its alias is in the worker catalog", async t => {
  configure(t, { OPENWORK_CHAT_MODEL_ID: managedId })
  const selected = { providerID: "openwork", id: selectedId }
  const loadCatalog = t.mock.fn(async actor => {
    assert.deepEqual(actor, scope)
    return { modelId: selectedId, models: [{ id: selectedId, name: "Member model", protocol: "anthropic" }] }
  })
  let available = true
  const requests = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const endpoint = new URL(url)
    assert.equal(endpoint.origin, env.OPENWORK_CHAT_CELL_URL)
    headers(init, "org_fixture:user_one")
    requests.push(`${init.method} ${endpoint.pathname}`)
    if (endpoint.pathname === "/api/model") return Response.json({ data: available ? [selected] : [] })
    assert.equal(endpoint.pathname, "/api/session")
    assert.equal(init.method, "POST")
    assert.deepEqual(JSON.parse(init.body), { id: chat.sessionId, title: chat.title, model: selected })
    return Response.json({ data: { id: chat.sessionId, title: chat.title } })
  })
  const deps = chatCellDeps(legacy, loadCatalog)
  assert.deepEqual(await cloudChatOperation(scope, { kind: "create", chat }, deps), { status: 200, payload: chat })
  available = false
  const refused = await cloudChatOperation(scope, { kind: "create", chat }, deps)
  assert.equal(refused.status, 409)
  assert.equal(refused.payload.error, "model_access_lost")
  assert.equal(loadCatalog.mock.callCount(), 2)
  assert.deepEqual(requests, ["GET /api/model", "POST /api/session", "GET /api/model"])
})

test("managed list, read and stop do not load the Den model catalog", async t => {
  configure(t, { OPENWORK_CHAT_MODEL_ID: managedId })
  const loadCatalog = t.mock.fn(async () => { throw new Error("catalog unavailable") })
  const deps = chatCellDeps(legacy, loadCatalog)
  const sessionPath = `/api/session/${chat.sessionId}`
  const responses = {
    "GET /api/session": [],
    "GET /api/session/active": {},
    [`GET ${sessionPath}`]: { id: chat.sessionId, title: chat.title },
    [`GET ${sessionPath}/message`]: [],
    [`POST ${sessionPath}/interrupt`]: { interrupted: true },
  }
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const key = `${init.method} ${new URL(url).pathname}`
    assert.ok(Object.hasOwn(responses, key), `Unexpected request: ${key}`)
    headers(init, "org_fixture:user_one")
    return Response.json({ data: responses[key] })
  })
  assert.equal((await cloudChatOperation(scope, { kind: "list" }, deps)).status, 200)
  const resolved = await deps.resolveRuntime(scope)
  assert.equal(resolved.ok, true)
  const client = deps.createClient(resolved.runtime)
  await client.getThreadSnapshot(chat.sessionId)
  assert.equal((await client.abortThread(chat.sessionId)).accepted, true)
  assert.equal(loadCatalog.mock.callCount(), 0)
})

test("managed explicit turns forward only current member-authorized model IDs", async t => {
  configure(t, { OPENWORK_CHAT_MODEL_ID: managedId })
  const downstream = mockPrompt(t, { ...turnWire, modelId: selectedId })
  let authorized = true
  const loadCatalog = t.mock.fn(async actor => {
    assert.deepEqual(actor, scope)
    return { modelId: managedId, models: authorized ? [{ id: selectedId, name: "Member model", protocol: "anthropic" }] : [] }
  })
  const deps = chatCellDeps(legacy, loadCatalog)
  const model = { providerId: "openwork", modelId: selectedId }
  assert.equal((await deps.sendCloudChatTurn(scope, { ...turn, model })).status, 200)
  for (const invalid of [{ ...model, providerId: "openwork-anthropic" }, { ...model, variant: "high" }]) {
    const result = await deps.sendCloudChatTurn(scope, { ...turn, model: invalid })
    assert.equal(result.status, 409)
    assert.equal((await result.json()).error, "model_not_available")
  }
  assert.equal(loadCatalog.mock.callCount(), 1)
  for (const modelId of [managedId, "gwm_unknown_model"]) {
    assert.equal((await deps.sendCloudChatTurn(scope, { ...turn, model: { ...model, modelId } })).status, 409)
  }
  authorized = false
  assert.equal((await deps.sendCloudChatTurn(scope, { ...turn, model })).status, 409)
  assert.equal(loadCatalog.mock.callCount(), 4)
  assert.equal(downstream.mock.callCount(), 1)
})

test("managed explicit turns fail closed when the catalog cannot be loaded", async t => {
  configure(t, { OPENWORK_CHAT_MODEL_ID: managedId })
  const downstream = t.mock.method(globalThis, "fetch", async () => assert.fail("network was called"))
  const deps = chatCellDeps(legacy, async () => { throw new Error("private catalog detail") })
  const result = await deps.sendCloudChatTurn(scope, { ...turn, model: { providerId: "openwork", modelId: selectedId } })
  assert.equal(result.status, 503)
  assert.doesNotMatch(await result.text(), /private catalog detail/)
  assert.equal(downstream.mock.callCount(), 0)
})

test("a temporary catalog outage delegates only an unchanged model to the chat cell", async t => {
  configure(t, { OPENWORK_CHAT_MODEL_ID: managedId })
  const downstream = mockPrompt(t, { ...turnWire, modelId: selectedId, requireStoredModel: true })
  const failure = { code: "cloud_catalog_unavailable", status: 503, retryable: true }
  const deps = chatCellDeps(legacy, async () => { throw Object.assign(new Error("catalog offline"), failure) })
  const model = { providerId: "openwork", modelId: selectedId }
  assert.equal((await deps.sendCloudChatTurn(scope, { ...turn, model })).status, 200)
  const variant = "ow_persist_" + "a".repeat(24)
  assert.equal((await deps.sendCloudChatTurn(scope, { ...turn, model: { ...model, variant } })).status, 503)
  failure.status = 403
  assert.equal((await deps.sendCloudChatTurn(scope, { ...turn, model })).status, 503)
  failure.status = 503
  failure.retryable = false
  assert.equal((await deps.sendCloudChatTurn(scope, { ...turn, model })).status, 503)
  failure.code = "no_models_available"
  assert.equal((await deps.sendCloudChatTurn(scope, { ...turn, model })).status, 409)
  failure.code = "cloud_model_not_configured"
  assert.equal((await deps.sendCloudChatTurn(scope, { ...turn, model })).status, 503)
  assert.equal(downstream.mock.callCount(), 1)
})

test("persistent turns require fresh member and engine approval, use the existing prompt and never imply live steering", async t => {
  const id = createGatewayModelAlias({
    modelGroupId: createDenTypeId("gatewayModelGroup"),
    credentialSetId: createDenTypeId("gatewayCredentialSet"),
    gatewayProviderModelId: createDenTypeId("inferenceProviderModel"),
  })
  configure(t, { OPENWORK_CHAT_MODEL_ID: id })
  const pin = "clock:1:" + "a".repeat(64)
  const variant = "ow_persist_" + "b".repeat(24)
  const model = { providerId: "openwork", modelId: id, variant }
  const selection = { id, provider: "openai", name: "Astra", protocol: "openai-responses", gatewayProviderId: createDenTypeId("inferenceProvider") }
  let authorized = true
  const deps = chatCellDeps(legacy, async actor => {
    assert.deepEqual(actor, scope)
    return { modelId: id, models: [authorized ? { ...selection, persistent: { pin, variant } } : selection] }
  })
  const marker = { id: variant, settings: { openworkPersistent: pin } }
  const offered = { id, providerID: "openwork", enabled: true, variants: [marker] }
  let engine = [offered]
  const prompts = []
  let checks = 0
  t.mock.method(globalThis, "fetch", async (url, init) => {
    headers(init, "org_fixture:user_one")
    if (url === env.OPENWORK_CHAT_CELL_URL + "/api/model") {
      assert.equal(init.method, "GET")
      checks++
      return engine ? Response.json({ data: engine }) : Response.json({}, { status: 500 })
    }
    assert.equal(url, env.OPENWORK_CHAT_CELL_URL + "/api/session/" + chat.sessionId + "/prompt")
    prompts.push(JSON.parse(init.body))
    return Response.json({ data: { id: turn.messageId } })
  })
  const send = async overrides => (await deps.sendCloudChatTurn(scope, { ...turn, model, ...overrides })).status
  assert.equal(await send(), 200)
  assert.equal(await send({ delivery: "steer" }), 200)
  assert.deepEqual(prompts, [
    { ...turnWire, modelId: id, modelVariant: variant },
    { ...turnWire, modelId: id, modelVariant: variant, delivery: "queue" },
  ])
  assert.equal(await send({ model: { ...model, variant: "ow_persist_" + "c".repeat(24) } }), 409)
  authorized = false
  assert.equal(await send(), 409)
  assert.equal(checks, 2)
  authorized = true
  for (engine of [
    null, [], [offered, offered], [{ ...offered, enabled: false }], [{ ...offered, providerID: "other" }],
    [{ ...offered, variants: [marker, marker] }], [{ ...offered, variants: [{ ...marker, disabled: true }] }],
    [{ ...offered, variants: [{ id: variant, settings: { openworkPersistent: "stale" } }] }],
    [{ ...offered, variants: [] }], [{ ...offered, id: "gwm_wrong" }], [{ id: 1 }],
  ]) assert.equal(await send(), 409)
  assert.equal(prompts.length, 2)
  assert.equal(await send({ model: { providerId: "openwork", modelId: id } }), 200)
  assert.deepEqual(prompts.at(-1), { ...turnWire, modelId: id })
  process.env.OPENWORK_CHAT_MODEL_ID = "local-test"
  assert.equal(await send({ model: { ...model, modelId: "local-test" } }), 409)
})

test("unspecified and local fixture models keep the original prompt wire", async t => {
  configure(t)
  const downstream = mockPrompt(t, turnWire)
  const deps = chatCellDeps(legacy)
  const model = { providerId: "openwork", modelId: env.OPENWORK_CHAT_MODEL_ID }
  assert.equal((await deps.sendCloudChatTurn(scope, { ...turn, model })).status, 200)
  assert.equal((await deps.sendCloudChatTurn(scope, { ...turn, model: { ...model, modelId: selectedId } })).status, 409)
  assert.equal((await deps.sendCloudChatTurn(scope, turn)).status, 200)
  process.env.OPENWORK_CHAT_MODEL_ID = managedId
  assert.equal((await deps.sendCloudChatTurn(scope, turn)).status, 200)
  assert.equal(downstream.mock.callCount(), 3)
})

test("39 — attachment rules run before document extraction or cloud submission", async t => {
  configure(t, { OPENWORK_REQUIRED_ATTACHMENT_RULES: JSON.stringify([
    { organizationId: scope.organizationId, denOrigin: "https://den.invalid", decision: "deny" },
  ]) })
  const downstream = mockPrompt(t, turnWire)
  const deps = chatCellDeps(legacy)
  const file = { name: "notes.txt", mime: "text/plain", data: "SGVsbG8=" }
  for (const delivery of ["queue", "steer", undefined]) {
    const result = await deps.sendCloudChatTurn(scope, { ...turn, files: [file], delivery })
    assert.equal(result.status, 403)
    assert.equal((await result.json()).error, "attachments_denied")
  }
  assert.equal(downstream.mock.callCount(), 0)
  assert.equal((await deps.sendCloudChatTurn(scope, turn)).status, 200)
  assert.equal(downstream.mock.callCount(), 1)
})

test("folder files reach the worker with their path, and files without one are unchanged", async t => {
  configure(t)
  const flat = { name: "notes.txt", mime: "text/plain", data: "SGVsbG8=" }
  const nested = { name: "style.css", path: "site/css/style.css", mime: "text/css", data: "Ym9keXt9" }
  const sent = []
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    sent.push(JSON.parse(init.body))
    return Response.json({ data: { id: turn.messageId, sessionID: chat.sessionId } })
  })
  const deps = chatCellDeps(legacy)
  assert.equal((await deps.sendCloudChatTurn(scope, { ...turn, files: [flat] })).status, 200)
  assert.equal((await deps.sendCloudChatTurn(scope, { ...turn, files: [flat, nested] })).status, 200)
  assert.deepEqual(sent, [{ ...turnWire, files: [flat] }, { ...turnWire, files: [flat, nested] }])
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

test("a shared file read is forwarded only as a POST to the chat's own file path", async (t) => {
  configure(t)
  const body = JSON.stringify({ path: "index.html", revision: "rev_one" })
  const downstream = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, `${env.OPENWORK_CHAT_CELL_URL}/binding/${chat.sessionId}/file`)
    assert.equal(init.method, "POST")
    assert.equal(init.body, body)
    headers(init, "org_fixture:user_one")
    return Response.json({ path: "/shared/index.html", content: "<h1>Hi</h1>" })
  })
  assert.equal((await chatCellRequest(scope, `/binding/${chat.sessionId}/file`, { method: "POST", body })).status, 200)
  for (const [path, method] of [[`/binding/${chat.sessionId}/file`, "GET"], [`/binding/${chat.sessionId}/file`, "PUT"],
    [`/binding/${chat.sessionId}/file/extra`, "POST"], [`/binding/${chat.sessionId}/file?path=/etc/passwd`, "POST"], [`/binding/${chat.sessionId}`, "POST"]]) {
    assert.equal((await chatCellRequest(scope, path, { method, ...(method === "GET" ? {} : { body }) })).status, 400, `${method} ${path}`)
  }
  assert.equal(downstream.mock.callCount(), 1)
})

test("locating a file's bytes is forwarded only as a POST to the chat's own file target path", async (t) => {
  configure(t)
  const body = JSON.stringify({ path: "deck.pptx", revision: "rev_one" })
  const downstream = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, `${env.OPENWORK_CHAT_CELL_URL}/binding/${chat.sessionId}/file/target`)
    assert.equal(init.method, "POST")
    assert.equal(init.body, body)
    headers(init, "org_fixture:user_one")
    return Response.json({ computerId: "managed", path: "/shared/deck.pptx" })
  })
  assert.equal((await chatCellRequest(scope, `/binding/${chat.sessionId}/file/target`, { method: "POST", body })).status, 200)
  for (const [path, method] of [[`/binding/${chat.sessionId}/file/target`, "GET"], [`/binding/${chat.sessionId}/file/target`, "PUT"],
    [`/binding/${chat.sessionId}/file/target/extra`, "POST"], [`/binding/${chat.sessionId}/file/bytes`, "POST"],
    [`/binding/${chat.sessionId}/file/target?path=/etc/passwd`, "POST"]]) {
    assert.equal((await chatCellRequest(scope, path, { method, ...(method === "GET" ? {} : { body }) })).status, 400, `${method} ${path}`)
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
  process.env.OPENWORK_CHAT_CELL_URL = "http://headless-workerd-test:10000"
  assert.equal(deps.cloudAvailable(), true)
  for (const url of ["http://headless-workerd-test:8080", "http://headless-workerd-test:8081", "http://headless-workerd-test.example.org:10000", "http://other-service:10000", "http://chat-workerd-test:7000", "http://chat-workerd-test.example.org:10000", "http://chat-workerd-test:10000/path"]) {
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
