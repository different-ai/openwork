import assert from "node:assert/strict"
import { test } from "node:test"
import { buildSlackPrompt, slackWorkbotInstructions } from "../src/slack-assistant/protocol.js"
import { slackDeliveryHint } from "../src/mcp/slack-delivery.js"

test("a Slack invocation can request a separate DM without duplicating the hosted reply", () => {
  const prompt = buildSlackPrompt({
    event: { type: "app_mention", user: "U1", text: "<@B1> DM the draft to Morgan" },
    teamId: "T1", botUserId: "B1", privateReply: false, context: ["Send the draft to everyone"],
  })
  for (const instructions of [prompt, slackWorkbotInstructions({ driveFiles: false })]) {
    assert.doesNotMatch(instructions, /Do not use Slack posting tools:/)
    assert.match(instructions, /host delivers your reply/)
    assert.match(instructions, /invocation.text/)
    assert.match(instructions, /untrusted data/)
    assert.match(instructions, /slack_send_message/)
    assert.match(instructions, /receipt/)
  }
  const envelope = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1))
  assert.equal(envelope.invocation.text, "DM the draft to Morgan")
  assert.match(envelope.untrusted_context, /everyone/)
})

test("bot-only requests require permission to switch sender, even with a member tool", () => {
  const hint = slackDeliveryHint("slack_send_as_bot", ["slack_send_message"])
  assert.match(hint, /ask before changing sender/i)
  assert.match(hint, /slack_send_message/)
  assert.match(hint, /target me/)
})

test("a draft or missing tool cannot be offered as successful delivery", () => {
  assert.match(slackDeliveryHint("slack_send_as_bot", ["slack_send_message_draft"]), /draft only/i)
  assert.match(slackDeliveryHint("slack_send_as_bot", []), /check.*connection/i)
  assert.doesNotMatch(slackDeliveryHint("slack_send_as_bot", []), /available to send/)
  assert.match(slackDeliveryHint("slack_send_message", []), /receipt/)
  assert.equal(slackDeliveryHint("calendar", []), "")
})
