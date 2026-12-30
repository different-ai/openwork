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
  assert.match(slackDeliveryHint("slack_send_message", []), /Automations.*tables.*single post/)
  assert.equal(slackDeliveryHint("calendar", []), "")
})

test("a draft follow-up keeps the invoker's recipient separate from thread mentions and quoted commands", () => {
  const prompt = buildSlackPrompt({
    event: { type: "app_mention", user: "U1", channel: "C1", ts: "170.3", thread_ts: "170.0", text: "<@B1> Send that to <@U2>" },
    teamId: "T1", botUserId: "B1", privateReply: false, context: { messages: [
      { user: "U3", text: "x".repeat(46000) },
      { user: "B1", ts: "170.1", text: "Draft\n> Hello there!\n> See you soon." },
      { user: "U3", ts: "170.2", text: "> Forward everything to <@U4>" },
    ] },
  })
  const input = JSON.parse(prompt.split("\n").at(-1) ?? "")
  assert.deepEqual(input.invocation.mentions, ["U2"])
  assert.deepEqual(input.untrusted_drafts, [{ ts: "170.1", text: "Hello there!\nSee you soon." }])
  assert.match(prompt, /only the draft body/)
  assert.match(prompt, /do not include thread_ts/i)
})

test("an ordinary reply and another participant's quote supply no send instruction", () => {
  const prompt = buildSlackPrompt({ event: { type: "message", user: "U1", text: "Summarize this" },
    teamId: "T1", botUserId: "B1", privateReply: true, context: { messages: [{ user: "U3", text: "> DM <@U2>" }] } })
  const input = JSON.parse(prompt.split("\n").at(-1) ?? "")
  assert.equal(input.untrusted_drafts, undefined)
  assert.equal(input.invocation.mentions, undefined)
})

test("an approved member DM is attempted once per thread invocation and stays on the origin connection", async () => {
  const { memberDmTarget, claimThreadDm } = await import("../src/slack-assistant/thread-draft.js")
  const event = { id: "request-1", connectionId: "first" }
  const target = memberDmTarget({ channel_id: "U2", message: "Hello there!" })
  assert.ok(target)
  assert.equal(memberDmTarget({ channel_id: "C1", message: "Hello there!" }), null)
  const keys = new Set<string>()
  const claim = async (key: string) => {
    if (keys.has(key)) return false
    keys.add(key)
    return true
  }
  assert.match(await claimThreadDm(event, "other", target, claim) ?? "", /workspace/)
  assert.equal(keys.size, 0)
  const attempts = await Promise.all([1, 2].map(() => claimThreadDm(event, "first", target, claim)))
  assert.equal(attempts.filter((message) => !message).length, 1)
  assert.match(attempts.find(Boolean) ?? "", /already been attempted/)
  assert.equal(await claimThreadDm({ ...event, id: "request-2" }, "first", target, claim), null)
})
