import assert from "node:assert/strict"
import { test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/slack_rich_surfaces_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-slack-rich-surfaces-unit-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-slack-rich-surfaces-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"

const { checkSlackPostingTarget, canTestSlackPost } = await import("../src/personal-agents/slack-posting-target.js")
const member = { ok: true as const, connectionId: createDenTypeId("externalMcpConnection"), teamId: "T00000001", slackUserId: "U00000001" }
const target = { teamId: member.teamId, channelId: "C00000001" }
const channel = { id: target.channelId, name: "announcements", is_member: true }
const deps = {
  botToken: async () => "test",
  slack: () => async () => ({ channel }),
  memberCanReadChannel: async () => true,
}

test("channel checks require the same linked workspace and both the member and the bot", async () => {
  assert.equal(await checkSlackPostingTarget(member, target, deps), "announcements")
  assert.equal(await checkSlackPostingTarget(member, { ...target, teamId: "T00000002" }, deps), null)
  assert.equal(await checkSlackPostingTarget(member, { ...target, channelId: "C00000002" }, deps), null)
  assert.equal(await checkSlackPostingTarget(member, target, { ...deps, memberCanReadChannel: async () => false }), null)
  for (const change of [{ is_member: false }, { is_archived: true }, { is_mpim: true }, { is_im: true }]) {
    assert.equal(await checkSlackPostingTarget(member, target, { ...deps, slack: () => async () => ({ channel: { ...channel, ...change } }) }), null)
  }
})

test("a test message needs a saved grant and effective access to both tools", () => {
  const send = { name: "slack_send_as_bot", access: "allow" as const, chosen: null }
  const grant = { name: "slack_post:agent:T00000001:C00000001", access: "allow" as const, chosen: "allow" as const }
  assert.equal(canTestSlackPost("agent", target, [send, grant]), true)
  assert.equal(canTestSlackPost("other", target, [send, grant]), false)
  assert.equal(canTestSlackPost("agent", target, [send, { ...grant, chosen: "block" }]), false)
  assert.equal(canTestSlackPost("agent", target, [send, { ...grant, access: "block" }]), false)
  assert.equal(canTestSlackPost("agent", target, [{ ...send, access: "block" }, grant]), false)
})
