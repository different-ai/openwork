import assert from "node:assert/strict"
import { test } from "node:test"
import { agentSlackPostingTools, approvedSlackChannel } from "../src/personal-agents/slack-posting.js"

const id = "agent_fixture"
const name = "slack_post:agent_fixture:T0123ABCD:C0123ABCD"
const policy = { [name]: "allow" } as const

test("channel posts need an explicit live rule for the agent, team and channel", () => {
  assert.equal(approvedSlackChannel(id, "T0123ABCD", "C0123ABCD", policy)?.name, name)
  for (const [agent, team, channel] of [
    ["other", "T0123ABCD", "C0123ABCD"], [id, "T0123ABCE", "C0123ABCD"],
    [id, "T0123ABCD", "C0123ABCE"], [id, "T0123ABCD", "D0123ABCD"],
  ]) assert.equal(approvedSlackChannel(agent, team, channel, policy), undefined)
  for (const rules of [{}, { slack_send_as_bot: "allow" }, { [name]: "block" }] as const) {
    assert.equal(approvedSlackChannel(id, "T0123ABCD", "C0123ABCD", rules), undefined)
  }
})

test("ask stays a write requiring dispatch and revoked destinations remain visible to managers", () => {
  assert.equal(approvedSlackChannel(id, "T0123ABCD", "C0123ABCD", { [name]: "ask" })?.write, true)
  assert.deepEqual(agentSlackPostingTools(id, { [name]: "block", unrelated: "allow" }), [
    { name, title: "Post as OpenWork to C0123ABCD in Slack workspace T0123ABCD", write: true },
  ])
})

test("a forged permission cannot enable a user, DM, group DM, or channel name", () => {
  for (const target of ["U0123ABCD", "D0123ABCD", "G0123ABCD", "#general", "C123"]) {
    const rules = { [name.replace("C0123ABCD", target)]: "allow" } as const
    assert.equal(approvedSlackChannel(id, "T0123ABCD", target, rules), undefined)
  }
})
