import { expect, test } from "bun:test"

import { parseRemoteRead } from "../src/lib/remote-session-thread"
import { remoteTranscriptToUIMessages } from "../src/lib/remote-transcript-messages"

const cloudSessionId = "ses_0123456789abcdef0123456789abcdef"
const file = { name: "notes.txt", mime: "text/plain" }

function transcript(...messages: unknown[]) {
  const outcome = parseRemoteRead({ messages })
  if (outcome.kind !== "page") throw new Error(`expected a page, got ${outcome.kind}`)
  return outcome.page.messages
}

test("an attachment-only Cloud message keeps safe metadata and uses native file parts", () => {
  const messages = transcript({
    id: "msg_user", role: "user", text: "", createdAt: 1_000,
    files: [
      { ...file, mime: "Text/Plain", data: "Ynl0ZXM=", uri: "data:text/plain;base64,Ynl0ZXM=" },
      { ...file, url: "https://example.test/file", path: "/private/notes.txt" },
    ],
  })
  expect(messages).toHaveLength(1)
  expect(messages[0]?.files).toEqual([file, file])
  expect(remoteTranscriptToUIMessages(messages, { running: false, cloudSessionId })).toEqual([{
    id: "msg_user", role: "user", metadata: { opencode: { created: 1_000 } },
    parts: [0, 1].map((index) => ({
      type: "file", filename: "notes.txt", mediaType: "text/plain",
      url: `openwork-cloud-file:${cloudSessionId}/msg_user/${index}`,
    })),
  }])
})

test("unsafe metadata is ignored without changing the remaining file's download index", () => {
  const messages = transcript({
    id: "msg_user", role: "user", text: "Read this", files: [
      { name: "../notes.txt", mime: "text/plain" },
      { name: "image.png", mime: "https://example.test/image.png" },
      file,
    ],
  })
  expect(remoteTranscriptToUIMessages(messages, { running: false, cloudSessionId })[0]?.parts).toEqual([
    { type: "text", text: "Read this" },
    { type: "file", filename: "notes.txt", mediaType: "text/plain", url: `openwork-cloud-file:${cloudSessionId}/msg_user/2` },
  ])
})

test("legacy, assistant, and invalid download identifiers do not emit file parts", () => {
  const [user, assistant, invalid] = transcript(
    { id: "msg_user", role: "user", text: "Read this", files: [file] },
    { id: "msg_assistant", role: "assistant", text: "Done", files: [file] },
    { id: "msg_user/1", role: "user", text: "Read this", files: [file] },
  )
  expect(assistant?.files).toBeUndefined()
  const messages = [user, assistant, invalid].filter((message) => message !== undefined)
  const countFiles = (options: Parameters<typeof remoteTranscriptToUIMessages>[1]) => (
    remoteTranscriptToUIMessages(messages, options).flatMap(({ parts }) => parts.filter((part) => part.type === "file")).length
  )
  expect(countFiles({ running: false, cloudSessionId })).toBe(1)
  expect(countFiles({ running: false })).toBe(0)
  expect(countFiles({ running: false, cloudSessionId: `${cloudSessionId}/1` })).toBe(0)
})
