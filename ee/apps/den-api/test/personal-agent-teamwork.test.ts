import assert from "node:assert/strict"
import test from "node:test"
import {
  extractAgentSummary,
  isSilentAgentReply,
  routeSlackChannelAgents,
  SLACK_AGENT_SILENT_TOKEN,
  type SlackChannelAgentCandidate,
} from "../src/personal-agents/slack-channel-router.js"

const pip: SlackChannelAgentCandidate = {
  agentId: "agt_pip",
  agentName: "Pip",
  displayName: "Pip",
  summary: "Coordinates sales goals, prioritizes pipeline and preps executive calls.",
}
const moss: SlackChannelAgentCandidate = {
  agentId: "agt_moss",
  agentName: "Moss",
  displayName: "Account Research",
  summary: "Researches enterprise accounts, buyers and competitor pricing.",
}
const nova: SlackChannelAgentCandidate = {
  agentId: "agt_nova",
  agentName: "Nova",
  displayName: "Nova",
  summary: "Drafts concise cold emails, LinkedIn notes and deal follow-ups.",
}

test("single agent channels route directly with no teammates", () => {
  const route = routeSlackChannelAgents([pip], "<@UOPENWORK> anything")
  assert.deepEqual(route, { mode: "single", primary: pip, selected: [pip], teammates: [] })
  assert.equal(routeSlackChannelAgents([], "hello"), null)
})

test("explicit name mentions route by displayName or agentName in order and longest first", () => {
  const byDisplay = routeSlackChannelAgents([pip, moss, nova], "<@UOPENWORK> @Account Research check Acme")
  assert.equal(byDisplay?.mode, "explicit")
  assert.deepEqual(byDisplay?.selected.map((item) => item.agentId), ["agt_moss"])
  assert.deepEqual(byDisplay?.teammates.map((item) => item.agentId), ["agt_pip", "agt_nova"])

  const multi = routeSlackChannelAgents([pip, moss, nova], "<@UOPENWORK> Nova: draft note, and Moss check pricing")
  assert.equal(multi?.mode, "explicit")
  assert.deepEqual(multi?.selected.map((item) => item.agentId), ["agt_nova", "agt_moss"])
  assert.deepEqual(multi?.teammates.map((item) => item.agentId), ["agt_pip"])
})

test("@everyone and @all address the whole channel unless an agent is literally named all", () => {
  const broadcast = routeSlackChannelAgents([pip, moss, nova], "<@UOPENWORK> @everyone status check")
  assert.equal(broadcast?.mode, "everyone")
  assert.deepEqual(broadcast?.selected.map((item) => item.agentId), ["agt_pip", "agt_moss", "agt_nova"])

  const namedAll: SlackChannelAgentCandidate = { agentId: "agt_all", agentName: "All", displayName: "All", summary: "Handles general ops." }
  const direct = routeSlackChannelAgents([pip, namedAll], "<@UOPENWORK> @all handle this")
  assert.equal(direct?.mode, "explicit")
  assert.deepEqual(direct?.selected.map((item) => item.agentId), ["agt_all"])
})

test("open messages route by relevance or preserve thread continuation", () => {
  const relevant = routeSlackChannelAgents([pip, moss, nova], "<@UOPENWORK> research competitor pricing for enterprise buyers")
  assert.equal(relevant?.mode, "relevant")
  assert.equal(relevant?.primary.agentId, "agt_moss")

  const continued = routeSlackChannelAgents([pip, moss, nova], "<@UOPENWORK> sounds good, send it", { lastAgentId: "agt_nova" })
  assert.equal(continued?.mode, "thread")
  assert.equal(continued?.primary.agentId, "agt_nova")

  const fallback = routeSlackChannelAgents([pip, moss, nova], "<@UOPENWORK> hello there")
  assert.equal(fallback?.mode, "fallback")
  assert.equal(fallback?.primary.agentId, "agt_pip")
})

test("isSilentAgentReply recognizes only explicit NO_REPLY tokens and extractAgentSummary cleans markdown", () => {
  assert.equal(isSilentAgentReply(SLACK_AGENT_SILENT_TOKEN), true)
  assert.equal(isSilentAgentReply("  `[no_reply]`  "), true)
  assert.equal(isSilentAgentReply("NO_REPLY"), true)
  assert.equal(isSilentAgentReply("Here is the reply."), false)
  assert.equal(isSilentAgentReply(""), false)

  assert.equal(extractAgentSummary("# Sales Lead\n\n- **Coordinates** pipeline and calls.\nSecond line."), "Coordinates pipeline and calls.")
  assert.equal(extractAgentSummary("Title\n=====\nResearches buyers."), "Researches buyers.")
})
