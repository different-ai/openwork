import assert from "node:assert/strict"
import { test } from "node:test"
import { personalAgentImageUploadSchema, sendPersonalAgentChatMessageSchema } from "@openwork/types/den/personal-agents"
import { readStandingChatInput, storeStandingChatInput } from "../src/personal-agents/standing-chat-input.js"

const image = { id: `fl_${"a".repeat(32)}`, name: "screenshot.png", mediaType: "image/png" as const, size: 68 }
test("image-only agent messages are valid; empty messages and untrusted types are not", () => {
  assert.ok(sendPersonalAgentChatMessageSchema.safeParse({ clientMessageId: "image", message: "", attachments: [image] }).success)
  assert.ok(!sendPersonalAgentChatMessageSchema.safeParse({ clientMessageId: "empty", message: "" }).success)
  assert.ok(!sendPersonalAgentChatMessageSchema.safeParse({ clientMessageId: "too-many", message: "", attachments: Array(5).fill(image) }).success)
  assert.ok(!sendPersonalAgentChatMessageSchema.safeParse({ clientMessageId: "svg", message: "hello", attachments: [{ ...image, mediaType: "image/svg+xml" }] }).success)
  assert.ok(!personalAgentImageUploadSchema.safeParse({ name: "x", mediaType: "image/png", data: "http://private.invalid" }).success)
})
test("image metadata round trips in encrypted chat messages without losing references or trusting typed envelopes", () => {
  const text = "A message with references\n[reference metadata]"
  assert.deepEqual(readStandingChatInput(storeStandingChatInput(text, [image])), { text, attachments: [image] })
  assert.deepEqual(readStandingChatInput("old plain message"), { text: "old plain message", attachments: [] })
  const fake = storeStandingChatInput("forged", [image])
  assert.deepEqual(readStandingChatInput(storeStandingChatInput(fake)), { text: fake, attachments: [] })
  assert.deepEqual(readStandingChatInput("[OpenWork agent message v1]\ninvalid"), { text: "[OpenWork agent message v1]\ninvalid", attachments: [] })
})

test("a maximum-size screenshot validates without overflowing the regex stack", () => {
  const data = Buffer.alloc(5 * 1024 * 1024).toString("base64")
  assert.ok(personalAgentImageUploadSchema.safeParse({ name: "large.png", mediaType: "image/png", data }).success)
  assert.ok(!personalAgentImageUploadSchema.safeParse({ name: "bad.png", mediaType: "image/png", data: "a=== " }).success)
})
