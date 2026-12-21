import { expect, test } from "bun:test"

import { parseRemoteRead } from "../src/lib/remote-session-thread"
import { remoteTranscriptToUIMessages } from "../src/lib/remote-transcript-messages"
import { mergeCloudLiveReply } from "../src/react-app/domains/session/remote-threads/cloud-live-reply"

const user = { id: "msg_user", role: "user", text: "Write a report" }
const assistant = { id: "msg_assistant", role: "assistant", text: "", createdAt: 1_000 }
const reply = (text: string) => ({ messageId: assistant.id, text })
const tool = { type: "tool", id: "prt_read", name: "read", status: "completed", output: "A report" }

function transcript(...messages: unknown[]) {
  const outcome = parseRemoteRead({ messages })
  if (outcome.kind !== "page") throw new Error("Expected a transcript page")
  return remoteTranscriptToUIMessages(outcome.page.messages, { running: true })
}

test("a live reply waits for a user message and keeps the native message and eventual part IDs", () => {
  const empty = transcript()
  const messages = transcript(user)
  const text = "  # Report\n\n- First item\n"
  expect(mergeCloudLiveReply(empty, reply(text))).toBe(empty)
  expect(mergeCloudLiveReply(messages, null)).toBe(messages)
  expect(mergeCloudLiveReply(messages, reply(" \n"))).toBe(messages)
  const merged = mergeCloudLiveReply(messages, reply(text))
  const final = transcript(user, { ...assistant, text, completedAt: 2_000 })
  expect(merged).toHaveLength(2)
  expect(merged[0]).toBe(messages[0])
  expect(merged[1]).toEqual({
    id: final[1]?.id,
    role: "assistant",
    parts: [{ ...final[1]?.parts[0], type: "text", text, state: "streaming" }],
  })
  expect(messages).toHaveLength(1)
})

test("only the missing suffix is applied, and ordered tool and reasoning parts keep their identities", () => {
  const messages = transcript(user, { ...assistant, parts: [
    { type: "text", text: "Checking.\n\n" },
    tool,
    { type: "reasoning", text: "Prepare the report", durationMs: 10 },
    { type: "text", text: "## Re" },
  ] })
  const text = "Checking.\n\n## Report\n\n  Body\n"
  const merged = mergeCloudLiveReply(messages, reply(text))
  expect(merged[1]?.metadata).toBe(messages[1]?.metadata)
  expect(merged[1]?.parts).toHaveLength(4)
  for (let index = 0; index < 3; index++) expect(merged[1]?.parts[index]).toBe(messages[1]?.parts[index])
  expect(merged[1]?.parts[3]).toEqual({ ...messages[1]?.parts[3], text: "## Report\n\n  Body\n", state: "streaming" })
  expect(messages[1]?.parts[3]).toMatchObject({ text: "## Re", state: "done" })
  expect(mergeCloudLiveReply(merged, reply(text))).toBe(merged)
})

test("new answer text follows tools when the previous text already made it into the transcript", () => {
  const messages = transcript(user, { ...assistant, parts: [{ type: "text", text: "Checking.\n\n" }, tool] })
  const merged = mergeCloudLiveReply(messages, reply("Checking.\n\n  Result"))
  expect(merged[1]?.parts).toEqual([
    ...messages[1]!.parts,
    { type: "text", text: "  Result", state: "streaming", providerMetadata: { opencode: { partId: "msg_assistant:2" } } },
  ])
  expect(merged[1]?.parts[1]).toBe(messages[1]?.parts[1])
})

test("lagging, duplicate and divergent snapshots leave persisted text alone", () => {
  const messages = transcript(user, { ...assistant, text: "## Report" })
  for (const text of ["## Re", "## Report", "## Corrected report"]) {
    expect(mergeCloudLiveReply(messages, reply(text))).toBe(messages)
  }
})

test("completed, failed, and older turns are never reopened by delayed live text", () => {
  const final = transcript(user, { ...assistant, text: "Done", completedAt: 2_000 })
  const failed = transcript(user, { ...assistant, error: { code: "model_error", message: "The model is unavailable" } })
  const following = transcript(user, assistant, { ...user, id: "msg_followup" })
  const newerAnswer = transcript(user, { ...assistant, id: "msg_new", text: "Done", completedAt: 2_000 })
  const followingFailure = [...failed, ...transcript({ ...user, id: "msg_followup" })]
  for (const messages of [final, failed, following, followingFailure, newerAnswer]) {
    expect(mergeCloudLiveReply(messages, reply("Done. Late text"))).toBe(messages)
  }
})
