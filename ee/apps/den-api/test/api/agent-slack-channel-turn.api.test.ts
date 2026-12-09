import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import {
  PersonalAgentChatTurnTable as Turn,
  SlackAssistantEventTable as Event,
  SlackAssistantInstallationTable as Installation,
  SlackAssistantThreadTable as Thread,
} from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { mcpAccepted, startRunnerStandIn, type McpHandshake } from "../runner-stand-in.js"
import { fakeLive, fakeSlack } from "../slack-fakes.js"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"
import { bootDen, field, isRecord, summary, text } from "./harness.js"

const runnerToken = "fixture-runner-token-at-least-thirty-two-characters"
const answer = "The fixture forecast has been updated."
const failureLine = "This task couldn't finish. Try again, or ask in a different way."
let denOrigin = ""
const runner = await startRunnerStandIn({ runnerToken, answer, denOrigin: () => denOrigin })
const realFetch = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  assert.equal(url.hostname, "127.0.0.1", "unexpected network request in Slack channel fixture")
  return realFetch(input, init)
}
const restoreCatalog = stubPublicModelCatalog()
function restoreFetch() {
  restoreCatalog()
  globalThis.fetch = realFetch
}
const den = await bootDen({ http: true, env: {
  ...gatewayFixtureEnv,
  DEN_DEPLOYMENT: "cloud",
  DEN_HEADLESS_RUNNER_URL: runner.url,
  DEN_HEADLESS_RUNNER_TOKEN: runnerToken,
} }).catch(async (error: unknown) => {
  await runner.close()
  restoreFetch()
  throw error
})
after(async () => {
  try { await den.close() } finally {
    await runner.close()
    restoreFetch()
  }
})
// The harness keeps the listener's origin private; read it through its HTTP request path.
den.app.get("/__test/den-origin", (c) => c.json({ origin: new URL(c.req.url).origin }))
const origin = await den.request(null, "GET", "/__test/den-origin")
assert.equal(origin.status, 200, summary(origin))
denOrigin = text(field(origin.body, "origin"), "Den listener origin")
assert.match(denOrigin, /^http:\/\/127\.0\.0\.1:\d+$/)

const { db } = await import("../../src/db.js")
const { createExternalMcpConnection } = await import("../../src/capability-sources/external-mcp-connections.js")
const { upsertConnectedAccount } = await import("../../src/capability-sources/oauth-credentials.js")
const { slackRunnerForActor } = await import("../../src/slack-assistant/headless.js")
const { scopeKey } = await import("../../src/slack-assistant/protocol.js")
const { bindSlackOAuthMember, claimSlackEvent, saveSlackSession } = await import("../../src/slack-assistant/repository.js")
const { processSlackEvent } = await import("../../src/slack-assistant/worker.js")

const displayName = "Forecast desk"
const teamId = "TFIXTURE"
const channelId = "C0123ABCD"
const slackUserId = "UFIXTURE"
const botUserId = "UOPENWORK"
const appId = "AFIXTURE"
const signingSecret = "fixture-slack-signing-key"
const userToken = "fixture-slack-user-token"
const { orgId, owner } = await den.createOrg(await den.signUp("Fixture Owner"), "Channel turn fixture")
const organizationId = normalizeDenTypeId("organization", orgId)
const memberId = normalizeDenTypeId("member", owner.memberId)
const models = await grantGatewayModels(den, owner, orgId, [owner])
const model = text(models["gpt-6-luna"], "fixture model")
const slackConnection = await createExternalMcpConnection({
  organizationId, name: "Slack fixture", url: "https://mcp.slack.com/mcp", authType: "oauth", credentialMode: "per_member",
  createdByOrgMembershipId: memberId, access: { orgWide: true, memberIds: [], teamIds: [] },
})
await db.insert(Installation).values({
  connectionId: slackConnection.id, organizationId, enabled: true, signingSecret, teamId, appId,
  botToken: "fixture-slack-bot-token", botUserId,
})
await upsertConnectedAccount({ organizationId, orgMembershipId: memberId, providerId: slackConnection.id, accessToken: userToken })
const slackIdentity = { ok: true, user_id: slackUserId, team_id: teamId }
assert.equal(await bindSlackOAuthMember(slackConnection, memberId, () => async () => slackIdentity), true)
const enabled = await den.setFeature(orgId, "personalAgents", true)
assert.equal(enabled.status, 200, summary(enabled))
const asOwner = den.as(owner, orgId)
const created = await asOwner("POST", "/v1/personal-agents", { name: displayName, brief: "Answer questions about the fixture forecast." })
assert.equal(created.status, 201, summary(created))
const agentId = text(field(created.body, "agent", "id"), "agent id")
const bound = await asOwner("POST", `/v1/personal-agents/${agentId}/slack-channels`, { channelId })
assert.equal(bound.status, 200, summary(bound))

async function captureCompletions(eventKey: string, run: () => Promise<void>) {
  const chunks: string[] = []
  const write = process.stdout.write
  process.stdout.write = (chunk: string | Uint8Array): boolean => {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
    return true
  }
  try {
    await run()
  } finally {
    process.stdout.write = write
  }
  return chunks.join("").split("\n").flatMap((line) => {
    let entry: unknown
    try { entry = JSON.parse(line) } catch { return [] }
    return isRecord(entry) && entry.message === "slack_assistant_completed" && entry.event_id === eventKey ? [entry] : []
  })
}

let sequence = 0
async function mention(threadTs?: string) {
  const index = runner.observations.length
  const ts = `1900000000.${String(++sequence).padStart(6, "0")}`
  const eventId = `EvFixture${sequence}`
  const eventKey = scopeKey(slackConnection.id, eventId)
  const rawBody = JSON.stringify({
    type: "event_callback", team_id: teamId, api_app_id: appId, event_id: eventId,
    event: {
      type: "app_mention", user: slackUserId, channel: channelId, ts,
      ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
      text: `<@${botUserId}> What changed in the forecast?`,
    },
  })
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`
  const delivered = await den.request(null, "POST", `/v1/integrations/slack/${slackConnection.id}/events`, {
    rawBody, headers: { "content-type": "application/json", "x-slack-request-timestamp": timestamp, "x-slack-signature": signature },
  })
  assert.equal(delivered.status, 200, summary(delivered))
  const slack = fakeSlack()
  const deps: NonNullable<Parameters<typeof processSlackEvent>[1]> = {
    model: async () => model,
    runner: (actor) => slackRunnerForActor(actor),
    slack: (token) => async (method, body) => method === "auth.test" && token === userToken ? slackIdentity : slack.slack(method, body),
    live: fakeLive().source,
  }
  const completions = await captureCompletions(eventKey, async () => {
    for (let tick = 0; tick < 8; tick++) {
      const claimed = await claimSlackEvent()
      assert.ok(claimed, "the mention is queued for the Slack worker")
      assert.equal(claimed.id, eventKey)
      await processSlackEvent(claimed, deps)
      const [event] = await db.select({ status: Event.status }).from(Event).where(eq(Event.id, eventKey))
      if (event?.status === "done") break
      assert.equal(event?.status, "running", "a claimed channel mention must run or finish")
      await db.update(Event).set({ availableAt: new Date(Date.now() - 60_000) }).where(eq(Event.id, eventKey))
    }
  })
  const [event] = await db.select({ status: Event.status }).from(Event).where(eq(Event.id, eventKey))
  assert.equal(event?.status, "done", "the Slack worker finished processing the mention")
  const [turn] = await db.select({ status: Turn.status, error: Turn.error, reply: Turn.reply }).from(Turn)
    .where(eq(Turn.client_message_id, `slack_${eventKey}`))
  const observation = runner.observations[index]
  assert.ok(observation, "the real Slack runner client submitted a turn to the HTTP stand-in")
  assert.equal(runner.observations.length, index + 1, "one runner turn per Slack mention")
  return { slack, observation, turn, ts, completions }
}

function describe([init, list]: McpHandshake): string {
  const result = (call: McpHandshake[number]) => `${call.status}${call.error === null ? "" : ` ${call.error}`}`
  return `${init.endpoint}: initialize ${result(init)}, tools/list ${result(list)} (${list.tools.length} tools)`
}

function assertDenied(calls: McpHandshake, error: string) {
  assert.deepEqual(calls.map((call) => [call.status, call.error]), [[403, error], [403, error]], describe(calls))
}

function receivedFailure(slack: ReturnType<typeof fakeSlack>): boolean {
  return slack.text().includes(failureLine) || slack.calls.some((call) => call.method === "chat.postMessage" && String(call.body.text).includes(failureLine))
}

test("a mention in an agent's Slack channel runs a turn whose tool connection den-api accepts", async (t) => {
  const { slack, observation, turn, ts, completions } = await mention()
  const { credentialField, mcpTokenPresent, session, connection } = observation
  const expectedOwner = `agent-slack:${organizationId}:${agentId}:${memberId}`
  const [completion] = completions
  const loggedError = completion ? Object.hasOwn(completion, "runner_error") : undefined
  t.diagnostic(`${credentialField}; ${describe(connection)}; profile=${session.profile}; owner matches=${session.owner === expectedOwner}; mcpToken present=${mcpTokenPresent}; completion has runner_error=${loggedError}`)
  assert.ok(mcpAccepted(connection), `runner MCP connection must succeed: ${describe(connection)}`)
  assert.equal(credentialField, "agentChatToken")
  assert.equal(mcpTokenPresent, false)
  assert.deepEqual(connection.map((call) => call.endpoint), ["/mcp/agent-chat", "/mcp/agent-chat"])
  assert.equal(session.profile, "agent_chat")
  assert.equal(session.owner, expectedOwner)
  assert.equal(Boolean(session.reactions), false)
  assert.equal(Boolean(session.tasks), false)
  assert.ok(slack.calls.some((call) => call.method === "chat.postMessage" && call.body.channel === channelId &&
    call.body.thread_ts === ts && call.body.username === displayName && String(call.body.text).includes(answer)),
  "Slack should receive the answer under the agent's display name in the mention thread")
  assert.equal(receivedFailure(slack), false)
  assert.deepEqual(turn, { status: "succeeded", reply: answer, error: null })
  assert.equal(completions.length, 1, "the worker logged completion for this event")
  assert.equal(loggedError, false, "a successful completion has no runner_error field")
})

test("the channel turn credential is refused on /mcp/agent and accepted on /mcp/agent-chat while the turn runs", async (t) => {
  const { observation, turn } = await mention()
  const agent = observation.probes["/mcp/agent"]
  const chat = observation.probes["/mcp/agent-chat"]
  t.diagnostic(`while running (${observation.credentialField}): ${describe(agent)}; ${describe(chat)}`)
  assert.ok(turn && turn.status !== "running", "the worker settled the channel turn before the final probe")
  const settled = await observation.reprobeChat()
  t.diagnostic(`after settlement (${observation.credentialField}): ${describe(settled)}`)
  assertDenied(agent, "wrong_mcp_resource")
  assert.ok(mcpAccepted(chat), describe(chat))
  assertDenied(settled, "personal_agent_chat_inactive")
})

test("a channel turn the runner reports as failed is stored as failed with the runner's error code", async (t) => {
  const error = "fixture_runner_failure"
  runner.failNext(error)
  const { slack, observation, turn, completions } = await mention()
  const postedFailure = receivedFailure(slack)
  const loggedError = field(completions[0], "runner_error")
  t.diagnostic(`${observation.credentialField}; runner ${observation.outcome.status}/${observation.outcome.error}; stored ${JSON.stringify(turn)}; Slack failure line=${postedFailure}; runner_error=${loggedError}`)
  assert.deepEqual(observation.outcome, { status: "failed", error })
  assert.equal(postedFailure, true, "Slack should receive the failure line")
  assert.deepEqual(turn, { status: "failed", error, reply: null }, "the chat turn must store the runner's terminal failure")
  assert.equal(completions.length, 1, "the worker logged completion for this event")
  assert.equal(loggedError, error)
})

test("a runner that refuses the resume grant still gets the turn without it", async (t) => {
  const start = runner.turnRequests.length
  runner.refuseAgentChatResumeGrants(true)
  try {
    const { observation, turn } = await mention()
    const requests = runner.turnRequests.slice(start)
    const [first, retry] = requests
    assert.ok(first, "the runner received the turn request")
    const attempts = requests.map(({ resumeGrantPresent, status, error }) => [resumeGrantPresent, status, error])
    t.diagnostic(`${observation.credentialField}; attempts [has grant, status, error]=${JSON.stringify(attempts)}; ${describe(observation.connection)}; stored ${turn?.status}`)
    if (first.resumeGrantPresent) {
      assert.deepEqual(attempts, [[true, 400, "invalid_agent_chat_turn"], [false, 202, null]])
      assert.equal(retry?.messageId, first.messageId)
      assert.equal(retry?.sessionId, first.sessionId)
    } else {
      t.diagnostic("Den minted no resume grant in this fixture; no fallback retry was needed")
      assert.deepEqual(attempts, [[false, 202, null]])
    }
    assert.ok(mcpAccepted(observation.connection), describe(observation.connection))
    assert.deepEqual(turn, { status: "succeeded", reply: answer, error: null })
  } finally {
    runner.refuseAgentChatResumeGrants(false)
  }
})

test("a thread whose saved session is an ordinary one gets a fresh agent session", async (t) => {
  const root = await mention()
  const threadId = scopeKey(slackConnection.id, teamId, channelId, root.ts, memberId)
  const savedSession = async () => {
    const [thread] = await db.select({ sessionId: Thread.sessionId }).from(Thread).where(eq(Thread.id, threadId))
    return thread?.sessionId
  }
  assert.equal(await savedSession(), root.observation.session.id, "the worker created and saved the root thread")
  const old = await slackRunnerForActor({ organizationId, userId: owner.userId }).create({ title: "Pre-upgrade session" })
  assert.ok(old.ok, "the real runner client created an ordinary session")
  assert.deepEqual(runner.sessionWrites.at(-1), { method: "POST", sessionId: old.sessionId, profile: undefined, status: 201, error: null })
  await saveSlackSession(threadId, old.sessionId)
  assert.equal(await savedSession(), old.sessionId)

  const start = runner.sessionWrites.length
  const { observation, turn } = await mention(root.ts)
  const [refused, replacement] = runner.sessionWrites.slice(start)
  t.diagnostic(`saved-session PUT ${refused?.status} ${refused?.error}; replacement PUT ${replacement?.status}, hs_slack_agent_ prefix=${replacement?.sessionId.startsWith("hs_slack_agent_")}; ${observation.credentialField}; ${describe(observation.connection)}; stored ${turn?.status}`)
  assert.deepEqual(refused, { method: "PUT", sessionId: old.sessionId, profile: "agent_chat", status: 409, error: "session_profile_mismatch" })
  assert.ok(replacement, "the worker created a new session after the refusal")
  assert.match(replacement.sessionId, /^hs_slack_agent_[a-f0-9]{32}$/)
  assert.deepEqual(replacement, { method: "PUT", sessionId: observation.session.id, profile: "agent_chat", status: 201, error: null })
  assert.equal(observation.credentialField, "agentChatToken")
  assert.ok(mcpAccepted(observation.connection), describe(observation.connection))
  assert.equal(await savedSession(), observation.session.id, "the original thread now points to the replacement")
  assert.deepEqual(turn, { status: "succeeded", reply: answer, error: null })
})
