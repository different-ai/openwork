import assert from "node:assert/strict"
import { test } from "node:test"
import { answerActivity, approvalActivity, progressActivity } from "../src/teams-assistant/cards.js"

const turnId = "turn:opaque-123"

function card(activity: Record<string, unknown>) {
  assert.equal(activity.type, "message")
  assert.equal(activity.textFormat, "plain")
  const { attachments } = activity
  assert.ok(Array.isArray(attachments))
  assert.equal(attachments.length, 1)
  assert.equal(attachments[0].contentType, "application/vnd.microsoft.card.adaptive")
  const { content } = attachments[0]
  assert.equal(content.type, "AdaptiveCard")
  assert.deepEqual(content.body, [{ type: "TextBlock", text: activity.text, wrap: true }])
  return content
}

void test("Teams progress and approval cards submit only the action kind and exact turn ID", () => {
  const progress = progressActivity("Looking this up.", turnId)
  assert.equal(progress.text, "Looking this up.")
  assert.deepEqual(card(progress).actions, [
    { type: "Action.Submit", title: "Stop", data: { kind: "stop", turnId } },
  ])

  const approval = approvalActivity("Send the report?", turnId)
  assert.equal(approval.text, "Send the report?")
  assert.deepEqual(card(approval).actions, [
    { type: "Action.Submit", title: "Approve", data: { kind: "approve", turnId } },
    { type: "Action.Submit", title: "Deny", data: { kind: "deny", turnId } },
  ])
})

void test("Teams answers are plain messages with no card", () => {
  assert.deepEqual(answerActivity("All done.\nHere are the results."), {
    type: "message",
    text: "All done.\nHere are the results.",
    textFormat: "plain",
  })
})

void test("Teams activity text cannot create mentions", () => {
  const text = 'Hi <AT id="1">Ada</at> and @team.'
  for (const activity of [answerActivity(text), progressActivity(text, turnId), approvalActivity(text, turnId)]) {
    assert.equal(activity.text, 'Hi ‹AT id="1">Ada‹/at> and @team.')
    assert.ok(!("entities" in activity))
    if ("attachments" in activity) assert.ok(!("msteams" in card(activity)))
  }
})

void test("Teams activity text is bounded without splitting surrogate pairs", () => {
  const prefix = "a".repeat(1_998)
  const text = prefix + "🚀".repeat(4_000)
  for (const activity of [progressActivity(text, turnId), approvalActivity(text, turnId)]) {
    assert.equal(activity.text, prefix + "…")
    card(activity)
  }
  const answer = answerActivity(text)
  assert.equal(answer.text, prefix + "🚀".repeat(1_000) + "…")
})

void test("Teams activities use readable fallback text and omit actions for unusable IDs", () => {
  assert.equal(answerActivity(" \n").text, "No answer available.")
  assert.equal(progressActivity("", turnId).text, "Working on it…")
  assert.equal(approvalActivity("", turnId).text, "Approval required.")
  for (const activity of [progressActivity("Working", " "), approvalActivity("Review?", "x".repeat(257))]) {
    assert.ok(!("attachments" in activity))
    assert.equal(activity.type, "message")
    assert.ok(activity.text)
  }
})
