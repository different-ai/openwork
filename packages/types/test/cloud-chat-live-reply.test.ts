import assert from "node:assert/strict"
import test from "node:test"
import {
  cloudChatLiveCursorSchema,
  cloudChatLiveReplySchema,
  type CloudChatLiveReply,
} from "@openwork/types/den/remote-sessions"

const cursor = "Cursor_0-1"
const reply = { messageId: "msg_Reply-0_1", text: "Partial reply\n" }
const response: CloudChatLiveReply = { cursor, reply }

test("Cloud chat live cursors are bounded URL-safe strings", () => {
  for (const value of ["a", cursor, "A".repeat(80)]) {
    assert.equal(cloudChatLiveCursorSchema.parse(value), value)
  }
  for (const value of ["", "a".repeat(81), "a/b", "a.b", "a\n", " a", 42, null]) {
    assert.equal(cloudChatLiveCursorSchema.safeParse(value).success, false)
    assert.equal(cloudChatLiveReplySchema.safeParse({ cursor: value, reply: null }).success, false)
  }
})

test("Cloud chat live replies accept null or a bounded text snapshot", () => {
  assert.deepEqual(cloudChatLiveReplySchema.parse(response), response)
  assert.deepEqual(cloudChatLiveReplySchema.parse({ cursor, reply: null }), { cursor, reply: null })
  for (const text of ["", "a".repeat(32_768)]) {
    const value = { cursor, reply: { messageId: `msg_${"a".repeat(236)}`, text } }
    assert.deepEqual(cloudChatLiveReplySchema.parse(value), value)
  }

  for (const messageId of ["msg_", `msg_${"a".repeat(237)}`, "ses_test", "msg_a/b", "msg_a\n", 42]) {
    assert.equal(cloudChatLiveReplySchema.safeParse({ cursor, reply: { ...reply, messageId } }).success, false)
  }
  for (const text of ["a".repeat(32_769), 42, null]) {
    assert.equal(cloudChatLiveReplySchema.safeParse({ cursor, reply: { ...reply, text } }).success, false)
  }
  for (const value of [{ cursor }, { reply }, { cursor, reply: { messageId: reply.messageId } }, { cursor, reply: { text: reply.text } }]) {
    assert.equal(cloudChatLiveReplySchema.safeParse(value).success, false)
  }
})

test("Cloud chat live replies reject extra metadata at either level", () => {
  for (const metadata of [{ sessionId: "ses_test" }, { providerId: "provider_test" }, { parts: [] }, { reasoning: "hidden" }, { toolCalls: [] }]) {
    assert.equal(cloudChatLiveReplySchema.safeParse({ ...response, ...metadata }).success, false)
    assert.equal(cloudChatLiveReplySchema.safeParse({ cursor, reply: { ...reply, ...metadata } }).success, false)
  }
})
