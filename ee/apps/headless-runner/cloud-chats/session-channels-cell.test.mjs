import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { startChatHost } from "./host.mjs"
import { startTestModel } from "./test-model.mjs"

const owner = "org_fixture:usr_fixture"
const cellToken = "fixture-cell-token"
const denToken = "fixture-den-token"
const grant = { memberId: "member_fixture", pin: { id: "peer-fixture", revision: 1, digest: "d".repeat(64) } }
const id = "c".repeat(64)
const participants = [
  { id: "sender", ref: "a".repeat(64), name: "Fixture Sender", sessionId: `ses_${"a".repeat(32)}` },
  { id: "receiver", ref: "b".repeat(64), name: "Fixture Receiver", sessionId: `ses_${"b".repeat(32)}` },
]
const [sender, receiver] = participants.map(participant => participant.sessionId)
const computers = ["a", "b"].map((digit, index) => ({
  id: `rdv_${digit.repeat(26)}`, label: `Test computer ${index + 1}`,
  folder: `/shared/${digit.repeat(64)}`, kind: "member_machine", online: true,
}))
const senderPrivate = "Sender-only history: private-sender-517"
const receiverPrivate = "Receiver-only history: private-receiver-834"
const ask = "Start the approved exchange and ask the Receiver to check a fixture."
const question = "Peer question: what is the fixture total?"
const answer = "Peer reply: the total is 17."
const after = "Ordinary follow-up outside the exchange."
const pending = "Request a review while the other chat is busy."
const withdrawn = "This queued peer request must never reach inference."
const humanMessageId = `msg_${"1".repeat(32)}`
const peerId = /\bmsg_[a-f0-9]{32}\b/g
const say = (content, pause) => ({ delta: { content }, finish: "stop", pause })

test("existing chats exchange an explicit reply through workerd, with the sender still busy", {
  timeout: 110_000, skip: !process.env.WORKERD_BIN || !process.env.NODE_PATH,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "ow-session-channels-"))
  let model, host, den
  const original = Promise.withResolvers()
  t.after(async () => {
    original.resolve()
    await host?.close()
    if (den?.listening) {
      den.closeAllConnections()
      await new Promise(resolve => den.close(resolve))
    }
    await model?.close()
    await rm(root, { recursive: true, force: true })
  })

  let allowed = false
  const checks = []
  den = createServer(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${denToken}` || request.headers["x-openwork-chat-owner"] !== owner) {
      return response.writeHead(401).end()
    }
    response.setHeader("content-type", "application/json")
    if (request.method === "GET" && request.url === "/v1/internal/cloud-chats/context") {
      return response.end(JSON.stringify({ context: "" }))
    }
    if (request.method === "GET" && request.url === "/v1/internal/cloud-chats/computers") {
      return response.end(JSON.stringify({ computers }))
    }
    if (request.method !== "POST" || request.url !== "/v1/internal/cloud-chats/channel-access") {
      return response.writeHead(404).end()
    }
    let body
    try {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
      assert.deepEqual(body, grant)
    } catch {
      return response.writeHead(400).end()
    }
    checks.push(allowed)
    return response.writeHead(allowed ? 200 : 403).end(JSON.stringify({ allowed }))
  }).listen(0, "127.0.0.1")
  await once(den, "listening")

  const observations = []
  let modelFailure
  model = await startTestModel({ extend: ({ prompt, offered, toolCall, messages }) => {
    const stage = [senderPrivate, receiverPrivate, ask, question, answer, after, pending, withdrawn].find(marker => prompt.includes(marker))
    if (!stage) return
    const context = JSON.stringify(messages)
    const send = offered("message_peer")
    const reply = offered("reply_to_peer")
    const lastWasTool = messages.at(-1)?.role === "tool"
    observations.push({ stage, send, reply, context })
    const fail = message => { modelFailure ??= message; return say("Fixture failed.") }
    if (stage === withdrawn) return fail("A withdrawn request reached the model")
    if (stage === pending) {
      if (lastWasTool) return say("Review queued.")
      if (!send) return fail("No messaging tool for the second assignment")
      return toolCall("message_peer", { to: "receiver", text: withdrawn, requestId: "delayed" })
    }
    if (stage === ask) {
      if (!lastWasTool) {
        if (!send) return fail("The linked sender turn was not offered message_peer")
        return toolCall("message_peer", { to: "receiver", text: question, requestId: "question-once" })
      }
      return original.promise.then(() => say("Sender finished its original turn."))
    }
    if (stage === question) {
      if (lastWasTool) return say("Receiver finished its turn.")
      if (!reply) return fail("The linked receiver turn was not offered reply_to_peer")
      const replyIds = [...new Set(context.match(peerId))]
      if (replyIds.length !== 1) return fail(`Expected one reply target in the receiver context, saw ${replyIds.length}`)
      return toolCall("reply_to_peer", { text: answer, requestId: "reply-once" })
    }
    if (stage === answer) return say("Sender received the explicit peer reply.")
    if (send || reply) return fail("An ordinary turn was offered a peer tool")
    return say("Ordinary turn finished.")
  } })
  host = await startChatHost({ root, env: {
    OPENWORK_CHAT_CELL_TOKEN: cellToken,
    OPENWORK_CHAT_DEN_URL: `http://127.0.0.1:${den.address().port}`,
    OPENWORK_CHAT_DEN_TOKEN: denToken,
    OPENWORK_CHAT_MODEL_URL: model.url, OPENWORK_CHAT_MODEL_ID: "local-test", OPENWORK_CHAT_MODEL_KEY: "fixture-model-key",
  } })

  async function api(path, body, expected = 200, method = body ? "POST" : "GET", member = false) {
    const response = await fetch(`${host.url}${path}`, {
      method, body: body && JSON.stringify(body), signal: AbortSignal.any([t.signal, AbortSignal.timeout(8_000)]),
      headers: { authorization: `Bearer ${cellToken}`, "x-openwork-chat-owner": owner, "content-type": "application/json",
        ...(member && { "x-openwork-chat-surface": "member" }) },
    })
    const raw = await response.text()
    assert.equal(response.status, expected, `${method} ${path}: ${raw}`)
    return raw ? JSON.parse(raw) : undefined
  }
  const channel = (op, body = {}, expected) => api("/internal/session-channels", { op, id, grant, ...body }, expected)
  const send = (sessionId, id, text) => api(`/api/session/${sessionId}/prompt`, { id, text })
  const runStatus = async (sessionId, messageId) =>
    (await api(`/runs/${sessionId}`)).runs.find(run => run.messageId === messageId)?.status
  async function until(label, read) {
    const deadline = Date.now() + 20_000
    do {
      const value = await read()
      assert.equal(modelFailure, undefined)
      if (value) return value
      await delay(75, undefined, { signal: t.signal })
    } while (Date.now() < deadline)
    assert.fail(label)
  }
  const completed = (sessionId, messageId) => until(`Run ${messageId} did not complete in ${sessionId}`, async () =>
    await runStatus(sessionId, messageId) === "completed")

  // Both sessions and their separate histories exist before the exchange is approved.
  for (const [sessionId, title, privateText] of [[sender, "Sender chat", senderPrivate], [receiver, "Receiver chat", receiverPrivate]]) {
    await api("/api/session", { id: sessionId, title })
    const privateId = `msg_private_${sessionId}`
    await send(sessionId, privateId, privateText)
    await completed(sessionId, privateId)
  }
  await channel("channelOpen", { participants, confirm: true }, 403)
  assert.ok(checks.includes(false), "The cell must ask Den before approving the channel")
  allowed = true
  await api("/internal/session-channels", { op: "channelOpen", id, grant, participants, confirm: true }, 404, "POST", true)
  const selections = await Promise.all([sender, receiver].map((sessionId, index) =>
    api(`/binding/${sessionId}`, { computerId: computers[index].id, revision: null, approval: index ? "ask" : "auto" }, 200, "PUT")))
  assert.deepEqual(selections.map(selection => selection.approval), ["auto", "ask"])
  assert.deepEqual(selections.map(selection => selection.computerId), computers.map(computer => computer.id))
  const preview = await channel("channelOpen", { participants })
  assert.equal(preview.approved, false, "An access check is not consent")
  const opened = await channel("channelOpen", { participants, confirm: true })
  assert.deepEqual(opened, { op: "channelOpen", id, stopped: false, approved: true, titles: [] })
  assert.deepEqual((await channel("channelRead")).messages, [])

  const started = await channel("send", { sessionId: sender, messageId: humanMessageId, text: ask })
  assert.equal(started.alreadyPresent, false)
  const exchange = await until("No explicit peer reply appeared in the channel", async () => {
    const read = await channel("channelRead")
    return read.messages.length >= 2 && read
  })
  assert.equal(await runStatus(sender, humanMessageId), "running", "The reply must be visible before the original turn finishes")
  const [request, response] = exchange.messages
  assert.deepEqual(exchange.messages.map(({ sequence, from, to, text, inReplyTo }) => ({ sequence, from, to, text, inReplyTo })), [
    { sequence: 1, from: "sender", to: "receiver", text: question, inReplyTo: undefined },
    { sequence: 2, from: "receiver", to: "sender", text: answer, inReplyTo: request.id },
  ])
  assert.match(request.id, /^msg_[a-f0-9]{32}$/)
  assert.match(response.id, /^msg_[a-f0-9]{32}$/)
  assert.notEqual(response.id, request.id)
  assert.equal(response.state, "queued")
  original.resolve()
  await completed(receiver, request.id)
  await completed(sender, humanMessageId)
  await completed(sender, response.id)
  for (const [index, sessionId] of [sender, receiver].entries()) {
    assert.deepEqual(await api(`/binding/${sessionId}`), selections[index])
    const { runs } = await api(`/runs/${sessionId}`)
    const received = runs.find(run => run.messageId === (index ? request.id : response.id))
    assert.equal(received.computerId, computers[index].id)
    assert.equal(received.bindingRevision, selections[index].revision)
  }

  for (const [sessionId, toolName] of [[sender, "message_peer"], [receiver, "reply_to_peer"]]) {
    const { data } = await api(`/api/session/${sessionId}/message?limit=100&order=asc`)
    const calls = data.flatMap(message => message.content ?? []).filter(part => part.type === "tool" &&
      ["message_peer", "reply_to_peer"].includes(part.name))
    assert.deepEqual(calls.map(call => [call.name, call.state.status]), [[toolName, "completed"]])
  }
  await send(sender, "msg_ordinary_after", after)
  await completed(sender, "msg_ordinary_after")

  const history = await channel("channelRead")
  assert.deepEqual(history.messages.map(message => message.id), [request.id, response.id], "Only explicit tool calls belong in channel history")
  for (const marker of [senderPrivate, receiverPrivate]) assert.ok(!JSON.stringify(history).includes(marker))
  for (const [stage, own, other] of [[ask, senderPrivate, receiverPrivate], [question, receiverPrivate, senderPrivate], [answer, senderPrivate, receiverPrivate]]) {
    const calls = observations.filter(item => item.stage === stage)
    assert.ok(calls.length, `No provider request for ${stage}`)
    for (const call of calls) {
      assert.ok(call.context.includes(own), `${stage} did not run in the existing chat`)
      assert.ok(!call.context.includes(other), `${stage} saw another chat's private history`)
    }
  }
  for (const stage of [senderPrivate, receiverPrivate, after]) {
    const ordinary = observations.filter(item => item.stage === stage)
    assert.ok(ordinary.length, "The ordinary turn must reach the model")
    assert.ok(ordinary.every(item => !item.send && !item.reply), "An ordinary turn got a peer tool")
  }

  await send(receiver, "msg_blocker", "slow 20: Keep this chat occupied")
  await until("Receiver never became busy", async () => await runStatus(receiver, "msg_blocker") === "running")
  const queued = []
  for (const digit of ["2", "3"]) {
    const otherId = digit.repeat(64)
    const messageId = `msg_${digit.repeat(32)}`
    await channel("channelOpen", { id: otherId, participants, confirm: true })
    await channel("send", { id: otherId, sessionId: sender, text: pending, messageId })
    await completed(sender, messageId)
    const activity = await channel("channelRead", { id: otherId })
    assert.deepEqual(activity.messages.map(item => [item.text, item.state]), [[withdrawn, "queued"]])
    queued.push(activity.messages[0].id)
  }
  assert.equal((await channel("channelRead")).messages.length, 2)
  await channel("channelStop", { id: "2".repeat(64) })
  await api(`/api/session/${receiver}/prompt`, { id: "msg_unrelated", text: after, delivery: "queue" }, 202)
  allowed = false
  const checksBeforeRestart = checks.length
  await host.restart()
  await completed(receiver, "msg_unrelated")
  assert.ok(checks.slice(checksBeforeRestart).includes(false), "Restart must recheck a live grant with Den")
  for (const messageId of queued) assert.equal(await runStatus(receiver, messageId), "cancelled")
  const transcript = (await api(`/api/session/${receiver}/message?limit=100&order=asc`)).data
  assert.ok(!JSON.stringify(transcript).includes(withdrawn))
  assert.ok(transcript.some(item => item.id === "msg_unrelated"))
  assert.ok(!JSON.stringify(transcript).includes("openworkSessionChannel"))
  allowed = true
  assert.equal((await channel("channelOpen", { id: "2".repeat(64), participants, confirm: true })).stopped, true)
  assert.equal((await channel("channelRead", { id: "2".repeat(64) })).messages[0].state, "stopped")
  assert.equal((await channel("channelRead", { id: "3".repeat(64) })).messages[0].state, "failed")
  assert.deepEqual((await channel("channelRead")).messages.map(item => item.id), [request.id, response.id])
})
