import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { startLocalCloud } from "./local.mjs"

const chats = "/v1/cloud/chats"
const engine = `${chats}/engine/opencode2/api/session`
const id = prefix => `${prefix}_${randomUUID().replaceAll("-", "")}`

function expect(result, status) {
  assert.equal(result.status, status, JSON.stringify(result.body))
  return result.body
}

async function eventually(t, label, read) {
  const deadline = Date.now() + 25_000
  do {
    const value = await read()
    if (value) return value
    await delay(75, undefined, { signal: t.signal })
  } while (Date.now() < deadline)
  assert.fail(`Timed out waiting for ${label}`)
}

test("Cloud queue and steer retain identity, scope, Computer selection and order through a workerd restart", { timeout: 480_000 }, async t => {
  const root = await mkdtemp(join(process.env.OPENWORK_TEST_TMPDIR || tmpdir(), "ow-queue-integration-"))
  let close
  const stream = new AbortController()
  t.after(async () => {
    stream.abort()
    try { await close?.() } finally { await rm(root, { recursive: true, force: true }) }
  })
  const cloud = await startLocalCloud({ root, web: false, managedSandbox: true })
  const { den, denUrl, orgId, owner, host } = cloud
  close = cloud.close
  const outsider = await den.newMember(owner, orgId, "Queue proof member")
  const request = den.as(owner, orgId)
  const outsiderRequest = den.as(outsider, orgId)
  expect(await request("POST", `/v1/members/${outsider.memberId}/openwork-web`, { enabled: true }), 200)

  async function openChat() {
    const sessionId = id("ses")
    expect(await request("POST", chats, { sessionId, title: "Cloud queue proof" }), 200)
    const session = `${engine}/${sessionId}`
    const binding = `${chats}/${sessionId}/computer`
    const messages = async () => expect(await request("GET", `${session}/message?limit=100&order=asc`), 200).data
    const sent = async () => (await messages()).filter(item => item.type === "user").map(item => item.id)
    const inbox = async () => expect(await request("GET", `${session}/inbox`), 200).data
    const runs = async () => expect(await request("GET", `${chats}/${sessionId}/runs`), 200).runs
    const send = (messageId, prompt, delivery, extra) => request("POST", "/v1/remote-sessions/send", {
      cloudChat: true, sessionId, messageId, prompt, delivery, ...extra,
    })
    const settled = (messageId, status = "completed") => eventually(t, `${messageId} ${status}`, async () =>
      (await runs()).find(run => run.messageId === messageId && run.status === status))
    const active = messageId => eventually(t, `${messageId} running`, async () =>
      (await runs()).some(run => run.messageId === messageId && run.status === "running"))
    return { sessionId, session, binding, messages, sent, inbox, runs, send, settled, active }
  }

  const chat = await openChat()
  const events = []
  const response = await fetch(`${denUrl}${chats}/engine/opencode2/api/event`, { signal: stream.signal, headers: {
    authorization: `Bearer ${owner.token}`, "x-openwork-org-id": orgId, accept: "text/event-stream",
  } })
  assert.equal(response.status, 200)
  void (async () => {
    let buffer = ""
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk
      const frames = buffer.split("\n\n")
      buffer = frames.pop()
      for (const frame of frames) {
        const line = frame.split("\n").find(line => line.startsWith("data: "))
        if (line) events.push(JSON.parse(line.slice(6)))
      }
    }
  })().catch(() => {})

  const first = id("msg")
  expect(await chat.send(first, "slow 10: First turn"), 200)
  await chat.active(first)
  const queued = [id("msg"), id("msg"), id("msg")]
  const dropped = id("msg")
  const pending = [...queued, dropped]
  const file = { name: "notes.txt", mime: "text/plain", data: "cXVldWVkIGF0dGFjaG1lbnQ=" }
  for (const [index, messageId] of pending.entries()) {
    const extra = index === 0 ? { files: [file], promptContext: "PRIVATE_QUEUE_CONTEXT" } : undefined
    const receipt = { queued: true, messageId, position: index + 1 }
    assert.deepEqual(expect(await chat.send(messageId, `Queue ${index}`, "queue", extra), 202), receipt)
    if (index === 0) assert.deepEqual(expect(await chat.send(messageId, "Queue 0", "queue", extra), 202), receipt)
  }
  const legacy = expect(await chat.send(id("msg"), "Legacy client"), 409)
  assert.equal(legacy.error, "cloud_run_busy")
  const inbox = await chat.inbox()
  assert.deepEqual(inbox.map(item => item.id), pending)
  assert.equal(inbox[0].payload.text, "Queue 0")
  assert.equal(inbox[0].payload.files[0].name, file.name)
  assert.doesNotMatch(JSON.stringify(inbox), /PRIVATE_QUEUE_CONTEXT/)
  await eventually(t, "public enqueue event", () => events.find(event => event.type === "session.inbox.enqueued" && event.data?.inboxID === queued[0]))
  expect(await outsiderRequest("GET", `${chat.session}/inbox`), 404)
  expect(await outsiderRequest("DELETE", `${chat.session}/inbox/${queued[0]}`), 404)
  expect(await request("DELETE", `${chat.session}/inbox/${dropped}`), 204)
  await eventually(t, "public cancel event", () => events.find(event => event.type === "session.inbox.cancelled" && event.data?.inboxID === dropped))
  assert.equal(expect(await request("PUT", chat.binding, { computerId: "laptop", revision: null }), 409).error, "computer_busy")
  expect(await request("POST", `${chat.session}/interrupt`), 200)
  await chat.settled(first, "cancelled")
  await chat.settled(queued.at(-1))
  assert.deepEqual(await chat.sent(), [first, ...queued])
  assert.deepEqual(await chat.inbox(), [])
  assert.deepEqual(expect(await chat.send(queued[0], "Queue 0", "queue", { files: [file], promptContext: "PRIVATE_QUEUE_CONTEXT" }), 202), {
    queued: true, messageId: queued[0], position: 1,
  })
  assert.equal(expect(await chat.send(queued[0], "Changed text", "queue"), 409).error, "cloud_run_message_conflict")
  expect(await chat.send(id("msg"), "Invalid delivery", "invalid"), 400)

  const steeringChat = await openChat()
  const steeredRoot = id("msg")
  const steering = id("msg")
  expect(await steeringChat.send(steeredRoot, "Queue proof tool boundary"), 200)
  await steeringChat.active(steeredRoot)
  const held = id("msg")
  expect(await steeringChat.send(held, "Queued without a computer", "queue"), 202)
  assert.deepEqual(expect(await steeringChat.send(steering, "steer marker: Corrected instruction", "steer"), 202), {
    steered: true, messageId: steering,
  })
  await steeringChat.settled(steering)
  await eventually(t, "the model saw steer input", async () => (await steeringChat.messages()).some(item =>
    item.content?.some(part => part.type === "text" && part.text?.includes("Saw steer: Corrected instruction"))))
  await steeringChat.settled(held)
  const starts = () => events.filter(event => event.type === "session.execution.started" && event.data?.sessionID === steeringChat.sessionId)
  await eventually(t, "both the original and queued executions started", () => starts().length >= 2)
  assert.equal(starts().length, 2, "Steering joins the first execution; the queued message starts its own")
  assert.equal(expect(await request("GET", steeringChat.binding), 200).computerId, null)
  assert.deepEqual(await steeringChat.inbox(), [])

  const recovering = await openChat()
  const interrupted = id("msg")
  expect(await recovering.send(interrupted, "slow 20: Do not replay"), 200)
  await recovering.active(interrupted)
  const afterRestart = [id("msg"), id("msg")]
  for (const messageId of afterRestart) expect(await recovering.send(messageId, "Restart queue item", "queue"), 202)
  assert.deepEqual((await recovering.inbox()).map(item => item.id), afterRestart)
  await host.restart()
  await recovering.settled(interrupted, "cancelled")
  await recovering.settled(afterRestart.at(-1))
  assert.deepEqual(await recovering.sent(), [interrupted, ...afterRestart])
  assert.ok(!(await recovering.messages()).some(item => item.content?.some(part => part.text?.includes("Do not replay — done."))))
  assert.deepEqual(await recovering.inbox(), [])

  const failed = id("msg")
  const afterFailure = id("msg")
  expect(await recovering.send(failed, "Queue proof failure"), 200)
  expect(await recovering.send(afterFailure, "After failed turn", "queue"), 202)
  await recovering.settled(failed, "failed")
  await recovering.settled(afterFailure)

  const atomic = await openChat()
  const running = id("msg")
  const withdrawn = id("msg")
  const remaining = id("msg")
  const absent = id("msg")
  expect(await atomic.send(running, "slow 20: Stop and withdraw"), 200)
  await atomic.active(running)
  expect(await atomic.send(withdrawn, "Never start this turn", "queue"), 202)
  expect(await atomic.send(remaining, "Leave this turn queued", "queue"), 202)
  expect(await request("POST", `${atomic.session}/interrupt`, { withdrawInboxIds: [withdrawn, withdrawn] }), 400)
  assert.deepEqual((await atomic.inbox()).map(item => item.id), [withdrawn, remaining])
  expect(await outsiderRequest("POST", `${atomic.session}/interrupt`, { withdrawInboxIds: [withdrawn] }), 404)
  assert.deepEqual(expect(await request("POST", `${atomic.session}/interrupt`, { withdrawInboxIds: [withdrawn, absent] }), 200), {
    interrupted: true, withdrawnInboxIds: [withdrawn],
  })
  await atomic.settled(running, "cancelled")
  await atomic.settled(withdrawn, "cancelled")
  await atomic.settled(remaining)
  assert.deepEqual(await atomic.sent(), [running, remaining])

})
