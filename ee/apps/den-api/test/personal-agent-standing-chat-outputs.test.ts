import assert from "node:assert/strict"
import { test } from "node:test"
import type { RunnerMessage, RunnerSavedFile } from "@openwork-ee/headless-protocol"
import { STANDING_CHAT_APP_MEDIA_TYPE, standingChatOutputs } from "../src/personal-agents/standing-chat-outputs.js"

test("standingChatOutputs collects agent-created files and OpenWork Apps per turn", () => {
  const t1Start = Date.parse("2026-12-01T18:00:00.000Z")
  const t1End = Date.parse("2026-12-01T18:00:10.000Z")
  const t2Start = Date.parse("2026-12-01T18:01:00.000Z")
  const t2End = Date.parse("2026-12-01T18:01:10.000Z")

  const files: RunnerSavedFile[] = [
    { id: "fl_user", name: "brief.pdf", mediaType: "application/pdf", size: 100, source: "user", createdAt: t1Start + 100 },
    { id: "fl_old", name: "Recap.md", mediaType: "text/markdown", size: 20, source: "agent", createdAt: t1Start + 1_000 },
    { id: "fl_new", name: "Recap.md", mediaType: "text/markdown", size: 40, source: "agent", createdAt: t1Start + 2_000, updatedAt: t1Start + 3_000 },
    { id: "fl_second", name: "Pipeline.csv", mediaType: "text/csv", size: 80, source: "agent", createdAt: t2Start + 2_000 },
  ]
  const messages: RunnerMessage[] = [
    {
      role: "tool",
      messageId: "turn-1",
      callId: "c1",
      name: "create_app",
      isError: false,
      createdAt: t1Start + 4_000,
      app: { id: "cob_01m8fqg1weebrbv3qjxzrhvc0e", title: "Sales Board" },
    },
    {
      role: "tool",
      messageId: "turn-1",
      callId: "c2",
      name: "update_app",
      isError: false,
      createdAt: t1Start + 5_000,
      app: { id: "cob_01m8fqg1weebrbv3qjxzrhvc0e", title: "Sales Board v2" },
    },
    {
      role: "tool",
      messageId: "turn-2",
      callId: "c3",
      name: "create_app",
      isError: true,
      createdAt: t2Start + 3_000,
      app: { id: "cob_01m8fqg1weebrbv3qjxzrhvc0f", title: "Failed App" },
    },
  ]

  const result = standingChatOutputs(
    [
      { id: "turn-1", status: "succeeded", createdAt: new Date(t1Start), finishedAt: new Date(t1End) },
      { id: "turn-2", status: "succeeded", createdAt: new Date(t2Start), finishedAt: new Date(t2End) },
    ],
    messages,
    files,
  )

  assert.deepEqual(result.get("turn-1"), [
    { id: "fl_new", name: "Recap.md", mediaType: "text/markdown", size: 40, updatedAt: t1Start + 3_000 },
    { id: "app:cob_01m8fqg1weebrbv3qjxzrhvc0e", name: "Sales Board v2", mediaType: STANDING_CHAT_APP_MEDIA_TYPE, size: 0, updatedAt: t1Start + 5_000 },
  ])
  assert.deepEqual(result.get("turn-2"), [
    { id: "fl_second", name: "Pipeline.csv", mediaType: "text/csv", size: 80, updatedAt: t2Start + 2_000 },
  ])
})
