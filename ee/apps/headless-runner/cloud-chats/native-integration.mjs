import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { after, before, describe, test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { startLocalCloud } from "./local.mjs"

const chats = "/v1/cloud/chats"
const engine = `${chats}/engine/opencode2`
const remote = "/v1/remote-sessions"
const streamPrompt = "Stream the parity sample"
const streamReply = "First sample arrives before the final sample."
const secondPrompt = "From Desktop"
const secondReply = `Echo: ${secondPrompt}`
const publicEventTypes = /^(server\.connected$|session\.|permission\.|form\.)/
const privateProviders = new Set(["openwork-responses", "openwork-anthropic", "openwork-google"])
const newId = prefix => `${prefix}_${randomUUID().replaceAll("-", "")}`
const testOptions = { timeout: 60_000 }

function requireStatus(result, status, operation) {
  assert.equal(result.status, status, operation)
  return result.body
}

function nativeFetch({ denUrl, orgId }, member, method, path, { body, signal, accept = "application/json" } = {}) {
  const headers = { "x-openwork-org-id": orgId, accept }
  if (member) headers.authorization = `Bearer ${member.token}`
  if (body !== undefined) headers["content-type"] = "application/json"
  return fetch(`${denUrl}${engine}${path}`, {
    method, headers, redirect: "error", signal: signal ?? AbortSignal.timeout(20_000),
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function sendTurn(request, sessionId, messageId, prompt) {
  return request("POST", `${remote}/send`, { cloudChat: true, sessionId, messageId, prompt, expectedBindingRevision: null })
}

async function nativeStatus(cloud, member, status, method, path, body) {
  const response = await nativeFetch(cloud, member, method, path, { body })
  const text = await response.text()
  assert.equal(response.status, method === "PUT" && status === 404 ? 405 : status, `${method} ${path}`)
  return text
}

async function nativeJson(cloud, member, method, path, body) {
  const response = await nativeFetch(cloud, member, method, path, { body })
  const text = await response.text()
  assert.ok(response.ok, `${method} ${path}: HTTP ${response.status} ${text}`)
  const payload = JSON.parse(text)
  assert.ok(Object.hasOwn(payload, "data"), `${method} ${path} must return a data envelope`)
  return payload
}

async function nativeMutation(cloud, member, method, path, body) {
  const response = await nativeFetch(cloud, member, method, path, { body })
  const text = await response.text()
  assert.ok(response.ok, `${method} ${path}: HTTP ${response.status} ${text}`)
  if (text) assert.ok(Object.hasOwn(JSON.parse(text), "data"), `${method} ${path} must return a data envelope or no content`)
}

async function eventually(t, label, read) {
  const deadline = performance.now() + 20_000
  do {
    const value = await read()
    if (value) return value
    await delay(50, undefined, { signal: t.signal })
  } while (performance.now() < deadline)
  assert.fail(`Timed out waiting for ${label}`)
}

async function subscribe(cloud, member, streams) {
  const controller = new AbortController()
  const stream = { controller, events: [], raw: "", done: null, ended: false, error: null }
  streams.push(stream)
  const response = await nativeFetch(cloud, member, "GET", "/api/event", {
    accept: "text/event-stream", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
  })
  assert.equal(response.status, 200, "open native event stream")
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream\b/i)
  stream.done = (async () => {
    let pending = ""
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      stream.raw += chunk
      pending += chunk
      for (;;) {
        const boundary = /\r\n\r\n|\n\n|\r\r/.exec(pending)
        if (!boundary) break
        const frame = pending.slice(0, boundary.index)
        pending = pending.slice(boundary.index + boundary[0].length)
        const data = frame.split(/\r\n|\n|\r/).filter(line => line.startsWith("data:"))
          .map(line => line.slice(5).replace(/^ /, "")).join("\n")
        if (!data) continue
        let event = JSON.parse(data)
        if (typeof event === "string") event = JSON.parse(event)
        stream.events.push({ event, at: performance.now() })
      }
    }
  })().catch(error => {
    if (!controller.signal.aborted) stream.error = error
  }).finally(() => { stream.ended = true })
  return stream
}

function sessionEvents(stream, sessionId, type) {
  if (stream.error) throw stream.error
  assert.ok(!stream.ended, "native event stream closed unexpectedly")
  return stream.events.filter(({ event }) => event.data?.sessionID === sessionId && event.type === type)
}

function assertPublicEvents(stream) {
  if (stream.error) throw stream.error
  assert.doesNotMatch(stream.raw, /openworkPromptContext|openworkServerContext/)
  for (const { event } of stream.events) {
    assert.match(event.type, publicEventTypes)
    JSON.stringify(event, (key, value) => {
      if (key === "providerID") assert.ok(!privateProviders.has(value), "event must not reveal an internal provider ID")
      return value
    })
  }
}

function messageText(message) {
  return message.content?.filter(part => part.type === "text").map(part => part.text).join("") ?? message.text
}

function elapsed(t, label, start) {
  t.diagnostic(`${label}: ${Math.round(performance.now() - start)} ms`)
}

describe("native OpenCode V2 through Den Cloud chats", { concurrency: false, timeout: 360_000 }, () => {
  const sessionId = newId("ses")
  const session = `/api/session/${sessionId}`
  const outsiderId = newId("ses")
  const firstId = newId("msg")
  const secondId = newId("msg")
  const blockedId = newId("msg")
  const deniedSessionCalls = [
    ["POST", `${session}/prompt`, { id: newId("msg"), text: "No native send" }],
    ["DELETE", `${session}/message/${firstId}`],
    ["POST", `${session}/agent`, { agent: "plan" }],
    ["POST", `${session}/shell`, { command: "echo denied" }],
    ["POST", `${session}/revert/commit`],
    ["PUT", `/api/experimental/session/${sessionId}/instructions/entries/openwork-context`, { value: "Denied" }],
  ]
  const invalidPatches = [{ metadata: {} }, { permissions: [] }]
  const title = "Native parity chat"
  const renamed = "Native parity chat renamed"
  const streams = []
  let cloud, sender, other, outsider, ownerEvents, outsiderEvents, outsiderActive, forkId, sentAt

  const get = async path => (await nativeJson(cloud, cloud.owner, "GET", path)).data
  const mutate = (method, path, body) => nativeMutation(cloud, cloud.owner, method, path, body)
  const directory = async () => requireStatus(await sender("GET", chats), 200, "read chat directory").chats
  const listed = async () => (await directory()).find(chat => chat.sessionId === sessionId)
  const messages = async path => {
    const page = await nativeJson(cloud, cloud.owner, "GET", `${path}/message`)
    return page.cursor ? page.data.toReversed() : page.data
  }
  const replies = async id => (await messages(`/api/session/${id}`))
    .filter(message => message.type === "assistant").map(messageText)

  before(async () => {
    assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL?.trim() && !process.env.OPENWORK_CHAT_MODEL_ID?.trim(),
      "Unset model overrides to use the deterministic loopback model")
    cloud = await startLocalCloud({ web: false })
    sender = cloud.den.as(cloud.owner, cloud.orgId)
    requireStatus(await sender("POST", chats, { sessionId, title }), 200, "create chat through the directory API")
  }, { timeout: 120_000 })

  after(async () => {
    for (const stream of streams) stream.controller.abort()
    await Promise.all(streams.map(stream => stream.done))
    await cloud?.close()
  }, { timeout: 60_000 })

  test("1. The native session and list return the chat created through Den", testOptions, async t => {
    const start = performance.now()
    const [opened, sessions] = await Promise.all([get(session), get("/api/session?limit=1")])
    assert.equal(opened.id, sessionId)
    assert.deepEqual(sessions.map(({ id }) => id), [sessionId])
    elapsed(t, "Read native session and list", start)
  })

  test("2. Renaming the native session persists and updates the chat directory", testOptions, async t => {
    const start = performance.now()
    assert.equal((await listed())?.title, title)
    await mutate("PATCH", session, { title: renamed })
    assert.equal((await listed())?.title, renamed)
    assert.equal((await get(session)).title, renamed)
    elapsed(t, "Rename and read back through both APIs", start)
  })

  test("3. Den rejects sends and forks while a turn runs, then accepts a second turn when idle", testOptions, async t => {
    other = await cloud.den.newMember(cloud.owner, cloud.orgId, "Other Cloud Chat Member")
    requireStatus(await sender("POST", `/v1/members/${other.memberId}/openwork-web`, { enabled: true }), 200, "entitle another member")
    outsider = cloud.den.as(other, cloud.orgId)
    requireStatus(await outsider("POST", chats, { sessionId: outsiderId, title: "Another member's chat" }), 200,
      "verify the second member can create a private chat")
    const [ownerStream, outsiderStream] = await Promise.all([
      subscribe(cloud, cloud.owner, streams), subscribe(cloud, other, streams),
    ])
    ownerEvents = ownerStream
    outsiderEvents = outsiderStream

    async function waitForCompletion(messageId, count) {
      await eventually(t, `execution ${count} to succeed on the event stream`, () =>
        sessionEvents(ownerEvents, sessionId, "session.execution.succeeded").length >= count)
      await eventually(t, `durable run ${count} to complete`, async () => {
        const { runs } = requireStatus(await sender("GET", `${chats}/${sessionId}/runs`), 200, "read durable run state")
        const status = runs.find(run => run.messageId === messageId)?.status
        assert.ok(!["failed", "cancelled", "unknown"].includes(status), `the turn ended with ${status}`)
        return status === "completed"
      })
    }

    sentAt = performance.now()
    const first = requireStatus(await sendTurn(sender, sessionId, firstId, streamPrompt), 200, "send streaming turn through Den")
    assert.equal(first.messageId, firstId)
    await eventually(t, "the owner's first live text delta", () => sessionEvents(ownerEvents, sessionId, "session.text.delta")[0])
    const busyAt = performance.now()
    const [busySend, busyFork, active, otherActive, busyDelete] = await Promise.all([
      sendTurn(sender, sessionId, blockedId, secondPrompt),
      nativeStatus(cloud, cloud.owner, 409, "POST", `${session}/fork`, { before: firstId }),
      get("/api/session/active"), nativeJson(cloud, other, "GET", "/api/session/active"),
      nativeStatus(cloud, cloud.owner, 409, "DELETE", session),
    ])
    assert.equal(requireStatus(busySend, 409, "refuse a second turn while busy").error, "cloud_run_busy")
    assert.equal(JSON.parse(busyFork).error, "cloud_run_busy")
    assert.equal(JSON.parse(busyDelete).error, "cloud_run_busy")
    assert.equal(active[sessionId]?.type, "running", "the streaming turn is active during the second send")
    assert.deepEqual(await get(`${session}/inbox`), [], "a rejected send must not add anything to the inbox")
    outsiderActive = otherActive.data
    elapsed(t, "Busy send and fork rejected with an empty inbox", busyAt)

    await waitForCompletion(firstId, 1)
    const second = requireStatus(await sendTurn(sender, sessionId, secondId, secondPrompt), 200, "send another turn after completion")
    assert.equal(second.messageId, secondId)
    await waitForCompletion(secondId, 2)
    const transcript = await messages(session)
    const turns = transcript.filter(message => ["user", "assistant"].includes(message.type))
    assert.deepEqual(turns.map(message => [message.type, messageText(message)]), [
      ["user", streamPrompt], ["assistant", streamReply], ["user", secondPrompt], ["assistant", secondReply],
    ])
    assert.deepEqual(turns.filter(message => message.type === "user").map(message => message.id), [firstId, secondId])
    for (const { id } of turns) assert.ok(typeof id === "string" && id.length > 0)
    assert.equal(new Set(turns.map(message => message.id)).size, turns.length)
    elapsed(t, "First send to two durable replies", sentAt)
  })

  test("4. The native event stream exposes partial text before completion, without internal context", testOptions, async t => {
    const [firstDelta] = sessionEvents(ownerEvents, sessionId, "session.text.delta")
    const [firstCompletion] = sessionEvents(ownerEvents, sessionId, "session.execution.succeeded")
    assert.ok(firstDelta && firstCompletion)
    const delta = firstDelta.event.data.delta
    assert.ok(delta && streamReply.startsWith(delta) && delta !== streamReply, "first event carries only partial text")
    assert.ok(firstDelta.at < firstCompletion.at, "the owner sees partial text before the first completion")
    assertPublicEvents(ownerEvents)
    assertPublicEvents(outsiderEvents)
    t.diagnostic(`Send to first text delta: ${Math.round(firstDelta.at - sentAt)} ms; first completion: ${Math.round(firstCompletion.at - sentAt)} ms`)
  })

  test("5. Forks copy history and Ask, but never grant a Computer selection", testOptions, async t => {
    const start = performance.now()
    const computerPath = id => `${chats}/${id}/computer`
    const binding = async id => requireStatus(await sender("GET", computerPath(id)), 200, "read Computer binding")
    const select = async (computerId, revision, approval) => requireStatus(
      await sender("PUT", computerPath(sessionId), { computerId, revision, approval }), 200, "select Computer and approval mode")
    const none = await select(null, null, "ask")
    const { data: fork } = await nativeJson(cloud, cloud.owner, "POST", `${session}/fork`, {})
    assert.match(fork.id, /^ses_[a-zA-Z0-9]+$/)
    assert.notEqual(fork.id, sessionId)
    forkId = fork.id
    const forkBinding = await binding(forkId)
    assert.equal(forkBinding.approval, "ask")
    assert.equal(forkBinding.computerId, null)
    assert.ok(forkBinding.revision, "No Computer must be explicit, not eligible for automatic selection")
    assert.notEqual(forkBinding.revision, none.revision)
    assert.deepEqual(await binding(sessionId), none)
    assert.deepEqual(await replies(forkId), [streamReply, secondReply])

    const laptop = await select("laptop", none.revision, "ask")
    assert.equal(laptop.computerId, "laptop")
    const { data: earlier } = await nativeJson(cloud, cloud.owner, "POST", `${session}/fork`, { before: secondId })
    assert.match(earlier.id, /^ses_[a-zA-Z0-9]+$/)
    assert.notEqual(earlier.id, sessionId)
    assert.notEqual(earlier.id, forkId)
    const earlierBinding = await binding(earlier.id)
    assert.equal(earlierBinding.approval, "ask")
    assert.equal(earlierBinding.computerId, null)
    assert.ok(earlierBinding.revision)
    assert.notEqual(earlierBinding.revision, laptop.revision)
    assert.deepEqual(await binding(sessionId), laptop)
    assert.deepEqual(await binding(forkId), forkBinding)
    assert.deepEqual(await replies(earlier.id), [streamReply])
    assert.deepEqual(await replies(sessionId), [streamReply, secondReply])
    elapsed(t, "Fork all replies and fork before the second turn", start)
  })

  test("6. Staging and clearing a native revert round-trips its message ID", testOptions, async t => {
    const start = performance.now()
    assert.equal((await get(session)).revert?.messageID ?? null, null)
    await mutate("POST", `${session}/revert/stage`, { messageID: secondId })
    assert.equal((await get(session)).revert?.messageID, secondId)
    await mutate("DELETE", `${session}/revert`)
    assert.equal((await get(session)).revert?.messageID ?? null, null)
    elapsed(t, "Stage and clear revert", start)
  })

  test("7. Archiving hides the chat from the default directory and restoring brings it back", testOptions, async t => {
    const start = performance.now()
    assert.equal((await listed())?.title, renamed)
    await mutate("PATCH", session, { archived: true })
    assert.ok((await get(session)).time.archived > 0, "An archived session must expose its archive timestamp")
    assert.equal(await listed(), undefined)
    assert.ok((await get("/api/session?archived=true&limit=20")).some(chat => chat.id === sessionId))
    await mutate("PATCH", session, { archived: false })
    assert.equal((await listed())?.title, renamed)
    elapsed(t, "Archive and restore in the directory", start)
  })

  test("8. Another entitled member cannot use the owner's session routes or receive its events", testOptions, async t => {
    const start = performance.now()
    const calls = [
      ["GET", session], ["PATCH", session, { title: "Not my chat" }], ["DELETE", session],
      ["GET", `${session}/message`], ["GET", `${session}/inbox`],
      ["POST", `${session}/fork`, {}], ["POST", `${session}/fork`, { before: secondId }],
      ["GET", `/api/session/${forkId}/message`],
      ["POST", `${session}/revert/stage`, { messageID: secondId }], ["DELETE", `${session}/revert`],
      ["PATCH", session, { archived: true }], ["PATCH", session, { archived: false }],
      ...invalidPatches.map(body => ["PATCH", session, body]), ...deniedSessionCalls,
    ]
    for (const [method, path, body] of calls) await nativeStatus(cloud, other, 404, method, path, body)
    const { data: sessions } = await nativeJson(cloud, other, "GET", "/api/session?limit=20")
    assert.deepEqual(sessions.map(({ id }) => id), [outsiderId], "the collection only shows the member's session")
    assert.ok(!Object.hasOwn(outsiderActive, sessionId), "the member cannot see the owner's active turn")
    assert.ok(!(requireStatus(await outsider("GET", chats), 200, "read the second member's directory").chats)
      .some(chat => chat.sessionId === sessionId || chat.sessionId === forkId))
    requireStatus(await sendTurn(outsider, outsiderId, newId("msg"), "From Web"), 200, "send the second member's own turn through Den")
    await eventually(t, "the other member's own live text delta", () => sessionEvents(outsiderEvents, outsiderId, "session.text.delta")[0])
    assertPublicEvents(outsiderEvents)
    for (const marker of [sessionId, forkId, firstId, secondId, blockedId, streamPrompt, streamReply, secondReply]) {
      assert.ok(!outsiderEvents.raw.includes(marker), "the other member's event stream must not contain owner events")
    }
    elapsed(t, "Check cross-member routes and both event streams", start)
  })

  test("9. The native passthrough exposes only the approved routes and fields", testOptions, async t => {
    const start = performance.now()
    const allowedCatalogs = ["/api/command", "/api/skill", "/api/form", "/api/experimental/job?status=running"]
    const [agents, shells, ...catalogs] = await Promise.all([
      get("/api/agent"), get("/api/shell"), ...allowedCatalogs.map(get),
    ])
    assert.deepEqual(agents.map(({ id }) => id).sort(), ["build", "plan"])
    const agentKeys = new Set(["id", "name", "description", "mode", "hidden", "color"])
    for (const agent of agents) assert.ok(Object.keys(agent).every(key => agentKeys.has(key)), "only public agent keys are allowed")
    assert.deepEqual(shells, [])
    for (const [index, catalog] of catalogs.entries()) assert.ok(Array.isArray(catalog), `${allowedCatalogs[index]} must return a list`)

    const denied = [
      ...["config", "provider", "mcp", "pty", "credential", "plugin"].map(name => ["GET", `/api/${name}`]),
      ["POST", "/api/rpc/x/y", {}], ["POST", "/api/session", { id: newId("ses"), title: "No native create" }],
      ...deniedSessionCalls,
    ]
    for (const [method, path, body] of denied) await nativeStatus(cloud, cloud.owner, 404, method, path, body)
    for (const body of invalidPatches) await nativeStatus(cloud, cloud.owner, 400, "PATCH", session, body)
    await nativeStatus(cloud, cloud.owner, 400, "GET", "/api/agent?x=1")
    await nativeStatus(cloud, null, 401, "GET", session)
    await nativeStatus(cloud, cloud.owner, 400, "DELETE", `${session}?all=true`)
    await nativeStatus(cloud, cloud.owner, 400, "DELETE", session, { id: forkId })
    assert.equal((await get(session)).id, sessionId, "the denied delete must leave the session intact")
    elapsed(t, "Read allowed catalogs and reject denied native requests", start)
  })

  test("10. Deleting a chat removes its transcript and leaves its fork readable", testOptions, async () => {
    await nativeStatus(cloud, cloud.owner, 204, "DELETE", session)
    assert.equal(await listed(), undefined)
    await nativeStatus(cloud, cloud.owner, 404, "GET", session)
    await nativeStatus(cloud, cloud.owner, 404, "GET", `${session}/message`)
    await nativeStatus(cloud, cloud.owner, 404, "DELETE", session)
    assert.notEqual((await sender("POST", chats, { sessionId, title })).status, 200)
    assert.equal(await listed(), undefined)
    assert.deepEqual(await replies(forkId), [streamReply, secondReply])
  })
})
