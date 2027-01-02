import assert from "node:assert/strict"
import { after, mock, test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, startFakeHttpServer, summary, text, type Call } from "./harness.js"

const path = "/v1/cloud/chats"
const chat = { sessionId: `ses_${"a".repeat(32)}`, title: "Quarterly plan" }
const copiedChatId = `ses_${"b".repeat(32)}`
const computersPath = `${path}/computers`
const bindingPath = `${path}/${chat.sessionId}/computer`
const cellSession = "/api/session"
const cellChat = `${cellSession}/${chat.sessionId}`
const cellBinding = `/binding/${chat.sessionId}`
const cellToken = "test-chat-cell-token"
const cellChannels = "/internal/session-channels"
const channelMessage = {
  id: `msg_${"e".repeat(32)}`, sequence: 1, from: "writer", to: "reviewer",
  text: "Please review the outline.", at: 81, state: "delivered",
}
const channels = new Map<string, { grant: string; sessionIds: string[]; stopped: boolean }>()
const serviceToken = "test-chat-den-token"
const model = { providerID: "openwork", id: "local-test" }
const selection = { computerId: "laptop", revision: null }
const unbound = { computerId: null, revision: null, label: null, folder: null }
const devices = [
  { id: "laptop", label: "Laptop", online: true, folder: "/shared" },
  { id: "studio", label: "Studio", online: false, folder: "/shared" },
]
const permission = { id: "per_read", action: "read", resources: ["/shared/notes.txt"] }
const followUp = { id: "msg_followup", type: "user", text: "Continue", time: { created: 81 } }
const unconfirmedMessageId = "msg_unconfirmed"
const history = Array.from({ length: 80 }, (_, index) => ({
  id: `msg_${index}`, type: index % 2 ? "assistant" : "user", text: `Line ${index}`, time: { created: index + 1 },
})).reverse()

type Binding = { computerId: string | null; revision: string | null; label: string | null; folder: string | null }
type Chat = { id: string; title: string; model: typeof model; binding: Binding; messages: typeof history; running: boolean; permissionPending: boolean }
const sessions = new Map<string, Map<string, Chat>>()
const computerDirectories = new Map<string, typeof devices>()
const calls: { method: string; url: URL; owner: string; body: unknown }[] = []
let lostCreateReceipt = false
let unavailable = false
let revision = 0

const cell = await startFakeHttpServer(async (request, raw, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1")
  const method = request.method ?? "GET"
  const scope = request.headers["x-openwork-chat-owner"]
  const json = (body: unknown, status = 200) => {
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
  }
  if (request.headers.authorization !== `Bearer ${cellToken}` || typeof scope !== "string") {
    return json({ error: "unauthorized" }, 401)
  }
  const body: unknown = raw ? JSON.parse(raw) : null
  calls.push({ method, url, owner: scope, body })
  if (unavailable) return json({ error: "private provider failure" }, 503)
  if (url.pathname === cellChannels && method === "POST") {
    if (request.headers["x-openwork-chat-surface"] !== undefined) return json({ error: "forbidden" }, 403)
    const id = text(field(body, "id"), "channel ID")
    const op = field(body, "op")
    const key = `${scope}:${id}`
    const grant = JSON.stringify(field(body, "grant"))
    let channel = channels.get(key)
    if (channel && channel.grant !== grant) return json({ error: "forbidden" }, 403)
    if (op === "channelOpen") {
      if (!channel && field(body, "confirm") === true) {
        const participants = field(body, "participants")
        assert.ok(Array.isArray(participants))
        channel = { grant, sessionIds: participants.map(participant => text(field(participant, "sessionId"), "native session ID")), stopped: false }
        channels.set(key, channel)
      }
      return json({ op, id, approved: !!channel, stopped: channel?.stopped ?? false, titles: [] })
    }
    if (!channel) return json({ error: "chat_unavailable" }, 409)
    if (op === "channelRead") {
      const after = field(body, "after")
      assert.equal(typeof after, "number")
      return json({ op, id, stopped: channel.stopped, messages: after === 0 ? [channelMessage] : [], more: false })
    }
    if (op === "channelStop") {
      channel.stopped = true
      return json({ op, stopped: true })
    }
    if (op === "send") {
      if (channel.stopped) return json({ error: "chat_unavailable" }, 409)
      if (!channel.sessionIds.some(id => id === field(body, "sessionId"))) return json({ error: "forbidden" }, 403)
      return json({ queued: true, position: 1 }, 202)
    }
    return json({ error: "unexpected_cell_call" }, 404)
  }
  if (url.pathname === "/internal/history" && method === "POST") {
    if (field(body, "sessionId") === copiedChatId) {
      assert.equal(field(body, "mode"), "lookup")
      return json({ copied: sessions.get(scope)?.has(copiedChatId) ?? false })
    }
    assert.deepEqual(body, { mode: "lookup", sessionId: "ses_legacy" })
    return json({ copied: false })
  }
  const rows = sessions.get(scope) ?? new Map<string, Chat>()
  sessions.set(scope, rows)
  const nativeSession = ({ id, title, model }: Chat) => ({ id, title, model })
  if (url.pathname === cellSession && method === "GET") {
    if (url.searchParams.get("parentID") !== "null" || url.searchParams.has("cursor")) return json({ data: [] })
    assert.equal(url.searchParams.get("archived"), "false")
    assert.equal(url.searchParams.get("limit"), "30")
    return json({ data: Array.from(rows.values(), nativeSession), cursor: { next: rows.size > 0 ? "next+page" : null } })
  }
  if (url.pathname === cellSession && method === "POST") {
    const id = text(field(body, "id"), "native id")
    const title = text(field(body, "title"), "native title")
    const row = rows.get(id) ?? { id, title, model, binding: unbound, messages: [], running: false, permissionPending: false }
    rows.set(id, row)
    if (lostCreateReceipt) {
      lostCreateReceipt = false
      response.destroy()
      return
    }
    return json({ data: nativeSession(row) })
  }
  if (url.pathname === "/api/model" && method === "GET") return json({ data: [model] })
  if (url.pathname === `${cellSession}/active` && method === "GET") {
    return json({ data: Object.fromEntries(Array.from(rows.values()).filter(row => row.running).map(row => [row.id, { type: "running" }])) })
  }
  const computers = computerDirectories.get(scope) ?? []
  if (url.pathname === "/computers" && method === "GET") return json({ computers })
  const native = /^\/api\/session\/(ses_[a-zA-Z0-9]+)(.*)$/.exec(url.pathname)
  const binding = /^\/binding\/(ses_[a-zA-Z0-9]+)$/.exec(url.pathname)
  const id = native?.[1] ?? binding?.[1]
  const row = id && rows.get(id)
  if (!row) return json({ error: "unknown_session" }, 404)
  if (binding && method === "GET") return json(row.binding)
  if (binding && method === "PUT") {
    if (field(body, "revision") !== row.binding.revision) return json({ error: "binding_conflict" }, 409)
    const computerId = field(body, "computerId")
    const device = computers.find(device => device.id === computerId)
    if (computerId !== null && !device) return json({ error: "computer_not_allowed" }, 403)
    if (device && !device.online) return json({ error: "computer_offline" }, 409)
    row.binding = { computerId: device?.id ?? null, revision: String(++revision), label: device?.label ?? null, folder: device?.folder ?? null }
    return json(row.binding)
  }
  switch (`${method} ${native?.[2]}`) {
    case "GET ": return json({ data: nativeSession(row) })
    case "GET /message": return json({ data: row.messages.slice(0, Number(url.searchParams.get("limit"))) })
    case "POST /model": return json({ data: nativeSession(row) })
    case "POST /prompt": {
      const messageId = text(field(body, "id"), "message ID")
      const prompt = text(field(body, "text"), "prompt")
      if (messageId === "msg_steer_rejected") return json({ error: "cloud_steer_rejected" }, 409)
      if (messageId === "msg_queue_proof" && field(body, "delivery") === "queue") return json({ queued: true, messageId, position: 2 }, 202)
      if (messageId === "msg_steer_proof" && field(body, "delivery") === "steer") return json({ steered: true, messageId }, 202)
      const existing = row.messages.find(message => message.id === messageId)
      if (existing) {
        if (existing.type !== "user" || existing.text !== prompt) {
          return json({ error: "cloud_run_message_conflict", message: "This message ID belongs to a different Cloud run request." }, 409)
        }
        return json({ alreadyPresent: true })
      }
      if (messageId === unconfirmedMessageId) {
        return json({ error: "cloud_run_outcome_unknown", message: "Cloud chat did not confirm this turn. It may have started and will not be sent again." }, 409)
      }
      row.messages.unshift({ ...followUp, id: messageId, text: prompt })
      row.running = true
      row.permissionPending = true
      return json({ data: { id: messageId, sessionID: id } })
    }
    case "GET /permission": return json({ data: row.permissionPending ? [permission] : [] })
    case "GET /form": return json({ data: [] })
    case `POST /permission/${permission.id}/reply`: {
      assert.ok(row.permissionPending)
      assert.equal(field(body, "decision"), "once")
      row.permissionPending = false
      return json({ data: {} })
    }
    case "POST /interrupt": {
      row.running = false
      const ids = field(body, "withdrawInboxIds")
      if (Array.isArray(ids)) return json({ interrupted: true, withdrawnInboxIds: ids })
      return json({ data: { interrupted: true } })
    }
    default: return json({ error: "unexpected_cell_call" }, 404)
  }
})
after(() => cell.close())

const den = await bootDen({ env: {
  DEN_DEPLOYMENT: "cloud",
  DEN_OPENWORK_WEB_ENABLED: "true",
  OPENWORK_CHAT_CELL_URL: cell.url,
  OPENWORK_CHAT_CELL_TOKEN: cellToken,
  OPENWORK_CHAT_DEN_TOKEN: serviceToken,
  OPENWORK_CHAT_MODEL_ID: model.id,
} })
after(() => den.close())
const { DEFAULT_REMOTE_SESSION_DEPS: legacy, executeRemoteSessionCapability, readRemoteSessionEventStatus } = await import("../../src/mcp/remote-session-capabilities.js")
const legacyResolve = mock.method(legacy, "resolveRuntime", () => { throw new Error("Cloud chat reached the legacy VM resolver") })
after(() => {
  legacyResolve.mock.restore()
  assert.equal(legacyResolve.mock.callCount(), 0)
})

const { orgId, owner } = await den.createOrg(await den.signUp("Chat Owner"), "Cloud chat tests")
const member = await den.newMember(owner, orgId, "Chat Member")
const secondOrg = await den.createOrg(owner, "Separate Cloud chat organization")
const send = den.as(owner, orgId)
const other = den.as(member, orgId)
const sameUserOtherOrg = den.as(secondOrg.owner, secondOrg.orgId)
const ownerKey = `${orgId}:${owner.userId}`
const scope = { organizationId: normalizeDenTypeId("organization", orgId), userId: owner.userId }
const memberKey = `${orgId}:${member.userId}`
const secondOrgKey = `${secondOrg.orgId}:${owner.userId}`
computerDirectories.set(ownerKey, devices)
const explicit = { cloudChat: true, sessionId: chat.sessionId }
const statusBody = { cloudChat: true, threads: [{ sessionId: chat.sessionId }], waitMs: 0 }
const answer = { ...explicit, kind: "permission", requestId: permission.id, decision: "once" }
const actionPath = (action: string) => `/v1/remote-sessions/${action}`
const expectStatus = (result: Call, status = 200) => assert.equal(result.status, status, summary(result))
const enabled = (key: string, value = true, organization = orgId) => den.setFeature(organization, key, value)

async function grantWeb(organization: string, sender: typeof send, memberIds: string[]) {
  expectStatus(await den.asPlatformAdmin("PUT", `/v1/admin/organizations/${organization}/openwork-web-access`, {
    enabled: true, reason: "Cloud chat API test fixture",
  }))
  for (const id of memberIds) expectStatus(await sender("POST", `/v1/members/${id}/openwork-web`, { enabled: true }))
}

function threadOf(result: Call) {
  const threads = field(result.body, "threads")
  assert.ok(Array.isArray(threads) && threads.length === 1, summary(result))
  return threads[0]
}

function storedChat() {
  const row = sessions.get(ownerKey)?.get(chat.sessionId)
  assert.ok(row)
  return row
}

test("the Cloud chats flag blocks the chat actions and all picker routes before contacting the cell", async () => {
  for (const result of [
    await send("GET", path), await send("POST", path, chat),
    await send("GET", computersPath), await send("GET", bindingPath), await send("PUT", bindingPath, selection),
    await send("POST", actionPath("read"), explicit), await send("POST", actionPath("stop"), explicit),
    await send("POST", actionPath("send"), { ...explicit, prompt: followUp.text }),
    await send("POST", actionPath("send"), { ...explicit, prompt: followUp.text, messageId: "msg_queue_proof", delivery: "queue" }),
    await send("POST", actionPath("answer"), answer), await send("POST", actionPath("status"), statusBody),
  ]) {
    expectStatus(result, 404)
    assert.equal(field(result.body, "error"), "feature_disabled")
  }
  assert.deepEqual(calls, [])
  expectStatus(await enabled("cloudChats"))
})

test("a free chat can send and read without a machine and cannot select managed compute", async () => {
  const free = await den.createOrg(await den.signUp("Free Chat"), "Chat without compute")
  expectStatus(await enabled("cloudChats", true, free.orgId))
  const caller = den.as(free.owner, free.orgId)
  const billing = await caller("GET", "/v1/billing/web")
  expectStatus(billing)
  assert.equal(field(billing.body, "billing", "stripe", "web", "memberHasAccess"), false)
  assert.equal(field(billing.body, "billing", "stripe", "web", "memberCanChat"), true)
  expectStatus(await caller("GET", `${path}/composer`))
  expectStatus(await caller("POST", path, chat))
  assert.deepEqual((await caller("GET", computersPath)).body, { computers: [] })
  assert.deepEqual((await caller("GET", bindingPath)).body, unbound)
  expectStatus(await caller("PUT", bindingPath, { computerId: null, revision: null }))
  expectStatus(await caller("POST", actionPath("send"), { ...explicit, messageId: followUp.id, prompt: followUp.text }))
  expectStatus(await caller("POST", actionPath("read"), explicit))
  expectStatus(await caller("POST", actionPath("status"), statusBody))
  expectStatus(await caller("GET", path))
  const count = calls.length
  for (const result of [await caller("GET", "/v1/cloud/instance"),
    await caller("PUT", bindingPath, { ...selection, computerId: "managed" }),
    await caller("PUT", bindingPath, { ...selection, computerId: `sandbox_${"a".repeat(64)}` })]) {
    expectStatus(result, 403)
    assert.equal(field(result.body, "error"), "openwork_web_access_required")
  }
  assert.equal(calls.length, count)
  assert.equal(calls.some(call => call.url.pathname === "/computers"), false)
  calls.length = 0
})

test("after a move, a free member can continue their copied chat and delegate new work without opening the old computer", async t => {
  t.after(() => { calls.length = 0 })
  const free = await den.createOrg(await den.signUp("Moved chat"), "Moved history")
  const teammate = await den.newMember(free.owner, free.orgId, "Other member")
  expectStatus(await enabled("cloudChats", true, free.orgId))
  const caller = den.as(free.owner, free.orgId)
  const sessionId = copiedChatId
  const title = "Moved conversation"
  expectStatus(await caller("POST", path, { sessionId, title }))
  const scope = { organizationId: normalizeDenTypeId("organization", free.orgId), userId: free.owner.userId }
  const act = (action: "read" | "send" | "create" | "status", body: object, userId = scope.userId) =>
    executeRemoteSessionCapability({ ...scope, userId, action, body, hasWriteScope: true })
  assert.equal((await act("read", { sessionId })).structuredContent?.title, title)
  const sent = await act("send", { sessionId, prompt: "Continue here" })
  const messageId = text(sent.structuredContent?.messageId, "continuation")
  const moved = sessions.get(`${free.orgId}:${free.owner.userId}`)?.get(sessionId)
  assert.deepEqual(moved?.messages.map(({ id, text }) => ({ id, text })), [{ id: messageId, text: "Continue here" }])
  const states = (await act("status", { threads: [{ sessionId }], waitMs: 0 })).structuredContent?.threads
  assert.ok(Array.isArray(states))
  assert.equal(states[0].state, "waiting")
  for (const other of [await act("read", { sessionId }, teammate.userId), await act("read", { sessionId: "ses_legacy" })]) {
    assert.equal(other.structuredContent?.error, "openwork_web_access_required")
  }
  const delegated = await act("create", { title: "Separate task", prompt: "Plan ahead" })
  assert.equal(delegated.structuredContent?.started, true)
  assert.equal(delegated.structuredContent?.cloudChat, true)
  const assigned = text(delegated.structuredContent?.sessionId, "delegated chat")
  assert.equal((await act("read", { sessionId: assigned })).structuredContent?.title, "Separate task")
  expectStatus(await enabled("cloudChats", false, free.orgId))
  const before = calls.length
  assert.equal((await act("read", { sessionId })).structuredContent?.error, "openwork_web_access_required")
  assert.equal((await act("read", { sessionId: assigned })).structuredContent?.error, "feature_disabled")
  assert.equal(calls.length, before)
})

test("an admin can independently disable a member's Web access", async () => {
  await grantWeb(orgId, send, [owner.memberId])
  expectStatus(await send("POST", `/v1/members/${member.memberId}/openwork-web`, { enabled: false }))
  for (const result of [
    await other("GET", path), await other("POST", path, chat),
    await other("GET", computersPath), await other("GET", bindingPath), await other("PUT", bindingPath, selection),
    await other("POST", actionPath("read"), explicit), await other("POST", actionPath("send"), { ...explicit, messageId: followUp.id, prompt: followUp.text }),
    await other("POST", actionPath("stop"), explicit), await other("POST", actionPath("answer"), answer),
    await other("POST", actionPath("status"), statusBody),
  ]) {
    expectStatus(result, 403)
    assert.equal(field(result.body, "error"), "openwork_web_access_required")
  }
  expectStatus(await den.request(null, "GET", computersPath, { orgId }), 401)
  const foreignOrg = await den.request(member.token, "GET", computersPath, { orgId: secondOrg.orgId })
  assert.ok(foreignOrg.status === 403 || foreignOrg.status === 404, summary(foreignOrg))
  assert.deepEqual(calls, [])
  expectStatus(await send("POST", `/v1/members/${member.memberId}/openwork-web`, { enabled: true }))
})

test("invalid Cloud requests cannot choose another runtime, mix desktop refs into status or smuggle picker scope", async () => {
  const missing = await send("POST", path, { ...chat, modelId: "other" })
  expectStatus(missing, 409)
  assert.equal(field(missing.body, "error"), "model_not_available")
  for (const body of [{ ...chat, workerId: "other" }, { ...chat, prompt: "Run" }, { ...chat, title: "   " }, { ...chat, sessionId: "../x" }]) {
    expectStatus(await send("POST", path, body), 400)
  }
  for (const result of [
    await send("POST", actionPath("status"), { ...statusBody, threads: [...statusBody.threads, { commandId: "command_other" }] }),
    await send("POST", actionPath("read"), { cloudChat: true, requestId: "request_other" }),
    await send("POST", actionPath("read"), { cloudChat: true, commandId: "command_other" }),
    await send("POST", actionPath("send"), { ...explicit, prompt: followUp.text, workspaceId: "workspace_other" }),
    await send("POST", actionPath("answer"), { ...answer, decision: "always" }),
    await send("GET", `${path}/not_a_session/computer`),
    await send("PUT", bindingPath, { ...selection, owner: memberKey }),
    await send("PUT", bindingPath, { ...selection, revision: "" }),
  ]) expectStatus(result, 400)
  const folderFile = { name: "style.css", path: "site/css/style.css", mime: "text/css", data: "Ym9keXt9" }
  const folderSend = { ...explicit, prompt: followUp.text, messageId: followUp.id }
  for (const files of [
    [{ ...folderFile, path: "../style.css" }],
    [{ ...folderFile, path: "site/../style.css" }],
    [{ ...folderFile, path: "/site/style.css" }],
    [{ ...folderFile, path: "site\\style.css" }],
    [{ ...folderFile, path: "site//style.css" }],
    [{ ...folderFile, path: "site/other.css" }],
    [{ ...folderFile, path: `${"a".repeat(250)}/${"b".repeat(250)}/${"c".repeat(20)}/style.css` }],
    [{ ...folderFile, path: `${"d/".repeat(16)}style.css` }],
    [folderFile, folderFile],
  ]) expectStatus(await send("POST", actionPath("send"), { ...folderSend, files }), 400)
  assert.deepEqual(calls, [])
})

test("a cell failure is not empty history; retrying a lost create receipt opens only one native chat", async () => {
  unavailable = true
  try {
    const refused = await send("GET", path)
    expectStatus(refused, 503)
    assert.doesNotMatch(refused.text, /private provider failure|test-chat-cell-token/)
  } finally {
    unavailable = false
  }
  lostCreateReceipt = true
  const lost = await send("POST", path, chat)
  expectStatus(lost, 503)
  assert.doesNotMatch(lost.text, /test-chat-cell-token|127\.0\.0\.1/)
  const retry = await send("POST", path, chat)
  expectStatus(retry)
  assert.deepEqual(retry.body, chat)
  assert.deepEqual(calls.filter(call => call.method === "POST").map(call => [call.url.pathname, call.owner, call.body]), [
    [cellSession, ownerKey, { id: chat.sessionId, title: chat.title, model }],
    [cellSession, ownerKey, { id: chat.sessionId, title: chat.title, model }],
  ])
  const secondClient = await den.signIn(owner.email)
  expectStatus(secondClient)
  const result = await den.request(text(field(secondClient.body, "token"), "second sign-in token"), "GET", path, { orgId })
  expectStatus(result)
  assert.equal(result.headers.get("cache-control"), "no-store")
  assert.deepEqual(result.body, { chats: [chat], nextCursor: "next+page" })
  assert.deepEqual((await send("GET", `${path}?cursor=next%2Bpage`)).body, { chats: [], nextCursor: null })
  assert.equal(calls.at(-1)?.url.searchParams.get("cursor"), "next+page")
})

test("the same session ID cannot escape its organization and user namespace", async () => {
  expectStatus(await enabled("cloudChats", true, secondOrg.orgId))
  await grantWeb(secondOrg.orgId, sameUserOtherOrg, [secondOrg.owner.memberId])
  for (const { caller, key } of [{ caller: other, key: memberKey }, { caller: sameUserOtherOrg, key: secondOrgKey }]) {
    const start = calls.length
    const history = await caller("GET", path, undefined, { "x-openwork-chat-owner": ownerKey })
    expectStatus(history)
    assert.deepEqual(history.body, { chats: [], nextCursor: null })
    expectStatus(await caller("POST", actionPath("read"), explicit), 404)
    expectStatus(await caller("POST", actionPath("send"), { ...explicit, messageId: followUp.id, prompt: followUp.text }), 404)
    expectStatus(await caller("POST", actionPath("stop"), explicit), 404)
    expectStatus(await caller("POST", actionPath("answer"), answer), 404)
    const status = await caller("POST", actionPath("status"), statusBody)
    expectStatus(status)
    assert.equal(field(threadOf(status), "error", "code"), "unknown_session")
    const computers = await caller("GET", computersPath)
    expectStatus(computers)
    assert.deepEqual(computers.body, { computers: [] })
    expectStatus(await caller("GET", bindingPath), 404)
    expectStatus(await caller("PUT", bindingPath, selection), 404)
    assert.deepEqual(new Set(calls.slice(start).map(call => call.owner)), new Set([key]))
  }
  assert.deepEqual(storedChat().binding, unbound)
})

function mockComputerCell(t: TestContext, reply: (init?: RequestInit) => Response) {
  const previous = { RENDER: process.env.RENDER, OPENWORK_CHAT_CELL_URL: process.env.OPENWORK_CHAT_CELL_URL }
  process.env.RENDER = "true"
  process.env.OPENWORK_CHAT_CELL_URL = "http://chat-workerd-test:10000"
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  const fetch = globalThis.fetch
  const handler: typeof fetch = async (input, init) => {
    if (input !== "http://chat-workerd-test:10000/computers") return fetch(input, init)
    assert.equal(new Headers(init?.headers).get("x-openwork-chat-owner"), ownerKey)
    return reply(init)
  }
  t.mock.method(globalThis, "fetch", handler)
}

test("the hosted picker returns Den's registered directory when the cell is unavailable", async (t) => {
  const { configureManagedSandbox, configuredManagedSandbox } = await import("../../src/computers/managed-sandbox.js")
  const previous = configuredManagedSandbox()
  configureManagedSandbox({
    async execute() { throw new Error("A directory read must not execute a tool") },
    async readFile() { throw new Error("A directory read must not read a file") },
  })
  t.after(() => configureManagedSandbox(previous))
  let requested = false
  mockComputerCell(t, () => {
    requested = true
    return Response.json({ error: "cell_unavailable" }, { status: 503 })
  })
  const directory = await send("GET", computersPath)
  expectStatus(directory)
  assert.ok(requested)
  assert.equal(directory.headers.get("cache-control"), "no-store")
  assert.deepEqual(directory.body, { computers: [{ id: "managed", label: "Cloud sandbox", kind: "cloud_sandbox", online: true, folder: "/shared" }] })
})

test("the hosted picker preserves a refusal from the cell", async (t) => {
  const refusal = { error: "computer_not_allowed", message: "Not authorized." }
  mockComputerCell(t, () => Response.json(refusal, { status: 403 }))
  const directory = await send("GET", computersPath)
  expectStatus(directory, 403)
  assert.deepEqual(directory.body, refusal)
})

test("the picker treats a disconnect during the cell request as a cancellation", async (t) => {
  const abort = new AbortController()
  mockComputerCell(t, (init) => {
    abort.abort()
    assert.ok(init?.signal?.aborted)
    init.signal.throwIfAborted()
    throw new Error("Expected an aborted cell request")
  })
  const response = await den.app.request(computersPath, {
    headers: { authorization: `Bearer ${owner.token}`, "x-openwork-org-id": orgId },
    signal: abort.signal,
  })
  assert.equal(response.status, 499)
  assert.equal(await response.text(), "")
})

test("the picker forwards only the selection and its revision, and reflects refusal and clearing", async () => {
  const directory = await send("GET", computersPath)
  expectStatus(directory)
  assert.equal(directory.headers.get("cache-control"), "no-store")
  assert.deepEqual(directory.body, { computers: devices })
  assert.deepEqual((await send("GET", bindingPath)).body, unbound)
  expectStatus(await send("PUT", bindingPath, { ...selection, computerId: "not-granted" }), 403)
  expectStatus(await send("PUT", bindingPath, { ...selection, computerId: "studio" }), 409)
  const bound = await send("PUT", bindingPath, selection, { "x-openwork-chat-owner": memberKey })
  expectStatus(bound)
  const revision = text(field(bound.body, "revision"), "selection revision")
  assert.deepEqual(bound.body, { ...selection, revision, label: "Laptop", folder: "/shared" })
  assert.equal(calls.at(-1)?.owner, ownerKey)
  assert.equal(calls.at(-1)?.url.pathname, cellBinding)
  assert.deepEqual(calls.at(-1)?.body, selection)
  const stale = await send("PUT", bindingPath, { computerId: null, revision: null })
  expectStatus(stale, 409)
  assert.equal(field(stale.body, "error"), "binding_conflict")
  assert.deepEqual((await send("GET", bindingPath)).body, bound.body)
  const cleared = await send("PUT", bindingPath, { computerId: null, revision })
  expectStatus(cleared)
  assert.deepEqual(cleared.body, { ...unbound, revision: text(field(cleared.body, "revision"), "clear revision") })
  assert.notEqual(field(cleared.body, "revision"), revision)
})

test("bounded reads report earlier messages without counting or paging through the whole conversation", async () => {
  storedChat().messages = [...history]
  for (const limit of [30, 60, 100]) {
    const start = calls.length
    const result = await send("POST", actionPath("read"), { ...explicit, limit })
    expectStatus(result)
    assert.equal(field(result.body, "target"), "cloud")
    const messages = field(result.body, "messages")
    assert.ok(Array.isArray(messages))
    assert.equal(messages.length, Math.min(limit, 80))
    assert.equal(field(messages.at(-1), "id"), "msg_79")
    assert.equal(field(result.body, "hasEarlier"), limit < 80)
    assert.equal(field(result.body, "messageCount"), undefined)
    const pages = calls.slice(start).filter(call => call.url.pathname === `${cellChat}/message`)
    assert.deepEqual(pages.map(call => call.url.searchParams.get("limit")), [String(Math.min(200, 2 * (limit + 1)))])
  }
})

test("keyed follow-up, compact status, permission answer and Stop all reach the same native chat", async () => {
  const start = calls.length
  const revision = storedChat().binding.revision
  const follow = { ...explicit, prompt: followUp.text, messageId: followUp.id, expectedBindingRevision: revision }
  const sent = await send("POST", actionPath("send"), follow)
  expectStatus(sent)
  assert.equal(field(sent.body, "target"), "cloud")
  assert.equal(field(sent.body, "messageId"), followUp.id)
  const retry = await send("POST", actionPath("send"), follow)
  expectStatus(retry, 200)
  assert.deepEqual(retry.body, {
    state: "accepted", target: "cloud", sessionId: chat.sessionId, messageId: followUp.id, alreadyPresent: true,
  })
  const changedPrompt = `${followUp.text}!`
  const changed = await send("POST", actionPath("send"), { ...follow, prompt: changedPrompt })
  expectStatus(changed, 409)
  assert.equal(field(changed.body, "error"), "cloud_run_message_conflict")
  assert.equal(field(changed.body, "alreadyPresent"), undefined)
  const unknown = await send("POST", actionPath("send"), { ...follow, messageId: unconfirmedMessageId })
  expectStatus(unknown, 409)
  assert.equal(field(unknown.body, "error"), "cloud_run_outcome_unknown")
  assert.equal(field(unknown.body, "state"), undefined)
  assert.deepEqual(calls.slice(start).map(call => [call.method, call.url.pathname, call.body]), [
    ["POST", `${cellChat}/prompt`, { id: followUp.id, text: followUp.text, expectedBindingRevision: revision }],
    ["POST", `${cellChat}/prompt`, { id: followUp.id, text: followUp.text, expectedBindingRevision: revision }],
    ["POST", `${cellChat}/prompt`, { id: followUp.id, text: changedPrompt, expectedBindingRevision: revision }],
    ["POST", `${cellChat}/prompt`, { id: unconfirmedMessageId, text: followUp.text, expectedBindingRevision: revision }],
  ])
  assert.equal(storedChat().messages.filter(message => message.id === followUp.id).length, 1)

  const status = await send("POST", actionPath("status"), statusBody)
  expectStatus(status)
  assert.equal(status.headers.get("cache-control"), "no-store")
  const thread = threadOf(status)
  assert.equal(field(thread, "ref"), chat.sessionId)
  assert.equal(field(thread, "target"), "cloud")
  assert.equal(field(thread, "state"), "waiting")
  assert.equal(field(thread, "pending", "requestId"), permission.id)
  const version = text(field(thread, "version"), "status version")
  const same = await send("POST", actionPath("status"), { ...statusBody, threads: [{ sessionId: chat.sessionId, version }] })
  expectStatus(same)
  assert.deepEqual(threadOf(same), { ref: chat.sessionId, version, changed: false })

  const answered = await send("POST", actionPath("answer"), answer)
  expectStatus(answered)
  assert.equal(field(answered.body, "answeredRequestId"), permission.id)
  const answerAgain = await send("POST", actionPath("answer"), answer)
  expectStatus(answerAgain, 409)
  assert.equal(field(answerAgain.body, "error"), "stale_request")
  assert.equal(calls.slice(start).filter(call => call.url.pathname === `${cellChat}/permission/${permission.id}/reply`).length, 1)

  const stale = await send("POST", actionPath("stop"), { ...explicit, messageId: "msg_78" })
  expectStatus(stale)
  assert.equal(field(stale.body, "reason"), "different_turn")
  assert.equal(calls.slice(start).some(call => call.url.pathname === `${cellChat}/interrupt`), false)
  const stopped = await send("POST", actionPath("stop"), { ...explicit, messageId: followUp.id })
  expectStatus(stopped)
  assert.equal(field(stopped.body, "accepted"), true)
  assert.equal(calls.at(-1)?.url.pathname, `${cellChat}/interrupt`)
  assert.deepEqual(new Set(calls.slice(start).map(call => call.owner)), new Set([ownerKey]))
})

test("guarded member sends validate and forward Cloud queue and steer receipts without changing their HTTP status", async () => {
  for (const [delivery, messageId, receipt] of [
    ["queue", "msg_queue_proof", { queued: true, messageId: "msg_queue_proof", position: 2 }],
    ["steer", "msg_steer_proof", { steered: true, messageId: "msg_steer_proof" }],
  ]) {
    const result = await send("POST", actionPath("send"), { ...explicit, messageId, prompt: "Follow up", delivery })
    expectStatus(result, 202)
    assert.deepEqual(result.body, receipt)
    const forwarded = calls.at(-1)
    assert.equal(forwarded?.owner, ownerKey)
    assert.equal(field(forwarded?.body, "delivery"), delivery)
  }
  const count = calls.length
  expectStatus(await send("POST", actionPath("send"), { ...explicit, messageId: "msg_invalid", prompt: "Follow up", delivery: "jump" }), 400)
  assert.equal(calls.length, count)
})

test("the member engine forwards a scoped atomic inbox withdrawal, and Den preserves steer refusal", async () => {
  const result = await send("POST", `${path}/engine/opencode2${cellChat}/interrupt`, { withdrawInboxIds: ["msg_queue_proof"] })
  expectStatus(result, 200)
  assert.deepEqual(result.body, { interrupted: true, withdrawnInboxIds: ["msg_queue_proof"] })
  assert.equal(calls.at(-1)?.owner, ownerKey)
  const rejected = await send("POST", actionPath("send"), {
    ...explicit, messageId: "msg_steer_rejected", prompt: "Keep this draft", delivery: "steer",
  })
  expectStatus(rejected, 409)
  assert.equal(field(rejected.body, "error"), "cloud_steer_rejected")
})

test("internal Computer execution forwards only trusted failure messages and preserves unknown outcomes", async t => {
  const { chatSandboxes } = await import("../../src/computers/chat-sandboxes.js")
  const { ManagedSandboxFailure } = await import("../../src/computers/managed-sandbox.js")
  const execute = (filePath: string) => den.app.request("/v1/internal/cloud-chats/execute", {
    method: "POST",
    headers: {
      authorization: `Bearer ${serviceToken}`,
      "content-type": "application/json",
      "x-openwork-chat-owner": ownerKey,
    },
    body: JSON.stringify({
      sessionId: chat.sessionId, computerId: `sandbox_${"a".repeat(64)}`, folder: "/shared", revision: "test", callId: "read-fixture",
      call: { tool: "read", input: { path: filePath } },
    }),
  })

  let failure: unknown = new ManagedSandboxFailure(409, "computer_offline", "The sandbox isn’t ready. Select it again when it’s available.")
  const run = t.mock.method(chatSandboxes, "execute", async () => { throw failure })
  const notShared = await execute("/outside/notes.txt")
  assert.equal(notShared.status, 403)
  assert.deepEqual(await notShared.json(), { error: "folder_not_shared", message: "Use a path inside /shared." })
  assert.equal(run.mock.callCount(), 0)

  const managed = await execute("/shared/notes.txt")
  assert.equal(managed.status, 409)
  assert.deepEqual(await managed.json(), { error: "computer_offline", message: "The sandbox isn’t ready. Select it again when it’s available." })

  failure = Object.assign(new Error("Private provider path: /fixture/private"), { status: 409, code: "tool_failed" })
  const redacted = await execute("/shared/notes.txt")
  assert.equal(redacted.status, 409)
  assert.deepEqual(await redacted.json(), { error: "tool_failed", message: "The selected Computer could not complete this call." })

  for (const error of [
    new Error("Private provider path: /fixture/private"),
    new ManagedSandboxFailure(409, "outcome_unknown", "The sandbox did not confirm the result."),
    new ManagedSandboxFailure(409, "computer_outcome_unknown", "The sandbox did not confirm the result."),
  ]) {
    failure = error
    const uncertain = await execute("/shared/notes.txt")
    assert.equal(uncertain.status, 409)
    assert.deepEqual(await uncertain.json(), {
      error: "outcome_unknown", message: "This call may have run. Check the selected Computer before trying again.",
    })
  }
})

test("a delegated Cloud task appears in the owner's directory and stays on the same cell across clients", async () => {
  const token = await den.mintMcpToken(owner, orgId)
  const remote = async (action: string, body: object) => {
    const result = await den.callMcpTool(token, "execute_capability", { name: `remote-session:${action}`, body })
    assert.equal(result.isError, false, result.raw)
    return result.body
  }
  const title = "Check the shared calendar"
  const created = await remote("create", { title, prompt: "Check availability" })
  const sessionId = text(field(created, "sessionId"), "session ID")
  assert.equal(field(created, "cloudChat"), true)
  assert.equal(field(created, "started"), true)
  const row = sessions.get(ownerKey)?.get(sessionId)
  assert.ok(row)
  assert.deepEqual(row.messages.map(m => m.text), ["Check availability"])
  assert.equal(row.messages[0]?.id, field(created, "messageId"))
  assert.ok((await send("GET", path)).text.includes(sessionId))
  assert.ok(!(await other("GET", path)).text.includes(sessionId))
  const threads = [{ sessionId }, { commandId: "command_missing" }]
  const status = field(await remote("status", { threads, waitMs: 0 }), "threads")
  assert.ok(Array.isArray(status))
  assert.equal(status[0].state, "waiting")
  assert.equal(status[1].state, "error")
  const event = await readRemoteSessionEventStatus(scope, { sessionId })
  const eventThreads = event.structuredContent?.threads
  assert.ok(Array.isArray(eventThreads))
  assert.equal(eventThreads[0].state, "waiting")
  expectStatus(await other("POST", actionPath("read"), { sessionId }), 404)
  assert.equal(field(await remote("read", { sessionId }), "title"), title)
  const answered = await remote("answer", { sessionId, kind: "permission", requestId: permission.id, decision: "once" })
  assert.equal(field(answered, "state"), "answered")
  assert.equal(row.permissionPending, false)
  row.running = false
  const follow = await remote("send", { sessionId, prompt: "Now check tomorrow" })
  const messageId = text(field(follow, "messageId"), "turn ID")
  await remote("send", { sessionId, messageId, prompt: "Now check tomorrow" })
  assert.deepEqual(row.messages.map(m => m.text), ["Now check tomorrow", "Check availability"])
  expectStatus(await send("POST", actionPath("read"), { cloudChat: true, sessionId }))
  await remote("stop", { sessionId, messageId })
  assert.equal(row.running, false)
  const empty = await remote("create", { target: "cloud", title: "Empty handoff" })
  assert.equal(field(empty, "started"), false)
  assert.equal(sessions.get(ownerKey)?.get(String(field(empty, "sessionId")))?.messages.length, 0)
  const mixed = await executeRemoteSessionCapability({
    ...scope, action: "status", hasWriteScope: false, body: { threads: [{ sessionId: "ses_legacy" }, { sessionId: field(empty, "sessionId") }] },
  }, {
    ...legacy, cloudAvailable: () => true,
    resolveRuntime: async () => ({ ok: false, error: "needs_cloud_setup", message: "Legacy runtime", retryable: false }),
  })
  const states = mixed.structuredContent?.threads
  assert.ok(Array.isArray(states))
  assert.equal(states[0].error.code, "needs_cloud_setup")
  assert.equal(states[1].state, "idle")
})

test("a rejected first prompt retains a recoverable chat reference instead of falling back", async () => {
  const result = await executeRemoteSessionCapability({
    ...scope, action: "create", hasWriteScope: true,
    body: { prompt: "Check the plan", model: { providerId: "openwork", modelId: "unavailable" } },
  })
  assert.equal(result.isError, true)
  assert.equal(result.structuredContent?.error, "model_not_available")
  const sessionId = text(result.structuredContent?.sessionId, "recoverable session ID")
  assert.equal(sessions.get(ownerKey)?.get(sessionId)?.messages.length, 0)
  assert.ok(result.structuredContent?.messageId)
})

test("installed pages can start and reopen only their own member's assignment chats", async () => {
  const { extensionDigest, extensionRelease, sha256 } = await import("@openwork/types/extensions")
  const root = "/v1/org/extensions"
  const code = "export default () => ({features:{}})"
  const release = extensionRelease.parse({ format: 1, id: "office", name: "Office", version: "1.0.0",
    permissions: [], requiredPermissions: [], sessions: "Start a chat for an assignment.", client: { abi: 1, code, sha256: await sha256(code) } })
  const approvedDigest = await extensionDigest(release)
  const install = { id: release.id, expectedRevision: 0, release, approvedDigest, audience: { mode: "everyone" } }
  const route = `${root}/office/1/${approvedDigest}/sessions`
  const first = { op: "create", memberId: owner.memberId, requestId: "cut-1", title: "Review", prompt: "Review the opening." }
  expectStatus(await enabled("openworkModules"))
  expectStatus(await send("PUT", root, { ...install, organizationId: orgId }))
  const before = sessions.get(ownerKey)?.size ?? 0
  expectStatus(await send("POST", route, { ...first, agentId: "not-an-option" }), 400)
  expectStatus(await send("POST", route, { ...first, prompt: " " }), 400)
  expectStatus(await other("POST", route, first), 403)
  expectStatus(await send("POST", `/v1/members/${member.memberId}/openwork-web`, { enabled: false }))
  expectStatus(await other("POST", route, { ...first, memberId: member.memberId }), 403)
  lostCreateReceipt = true
  expectStatus(await send("POST", route, first), 503)
  const created = await send("POST", route, first)
  expectStatus(created)
  const ref = text(field(created.body, "ref"), "opaque reference")
  assert.deepEqual(created.body, { op: "create", ref })
  assert.deepEqual((await send("POST", route, first)).body, created.body)
  expectStatus(await send("POST", route, { ...first, prompt: "Different input" }), 409)
  const second = await send("POST", route, { ...first, requestId: "cut-2" })
  expectStatus(second)
  assert.notEqual(field(second.body, "ref"), ref)
  const open = { op: "open", memberId: owner.memberId, ref }
  const opened = await send("POST", route, open)
  expectStatus(opened)
  const sessionId = text(field(opened.body, "sessionId"), "chat ID")
  assert.deepEqual(opened.body, { op: "open", sessionId, title: first.title })
  assert.equal(sessions.get(ownerKey)?.size, before + 2)
  assert.deepEqual(sessions.get(ownerKey)?.get(sessionId)?.messages.map(m => m.text), [first.prompt])
  expectStatus(await send("POST", route, { ...open, ref: "f".repeat(64) }), 409)
  expectStatus(await send("POST", `/v1/members/${member.memberId}/openwork-web`, { enabled: true }))
  expectStatus(await other("POST", route, { ...open, memberId: member.memberId }), 409)
  expectStatus(await enabled("openworkModules", true, secondOrg.orgId))
  expectStatus(await sameUserOtherOrg("PUT", root, { ...install, organizationId: secondOrg.orgId }))
  expectStatus(await sameUserOtherOrg("POST", route, { ...open, memberId: secondOrg.owner.memberId }), 409)
  const basic = extensionRelease.parse({ ...release, id: "basic", sessions: undefined })
  const digest = await extensionDigest(basic)
  expectStatus(await send("PUT", root, { ...install, id: basic.id, release: basic, approvedDigest: digest, organizationId: orgId }))
  const unchanged = calls.length
  expectStatus(await send("POST", `${root}/basic/1/${digest}/sessions`, first), 403)
  expectStatus(await send("POST", `${root}/office/2/${approvedDigest}/sessions`, open), 409)
  expectStatus(await enabled("cloudChats", false))
  expectStatus(await send("POST", route, first), 404)
  expectStatus(await enabled("cloudChats"))
  assert.equal(calls.length, unchanged)
  expectStatus(await send("PUT", `${root}/office/audience`, { organizationId: orgId, approvedDigest, expectedRevision: 1,
    expectedAudienceRevision: 1, audience: { mode: "members", members: [] } }))
  const previous = calls.length
  expectStatus(await send("POST", route, open), 403)
  expectStatus(await send("POST", route, first), 403)
  assert.equal(calls.length, previous)
})

test("installed pages can control their assignment chats and use the member's computers without reading transcripts", async t => {
  t.after(async () => {
    expectStatus(await enabled("openworkModules", false))
  })
  const { extensionDigest, extensionRelease, sha256 } = await import("@openwork/types/extensions")
  const root = "/v1/org/extensions"
  const code = "export default () => ({features:{}})"
  const release = extensionRelease.parse({ format: 1, id: "assignments", name: "Assignments", version: "1.0.0",
    permissions: [], requiredPermissions: [], sessions: "Manage assignment chats.", client: { abi: 1, code, sha256: await sha256(code) } })
  const approvedDigest = await extensionDigest(release)
  const route = `${root}/${release.id}/1/${approvedDigest}/sessions`
  const post = (body: object) => send("POST", route, { ...body, memberId: owner.memberId })
  const listComputers = { op: "computers" }
  const create = { op: "create", requestId: "bound-1", title: "Compare quotes", prompt: "Review the private supplier quotes.", computerId: "laptop" }

  expectStatus(await enabled("openworkModules"))
  expectStatus(await send("PUT", root, { id: release.id, expectedRevision: 0, release, approvedDigest,
    audience: { mode: "everyone" }, organizationId: orgId }))
  const listed = await post(listComputers)
  expectStatus(listed)
  assert.equal(field(listed.body, "op"), "computers")
  const computers = field(listed.body, "computers")
  assert.ok(Array.isArray(computers))
  assert.deepEqual(computers.map(computer => ({ id: field(computer, "id"), label: field(computer, "label"), online: field(computer, "online") })),
    devices.map(({ id, label, online }) => ({ id, label, online })))
  const memberComputers = await other("POST", route, { ...listComputers, memberId: member.memberId })
  expectStatus(memberComputers)
  assert.deepEqual(memberComputers.body, { op: "computers", computers: [] })
  expectStatus(await post({ ...create, requestId: "offline", computerId: "studio" }), 409)
  expectStatus(await post({ ...create, requestId: "unknown", computerId: "unknown" }), 403)

  const missing = await post({ op: "find", requestId: create.requestId })
  expectStatus(missing)
  assert.deepEqual(missing.body, { op: "find", ref: null })
  const created = await post(create)
  expectStatus(created)
  const ref = text(field(created.body, "ref"), "opaque reference")
  assert.deepEqual(created.body, { op: "create", ref })
  const found = await post({ op: "find", requestId: create.requestId })
  expectStatus(found)
  assert.deepEqual(found.body, { op: "find", ref })
  const empty = await post({ op: "create", requestId: "desk.empty/1", title: "Empty desk 🧑‍💻" })
  expectStatus(empty)
  const emptyRef = text(field(empty.body, "ref"), "empty chat reference")
  const emptyOpen = await post({ op: "open", ref: emptyRef })
  expectStatus(emptyOpen)
  assert.equal(sessions.get(ownerKey)?.get(text(field(emptyOpen.body, "sessionId"), "empty chat ID"))?.messages.length, 0)
  const retry = await post(create)
  expectStatus(retry)
  assert.deepEqual(retry.body, created.body)
  const opened = await post({ op: "open", ref })
  expectStatus(opened)
  const sessionId = text(field(opened.body, "sessionId"), "chat ID")
  const row = sessions.get(ownerKey)?.get(sessionId)
  assert.ok(row)
  assert.equal(row.binding.computerId, "laptop")
  assert.deepEqual(row.messages.map(message => message.text), [create.prompt])

  const get = { op: "get", ref }
  const follow = { op: "send", ref, requestId: "f1", prompt: "Focus on pricing" }
  const stop = { op: "stop", ref }
  const reply = { id: "msg_assignment_reply", type: "assistant", text: "The private quote totals are ready.", time: { created: 82 } }
  row.messages.unshift(reply)
  function checkState(result: Call, status: "idle" | "needs_input", waitingFor: "permission" | null) {
    expectStatus(result)
    assert.equal(field(result.body, "op"), "get")
    const state = field(result.body, "state")
    const version = text(field(state, "version"), "assignment status version")
    assert.equal(field(state, "ref"), ref)
    assert.equal(field(state, "title"), create.title)
    assert.equal(field(state, "computerId"), "laptop")
    assert.equal(field(state, "status"), status)
    assert.equal(field(state, "waitingFor"), waitingFor)
    const latestStep = field(state, "latestStep")
    assert.ok(latestStep === null || typeof latestStep === "string")
    const serialized = JSON.stringify(result.body)
    for (const message of [create.prompt, follow.prompt, reply.text]) assert.ok(!serialized.includes(message), "get exposed chat text")
    return version
  }
  const waiting = checkState(await post(get), "needs_input", "permission")
  expectStatus(await post({ ...get, ref: "f".repeat(64) }), 409)
  expectStatus(await other("POST", route, { ...get, memberId: member.memberId }), 409)
  const forbidden = await other("POST", route, { ...follow, memberId: member.memberId })
  assert.ok(forbidden.status === 403 || forbidden.status === 409, summary(forbidden))

  // Complete the first fake turn before starting the follow-up.
  row.running = false
  row.permissionPending = false
  const idle = checkState(await post(get), "idle", null)
  assert.notEqual(idle, waiting)

  async function pollAcross(afterVersion: string, action: object) {
    const waitMs = 5000
    const before = calls.length
    const started = performance.now()
    let settled = false
    const pending = post({ ...get, afterVersion, waitMs }).finally(() => { settled = true })
    const change = async () => {
      // Give get a chance to observe the old state before changing it.
      while (!settled && performance.now() - started < 2000) {
        if (calls.slice(before).some(call => call.method === "GET" && call.url.pathname === `${cellSession}/${sessionId}/message`)) break
        await delay(10)
      }
      assert.ok(calls.slice(before).some(call => call.method === "GET" && call.url.pathname === `${cellSession}/${sessionId}/message`),
        "long poll did not observe the assignment")
      await delay(50)
      assert.equal(settled, false, "long poll returned before the assignment changed")
      return post(action)
    }
    const [polled, result] = await Promise.all([pending, change()])
    assert.ok(performance.now() - started < waitMs - 500, "long poll waited for its deadline instead of waking on the change")
    assert.equal(field(polled.body, "state", "changed"), true, summary(polled))
    return { polled, result }
  }

  const sent = await pollAcross(idle, follow)
  expectStatus(sent.result)
  assert.deepEqual(sent.result.body, { op: "send", ref, alreadyPresent: false })
  const running = checkState(sent.polled, "needs_input", "permission")
  assert.notEqual(running, idle)
  const sentAgain = await post(follow)
  expectStatus(sentAgain)
  assert.deepEqual(sentAgain.body, { op: "send", ref, alreadyPresent: true })
  expectStatus(await post({ ...follow, prompt: "A different follow-up" }), 409)
  assert.equal(row.messages.filter(message => message.text === follow.prompt).length, 1)

  // Leave a reply after the last user message so interruption is observed as idle, not awaiting a first reply.
  row.messages.unshift({ ...reply, id: "msg_assignment_follow_up_reply", time: { created: 83 } })
  const beforeStop = checkState(await post(get), "needs_input", "permission")
  const stopped = await pollAcross(beforeStop, stop)
  expectStatus(stopped.result)
  assert.deepEqual(stopped.result.body, { op: "stop", ref, stopped: true })
  assert.equal(row.running, false)
  const stoppedVersion = checkState(stopped.polled, "idle", null)
  assert.notEqual(stoppedVersion, beforeStop)
  assert.equal(checkState(await post(get), "idle", null), stoppedVersion)
  const unchangedPoll = await post({ ...get, afterVersion: stoppedVersion, waitMs: 50 })
  expectStatus(unchangedPoll)
  assert.deepEqual(unchangedPoll.body, { op: "get", unchanged: true, version: stoppedVersion })

  expectStatus(await send("PUT", `${root}/${release.id}/audience`, { organizationId: orgId, approvedDigest, expectedRevision: 1,
    expectedAudienceRevision: 1, audience: { mode: "members", members: [] } }))
  const beforeRevoked = calls.length
  for (const operation of [follow, stop, get, listComputers]) expectStatus(await post(operation), 403)
  assert.equal(calls.length, beforeRevoked)
})

test("extension session channels relay only scoped, approved requests and revoke live grants", async t => {
  expectStatus(await enabled("openworkModules"))
  t.after(async () => {
    expectStatus(await enabled("openworkModules", false))
  })
  const { extensionDigest, extensionRelease, sha256 } = await import("@openwork/types/extensions")
  const root = "/v1/org/extensions"
  const code = "export default () => ({features:{}})"
  const release = extensionRelease.parse({ format: 1, id: "peer-review", name: "Peer Review", version: "1.0.0",
    permissions: [], requiredPermissions: [], sessions: "Coordinate an outline review.", client: { abi: 1, code, sha256: await sha256(code) } })
  const digest = await extensionDigest(release)
  const pin = { id: release.id, revision: 1, digest }
  const grant = { memberId: owner.memberId, pin }
  const route = `${root}/${pin.id}/${pin.revision}/${pin.digest}/sessions`
  const post = (body: object) => send("POST", route, { ...body, memberId: owner.memberId })
  const asMember = (body: object) => other("POST", route, { ...body, memberId: member.memberId })
  expectStatus(await send("PUT", root, { id: pin.id, expectedRevision: 0, release, approvedDigest: digest,
    audience: { mode: "everyone" }, organizationId: orgId }))

  async function create(post: (input: object) => Promise<Call>, id: string, title: string) {
    const result = await post({ op: "create", requestId: id, title })
    expectStatus(result)
    const ref = text(field(result.body, "ref"), "participant reference")
    const opened = await post({ op: "open", ref })
    expectStatus(opened)
    return { ref, sessionId: text(field(opened.body, "sessionId"), "native participant session") }
  }
  const writerTitle = "Draft outline"
  const reviewerTitle = "Review outline"
  const writer = { id: "writer", name: "Writer", ...await create(post, "writer", writerTitle) }
  const reviewer = { id: "reviewer", name: "Reviewer", ...await create(post, "reviewer", reviewerTitle) }
  const outsider = await create(asMember, "outsider", "Other member's outline")
  const third = await create(post, "editor", "Edit outline")
  const participants = [writer, reviewer].map(({ id, ref, name }) => ({ id, ref, name }))
  const lookup = { op: "channelOpen", key: "outline", participants }
  const wireCalls = () => calls.filter(call => call.url.pathname === cellChannels)
  const beforeLookup = wireCalls().length
  expectStatus(await post({ ...lookup, participants: [writer, participants[1]] }), 400)
  expectStatus(await other("POST", route, { ...lookup, memberId: owner.memberId }), 403)
  expectStatus(await asMember(lookup), 409)
  expectStatus(await post({ ...lookup, participants: [participants[0], { ...participants[1], ref: outsider.ref }] }), 409)
  assert.equal(wireCalls().length, beforeLookup)

  const preview = await post(lookup)
  expectStatus(preview)
  const id = text(field(preview.body, "id"), "opaque channel ID")
  assert.match(id, /^[a-f0-9]{64}$/)
  assert.deepEqual(preview.body, { op: "channelOpen", id, stopped: false, approved: false, titles: [writerTitle, reviewerTitle] })
  const wire = { op: "channelOpen", id, grant, participants: [reviewer, writer] }
  assert.deepEqual(wireCalls().slice(beforeLookup).map(call => [call.method, call.owner, call.body]), [["POST", ownerKey, wire]])
  const read = { op: "channelRead", id, after: 1 }
  const stop = { op: "channelStop", id }
  const follow = { op: "send", ref: writer.ref, channelId: id, requestId: "first-turn", prompt: "Start the outline review." }
  expectStatus(await post(follow), 409)
  const confirmed = await post({ ...lookup, participants: [...participants].reverse(), confirm: true })
  expectStatus(confirmed)
  assert.deepEqual(confirmed.body, { op: "channelOpen", id, stopped: false, approved: true, titles: [reviewerTitle, writerTitle] })
  assert.deepEqual(wireCalls().at(-1)?.body, { ...wire, confirm: true })
  const reopened = await post(lookup)
  expectStatus(reopened)
  assert.deepEqual(reopened.body, { op: "channelOpen", id, stopped: false, approved: true, titles: [writerTitle, reviewerTitle] })

  const beforeSend = wireCalls().length
  expectStatus(await post({ ...follow, delivery: "steer" }), 400)
  expectStatus(await post({ ...follow, messageId: `msg_${"a".repeat(32)}` }), 400)
  assert.equal(wireCalls().length, beforeSend)
  expectStatus(await post({ ...follow, ref: third.ref }), 403)
  for (let attempt = 0; attempt < 2; attempt++) {
    const sent = await post(follow)
    expectStatus(sent)
    assert.deepEqual(sent.body, { op: "send", ref: writer.ref, queued: true, position: 1 })
  }
  const [firstSend, retriedSend] = wireCalls().slice(-2).map(call => call.body)
  const messageId = text(field(firstSend, "messageId"), "server-derived message ID")
  assert.match(messageId, /^msg_[a-f0-9]{32}$/)
  assert.deepEqual(firstSend, { op: "send", id, grant, sessionId: writer.sessionId, messageId, text: follow.prompt })
  assert.deepEqual(retriedSend, firstSend)
  const firstPage = await post({ op: "channelRead", id })
  expectStatus(firstPage)
  assert.deepEqual(firstPage.body, { op: "channelRead", id, stopped: false, messages: [channelMessage], more: false })
  const nextPage = await post(read)
  expectStatus(nextPage)
  assert.deepEqual(nextPage.body, { op: "channelRead", id, stopped: false, messages: [], more: false })
  assert.deepEqual(wireCalls().at(-1)?.body, { ...read, grant })
  expectStatus(await asMember(read), 409)
  assert.deepEqual(wireCalls().at(-1)?.body, { ...read, grant: { ...grant, memberId: member.memberId } })
  assert.equal(wireCalls().at(-1)?.owner, memberKey)

  const checkGrant = (body: object, headers: Record<string, string> = {}, query = "") => den.app.request(`/v1/internal/cloud-chats/channel-access${query}`, {
    method: "POST",
    headers: { authorization: `Bearer ${serviceToken}`, "content-type": "application/json", "x-openwork-chat-owner": ownerKey, ...headers },
    body: JSON.stringify(body),
  })
  const allowed = await checkGrant(grant)
  assert.equal(allowed.status, 200)
  assert.deepEqual(await allowed.json(), { allowed: true })
  assert.equal(allowed.headers.get("cache-control"), "no-store")
  assert.equal((await checkGrant(grant, { authorization: `Bearer ${cellToken}` })).status, 401)
  assert.equal((await checkGrant(grant, { origin: "https://example.test" })).status, 401)
  assert.equal((await checkGrant(grant, { "x-openwork-chat-owner": "invalid" })).status, 400)
  assert.equal((await checkGrant({ ...grant, sessionId: writer.sessionId })).status, 400)
  assert.equal((await checkGrant(grant, {}, "?extra=1")).status, 404)
  assert.equal((await checkGrant(grant, { "x-openwork-chat-owner": memberKey })).status, 403)
  assert.equal((await checkGrant({ ...grant, memberId: secondOrg.owner.memberId }, { "x-openwork-chat-owner": secondOrgKey })).status, 403)
  assert.equal((await checkGrant({ ...grant, pin: { ...pin, revision: pin.revision + 1 } })).status, 403)

  // Stop another channel independently; the original must still be live at revocation.
  const separate = await post({ ...lookup, key: "second-outline", confirm: true })
  expectStatus(separate)
  const separateId = text(field(separate.body, "id"), "separate channel ID")
  assert.notEqual(separateId, id)
  const stopped = await post({ ...stop, id: separateId })
  expectStatus(stopped)
  assert.deepEqual(stopped.body, { op: "channelStop", stopped: true })
  assert.deepEqual(wireCalls().at(-1)?.body, { ...stop, id: separateId, grant })
  expectStatus(await post({ ...follow, channelId: separateId }), 409)
  expectStatus(await post(follow))

  expectStatus(await send("PUT", `${root}/${pin.id}/audience`, { organizationId: orgId, approvedDigest: digest,
    expectedRevision: pin.revision, expectedAudienceRevision: 1, audience: { mode: "members", members: [] } }))
  const beforeRevoked = calls.length
  const revoked = await checkGrant(grant)
  assert.equal(revoked.status, 403)
  assert.deepEqual(await revoked.json(), { error: "forbidden" })
  for (const action of [lookup, { ...lookup, confirm: true }, read, stop, follow]) expectStatus(await post(action), 403)
  assert.equal(calls.length, beforeRevoked)
})

test("turning off Cloud chats hides the chat and its picker without deleting native state", async () => {
  expectStatus(await enabled("cloudChats", false))
  const start = calls.length
  expectStatus(await send("GET", path), 404)
  expectStatus(await send("GET", bindingPath), 404)
  const delegated = `ses_owcloud${"a".repeat(32)}`
  expectStatus(await send("POST", actionPath("read"), { sessionId: delegated }), 404)
  const created = await executeRemoteSessionCapability({ ...scope, action: "create", hasWriteScope: true, body: { prompt: "Check the plan" } }, {
    ...legacy, resolveRuntime: async ({ provisionIfMissing }) => {
      assert.equal(provisionIfMissing, true)
      return { ok: false, error: "needs_cloud_setup", message: "Legacy runtime", retryable: false }
    },
  })
  assert.equal(created.structuredContent?.error, "needs_cloud_setup")
  assert.equal(calls.length, start)
  assert.equal(storedChat().title, chat.title)
})
