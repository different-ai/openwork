import assert from "node:assert/strict"
import { test } from "node:test"
import { parseTeamsActivity, teamsThreadKey } from "../src/teams-assistant/protocol.js"

const config = { appId: "app-1", tenantId: "tenant-1" }
const botId = `28:${config.appId}`
const botMention = { type: "mention", mentioned: { id: botId, name: "OpenWork" }, text: "<at>OpenWork</at>" }
const otherMention = { type: "mention", mentioned: { id: "29:another-user" }, text: "<at>Teammate</at>" }
const personalActivity = {
  type: "message",
  channelId: "msteams",
  id: "message-1",
  from: { id: "29:user-1", aadObjectId: "aad-user-1" },
  recipient: { id: botId },
  conversation: { id: "conversation-1", conversationType: "personal", tenantId: config.tenantId },
  channelData: { tenant: { id: config.tenantId } },
  serviceUrl: "https://smba.example.test/teams/",
  text: "  Summarize this.  ",
}
const channelActivity = {
  ...personalActivity,
  conversation: { ...personalActivity.conversation, conversationType: "channel" },
  text: `${botMention.text} Summarize this for ${otherMention.text}.`,
  entities: [otherMention, botMention],
}

test("Teams parses personal messages with no mention and a stable personal root", () => {
  assert.deepEqual(parseTeamsActivity({ ...personalActivity, replyToId: "previous-message" }, config), {
    id: personalActivity.id,
    tenantId: config.tenantId,
    aadId: personalActivity.from.aadObjectId,
    conversationId: personalActivity.conversation.id,
    serviceUrl: personalActivity.serviceUrl,
    rootId: "personal",
    text: "Summarize this.",
    personal: true,
  })
})

test("Teams requires an explicit mention of this bot in channel and group chat messages", () => {
  for (const conversationType of ["channel", "groupChat"]) {
    const activity = { ...channelActivity, conversation: { ...channelActivity.conversation, conversationType } }
    const turn = parseTeamsActivity(activity, config)
    assert.ok(turn, conversationType)
    assert.equal(turn.personal, false)
    assert.equal(turn.text, `Summarize this for ${otherMention.text}.`)
    assert.equal(turn.rootId, activity.id)
    assert.equal(parseTeamsActivity({ ...activity, replyToId: "thread-root" }, config)?.rootId, "thread-root")

    for (const entities of [
      [],
      [{ ...botMention, mentioned: { id: "28:another-app", name: "OpenWork" } }],
      [{ ...botMention, type: "not-a-mention" }],
    ]) {
      assert.equal(parseTeamsActivity({ ...activity, entities }, config), null, conversationType)
    }
  }
  assert.equal(parseTeamsActivity({ ...channelActivity, text: botMention.text }, config), null)
})

test("Teams rejects the wrong recipient or tenant, conflicting tenants, and bot echoes", () => {
  const { channelData, conversation, from } = personalActivity
  for (const [label, overrides] of [
    ["wrong recipient", { recipient: { id: "28:another-app" } }],
    ["wrong tenant", {
      channelData: { tenant: { id: "other-tenant" } },
      conversation: { ...conversation, tenantId: "other-tenant" },
    }],
    ["conflicting tenant sources", { conversation: { ...conversation, tenantId: "other-tenant" } }],
    ["missing tenant", { channelData: {}, conversation: { id: conversation.id, conversationType: "personal" } }],
    ["bot sender ID", { from: { ...from, id: botId } }],
    ["bot sender role", { from: { ...from, role: "bot" } }],
    ["missing actor identity", { from: { id: from.id } }],
  ] as const) {
    assert.equal(parseTeamsActivity({ ...personalActivity, ...overrides }, config), null, label)
  }

  assert.equal(parseTeamsActivity({ ...personalActivity, channelData: undefined }, config)?.tenantId, config.tenantId)
  assert.equal(parseTeamsActivity({ ...personalActivity, conversation: {
    id: conversation.id, conversationType: conversation.conversationType,
  }, channelData }, config)?.tenantId, config.tenantId)
})

test("Teams parses Action.Submit values without requiring typed text or a mention", () => {
  const activity = { ...channelActivity, text: undefined, entities: [], replyToId: "thread-root" }
  for (const kind of ["stop", "approve", "deny"] as const) {
    const action = { kind, turnId: "in-flight-turn" }
    const turn = parseTeamsActivity({ ...activity, value: action }, config)
    assert.ok(turn, kind)
    assert.deepEqual(turn.action, action)
    assert.equal(turn.text, "")
    assert.equal(turn.rootId, activity.replyToId)
  }
  for (const value of [{ kind: "other", turnId: "turn" }, { kind: "approve" }, { kind: "deny", turnId: "  " }]) {
    assert.equal(parseTeamsActivity({ ...activity, value }, config), null)
  }
})

test("Teams ignores malformed and unsupported activities", () => {
  for (const activity of [
    null,
    [],
    "message",
    {},
    { ...personalActivity, type: "conversationUpdate" },
    { ...personalActivity, channelId: "other-channel" },
    { ...personalActivity, id: "" },
    { ...personalActivity, conversation: { ...personalActivity.conversation, id: "" } },
    { ...personalActivity, serviceUrl: undefined },
  ]) {
    assert.equal(parseTeamsActivity(activity, config), null)
  }
})

test("Teams thread keys group replies for the same actor but isolate tenant, actor, conversation, and root", () => {
  const root = parseTeamsActivity(channelActivity, config)
  const reply = parseTeamsActivity({
    ...channelActivity,
    id: "message-2",
    replyToId: channelActivity.id,
    text: `${botMention.text} Follow-up question.`,
  }, config)
  assert.ok(root)
  assert.ok(reply)
  const key = teamsThreadKey(root)
  assert.equal(teamsThreadKey(reply), key)
  for (const overrides of [
    { aadId: "aad-user-2" },
    { tenantId: "tenant-2" },
    { conversationId: "conversation-2" },
    { rootId: "other-thread" },
  ]) {
    assert.notEqual(teamsThreadKey({ ...root, ...overrides }), key)
  }
})
