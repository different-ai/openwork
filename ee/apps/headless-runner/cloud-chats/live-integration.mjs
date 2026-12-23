import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { startLocalCloud } from "./local.mjs"

const chats = "/v1/cloud/chats"
const remote = "/v1/remote-sessions"
const prompt = "Stream the parity sample"
const expectedReply = "First sample arrives before the final sample."
const newId = prefix => `${prefix}_${randomUUID().replaceAll("-", "")}`

function requireStatus(result, status, operation) {
  assert.equal(result.status, status, operation)
  return result.body
}

function livePath(sessionId, cursor) {
  return `${chats}/${sessionId}/live?${new URLSearchParams({ cursor: String(cursor) })}`
}

test("private Cloud chat viewers share a live reply that becomes one durable message", { timeout: 120_000 }, async t => {
  assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL?.trim() && !process.env.OPENWORK_CHAT_MODEL_ID?.trim(),
    "Unset model overrides to use the deterministic loopback model")
  const cloud = await startLocalCloud({ web: false })
  t.after(() => cloud.close())
  const { den, orgId, owner } = cloud
  const sender = den.as(owner, orgId)
  const { createGatewayApp } = await import("../../den-gateway/src/app.ts")
  const gateway = createGatewayApp({ denApiBase: cloud.denUrl, logRequests: false })
  const peer = async (method, path, body) => {
    const response = await gateway.request(`/api/den${path}`, {
      method, redirect: "error", signal: t.signal,
      headers: { authorization: `Bearer ${owner.token}`, "x-openwork-org-id": orgId, "content-type": "application/json", origin: "http://localhost:3005" },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (path.includes("/live?")) assert.equal(response.headers.get("cache-control"), "no-store")
    return { status: response.status, body: await response.json() }
  }
  const sessionId = newId("ses")
  const secondChat = newId("ses")
  const messageId = newId("msg")
  const reference = { cloudChat: true, sessionId }

  requireStatus(await sender("POST", chats, { sessionId, title: "Live reply parity" }), 200, "create streaming chat")
  requireStatus(await sender("POST", chats, { sessionId: secondChat, title: "Unrelated chat" }), 200, "create another chat for the same owner")
  const otherOwner = await den.newMember(owner, orgId, "Other Cloud Chat Owner")
  requireStatus(await sender("POST", `/v1/members/${otherOwner.memberId}/openwork-web`, { enabled: true }), 200, "entitle another member")
  const outsider = den.as(otherOwner, orgId)
  requireStatus(await outsider("GET", `${chats}/composer`), 200, "verify the other owner can use Cloud chats")

  async function live(viewer, chat, cursor) {
    const body = requireStatus(await viewer("GET", livePath(chat, cursor)), 200, "read live chat reply")
    assert.notEqual(body.cursor, undefined, "a live response must return its next cursor")
    assert.notEqual(body.reply, undefined, "a live response must return a reply or explicit null")
    return body
  }

  async function watchPartial(viewer, label, previous) {
    let cursor = previous?.cursor ?? 0
    for (let attempt = 0; attempt < 6; attempt++) {
      const update = await live(viewer, sessionId, cursor)
      if (update.reply && update.reply.text.length > (previous?.reply.text.length ?? 0)) {
        const { messageId: replyId, text } = update.reply
        assert.ok(typeof replyId === "string" && replyId.length > 0, `${label} must receive an assistant message ID`)
        assert.notEqual(replyId, messageId, "the assistant must not reuse the user message ID")
        assert.notEqual(update.cursor, cursor, `${label} must receive a new cursor for new text`)
        assert.ok(expectedReply.startsWith(text) && text !== expectedReply, `${label} must see partial text before the full reply`)
        if (previous) {
          assert.equal(replyId, previous.reply.messageId, `${label} must keep the same ID as text grows`)
          assert.ok(text.startsWith(previous.reply.text), `${label} must keep the earlier text`)
        }
        return update
      }
      cursor = update.cursor
    }
    assert.fail(`${label} did not receive ${previous ? "a growing" : "a partial"} live reply`)
  }

  // Both viewers subscribe independently before the sender submits the turn.
  const [first, second, receipt] = await Promise.all([
    watchPartial(sender, "sender"),
    watchPartial(peer, "second viewer"),
    sender("POST", `${remote}/send`, { ...reference, messageId, prompt, expectedBindingRevision: null })
      .then(result => requireStatus(result, 200, "send one streaming turn")),
  ])
  assert.equal(receipt.messageId, messageId)
  assert.equal(receipt.alreadyPresent, false)
  assert.equal(first.reply.messageId, second.reply.messageId, "both viewers must see the same live assistant message")

  const [, , unrelated, denied] = await Promise.all([
    watchPartial(sender, "sender", first),
    watchPartial(peer, "second viewer", second),
    live(sender, secondChat, 0),
    outsider("GET", livePath(sessionId, first.cursor)),
  ])
  assert.equal(unrelated.reply, null, "an unrelated chat must not show the live reply")
  requireStatus(denied, 404, "another entitled member cannot subscribe to the owner's live reply")
  assert.ok(!denied.text.includes(first.reply.messageId) && !denied.text.includes(first.reply.text), "a denied response must not leak live content")

  async function waitForCompletion() {
    for (let attempt = 0; attempt < 100; attempt++) {
      const { runs } = requireStatus(await sender("GET", `${chats}/${sessionId}/runs`), 200, "read durable run state")
      const status = runs.find(run => run.messageId === messageId)?.status
      if (status === "completed") return
      assert.ok(!["failed", "cancelled", "unknown"].includes(status), `the streaming turn ended with ${status}`)
      await delay(150, undefined, { signal: t.signal })
    }
    assert.fail("the streaming turn did not complete")
  }

  await waitForCompletion()
  async function read(viewer, chat = sessionId) {
    return requireStatus(await viewer("POST", `${remote}/read`, { ...reference, sessionId: chat, limit: 30 }), 200, "read durable chat transcript").messages
  }
  const [senderMessages, peerMessages, unrelatedMessages, fresh, resumed] = await Promise.all([
    read(sender), read(peer), read(sender, secondChat),
    live(sender, sessionId, 0), live(peer, sessionId, second.cursor),
  ])
  for (const messages of [senderMessages, peerMessages]) {
    const assistants = messages.filter(message => message.role === "assistant")
    assert.deepEqual(assistants.map(({ id, text }) => ({ id, text })), [{ id: first.reply.messageId, text: expectedReply }],
      "each durable transcript must contain one full reply with the live message ID")
  }
  assert.deepEqual(unrelatedMessages, [], "the other chat must not receive any durable messages from the turn")
  assert.equal(fresh.reply, null, "a fresh viewer must not receive completed text from the live endpoint")
  assert.equal(resumed.reply, null, "a returning viewer must not receive stale partial text after completion")
})
