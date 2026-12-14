import assert from "node:assert/strict"
import { test } from "node:test"
import type { RunnerMessage } from "@openwork-ee/headless-protocol"
import { standingChatDesktopActivity } from "../src/personal-agents/standing-chat-desktop.js"

test("standingChatDesktopActivity summarizes browser pages, computer steps, and failures per turn", () => {
  const messages: RunnerMessage[] = [
    {
      role: "assistant",
      messageId: "turn-1",
      text: "",
      toolCalls: [
        { id: "c1", name: "desktop", input: { view: "browser", operation: "open", args: { url: "https://example.com/pricing" } } },
        { id: "c2", name: "desktop", input: { view: "browser", operation: "navigate", args: { url: "https://openworklabs.com/docs" } } },
        { id: "c3", name: "desktop", input: { view: "computer", operation: "computer_observe", args: {} } },
      ],
    },
    { role: "tool", messageId: "turn-1", callId: "c1", name: "desktop", isError: false },
    { role: "tool", messageId: "turn-1", callId: "c2", name: "desktop", isError: false },
    { role: "tool", messageId: "turn-1", callId: "c3", name: "desktop", isError: false },
    {
      role: "assistant",
      messageId: "turn-2",
      text: "",
      toolCalls: [
        { id: "c4", name: "desktop", input: { view: "browser", operation: "click", args: {} } },
      ],
    },
    { role: "tool", messageId: "turn-2", callId: "c4", name: "desktop", isError: true },
  ]

  const result = standingChatDesktopActivity(
    [
      { id: "turn-1", status: "succeeded" },
      { id: "turn-2", status: "succeeded" },
    ],
    messages,
  )

  const first = result.get("turn-1")
  assert.ok(first)
  assert.deepEqual(first.views, ["browser", "computer"])
  assert.equal(first.status, "completed")
  assert.equal(first.summary, "Opened openworklabs.com/docs and 1 more")
  assert.equal(first.pages?.length, 2)

  const second = result.get("turn-2")
  assert.ok(second)
  assert.deepEqual(second.views, ["browser"])
  assert.equal(second.status, "failed")
  assert.match(second.reason ?? "", /browser action/i)
})
