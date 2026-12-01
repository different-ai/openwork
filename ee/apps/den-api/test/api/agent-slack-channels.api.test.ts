import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { after, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import {
  AuthSessionTable,
  PersonalAgentEventTable as AgentEvent,
  PersonalAgentSlackChannelTable as Binding,
  SlackAssistantEventTable as Event,
  SlackAssistantIdentityTable as Identity,
  SlackAssistantInstallationTable as Installation,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { fakeLive, fakeRunner, fakeSlack } from "../slack-fakes.js"
import { bootDen, field, list, summary, text, type Member } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_HEADLESS_RUNNER_URL: "http://127.0.0.1:9", DEN_HEADLESS_RUNNER_TOKEN: "acme-runner-fixture-token-for-tests" } })
after(async () => { await den.close() })
const { db } = await import("../../src/db.js")
const { createExternalMcpConnection } = await import("../../src/capability-sources/external-mcp-connections.js")
const { upsertConnectedAccount } = await import("../../src/capability-sources/oauth-credentials.js")
const { bindSlackOAuthMember, claimSlackEvent, revokeSlackInstallation } = await import("../../src/slack-assistant/repository.js")
const { scopeKey, SlackApiError } = await import("../../src/slack-assistant/protocol.js")
const { processSlackEvent } = await import("../../src/slack-assistant/worker.js")
const { AGENT_SLACK_NO_ACCESS, AGENT_SLACK_NOT_ANSWERING, AGENT_SLACK_NOT_BUILT, setSlackChannelLookupClientForTests } = await import("../../src/personal-agents/slack-channels.js")

const acme = await den.createOrg(await den.signUp("Dana Reyes", "dana.reyes@acme.test"), "Acme Corp")
const dana = acme.owner
const sam = await den.newMember(dana, acme.orgId, "Sam Okafor")
const priya = await den.newMember(dana, acme.orgId, "Priya Nair")
const kim = await den.newMember(dana, acme.orgId, "Kim Park")
const lee = await den.newMember(dana, acme.orgId, "Lee Chen", "admin")
const northstar = await den.createOrg(await den.signUp("Noor Haddad", "noor.haddad@northstar.test"), "Northstar")
const noor = northstar.owner
const asDana = den.as(dana, acme.orgId)
const asSam = den.as(sam, acme.orgId)
const asLee = den.as(lee, acme.orgId)
const asNoor = den.as(noor, northstar.orgId)
const agents = "/v1/personal-agents"
const signingSecret = "acme-slack-signing-fixture"
const appId = "AACME"
const botUser = "UOPENWORK"
const general = "C0123ABCD"
const finance = "C0456EFGH"
const lobby = "C0789JKLM"
const question = "what changed in the Northstar forecast this week?"
const slackIds = new Map([[dana.memberId, "UDANA"], [sam.memberId, "USAM"], [priya.memberId, "UPRIYA"], [kim.memberId, "UKIM"], [lee.memberId, "ULEE"]])

async function install(org: { orgId: string; owner: Member }, team: string) {
  const organizationId = normalizeDenTypeId("organization", org.orgId)
  const connection = await createExternalMcpConnection({ organizationId, name: `Slack ${team}`, url: "https://mcp.slack.com/mcp", authType: "oauth", credentialMode: "per_member", createdByOrgMembershipId: normalizeDenTypeId("member", org.owner.memberId), access: { orgWide: true, memberIds: [], teamIds: [] } })
  await db.insert(Installation).values({ connectionId: connection.id, organizationId, enabled: true, signingSecret, teamId: team, appId, botToken: "acme-slack-bot-fixture", botUserId: botUser })
  return connection
}

const acmeSlack = await install(acme, "TACME")
for (const [memberId, slackUserId] of slackIds) {
  const id = normalizeDenTypeId("member", memberId)
  await upsertConnectedAccount({ organizationId: normalizeDenTypeId("organization", acme.orgId), orgMembershipId: id, providerId: acmeSlack.id, accessToken: `token-${slackUserId}` })
  await bindSlackOAuthMember(acmeSlack, id, () => async () => ({ ok: true, user_id: slackUserId, team_id: "TACME" }))
}

for (const org of [acme, northstar]) assert.equal((await den.setFeature(org.orgId, "personalAgents", true)).status, 200)
const made = await asDana("POST", agents, { name: "Forecast desk", brief: "Answer questions about the weekly forecast." })
assert.equal(made.status, 201, summary(made))
const agentId = text(field(made.body, "agent", "id"), "agent id")
const agent = `${agents}/${agentId}`
const channels = `${agent}/slack-channels`

let sequence = 0
async function deliver(input: { user: string; channel: string; eventId?: string; event?: Record<string, unknown>; connectionId?: string; team?: string }) {
  const ts = `1900000000.${String(++sequence).padStart(6, "0")}`
  const rawBody = JSON.stringify({
    type: "event_callback",
    team_id: input.team ?? "TACME",
    api_app_id: appId,
    event_id: input.eventId ?? `Ev${sequence}`,
    event: { type: "app_mention", user: input.user, channel: input.channel, ts, text: `<@${botUser}> ${question}`, ...input.event },
  })
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`
  const accepted = await den.request(null, "POST", `/v1/integrations/slack/${input.connectionId ?? acmeSlack.id}/events`, { rawBody, headers: { "content-type": "application/json", "x-slack-request-timestamp": timestamp, "x-slack-signature": signature } })
  assert.equal(accepted.status, 200, summary(accepted))
  return ts
}

async function work(options: { rejectUsernameScope?: boolean; reply?: string } = {}) {
  const first = await claimSlackEvent()
  if (!first) return null
  const slack = fakeSlack()
  const replyText = options.reply ?? "Forecast updated for Northstar."
  const runner = fakeRunner([{ status: "idle", finalAssistantText: replyText, lastAssistantText: replyText, steps: [], assistantTexts: [replyText], assistantWorked: [false], tasks: [] }])
  const assistantFor: string[] = []
  let modelCalls = 0
  const calls: Array<{ method: string; body: Record<string, unknown> }> = []
  const runSlack = (token: string) => async (method: string, body: Record<string, unknown>) => {
    if (method === "auth.test" && token.startsWith("token-")) return { ok: true, user_id: token.slice(6), team_id: "TACME" }
    if (method === "chat.postMessage" && options.rejectUsernameScope && typeof body.username === "string") {
      calls.push({ method, body })
      throw new SlackApiError("missing_scope")
    }
    calls.push({ method, body })
    return slack.slack(method, body)
  }
  const deps = {
    model: async () => { modelCalls += 1; return "test-model" },
    slack: runSlack,
    runner: (actor: { memberId: string }) => { if (!assistantFor.includes(actor.memberId)) assistantFor.push(actor.memberId); return runner.runner },
    live: fakeLive().source,
  }
  let current = first
  for (let tick = 0; tick < 8; tick++) {
    await processSlackEvent(current, deps)
    const [row] = await db.select().from(Event).where(eq(Event.id, first.id))
    if (!row || row.status === "done") {
      return {
        status: row?.status,
        calls,
        assistantFor,
        createdSettings: runner.created.map((entry) => entry.settings),
        sent: runner.sent,
        spend: { model: modelCalls, sessions: runner.created.length, prompts: runner.sent.length, reads: runner.readCount() },
      }
    }
    if (row.status === "running") {
      await db.update(Event).set({ availableAt: new Date(0) }).where(eq(Event.id, first.id))
      const reclaimed = await claimSlackEvent()
      if (reclaimed && reclaimed.id === first.id) {
        current = reclaimed
        continue
      }
    }
    await db.update(Event).set({ status: "done" }).where(eq(Event.id, first.id))
    return {
      status: row.status,
      calls,
      assistantFor,
      createdSettings: runner.created.map((entry) => entry.settings),
      sent: runner.sent,
      spend: { model: modelCalls, sessions: runner.created.length, prompts: runner.sent.length, reads: runner.readCount() },
    }
  }
  await db.update(Event).set({ status: "done" }).where(eq(Event.id, first.id))
  return {
    status: "running",
    calls,
    assistantFor,
    createdSettings: runner.created.map((entry) => entry.settings),
    sent: runner.sent,
    spend: { model: modelCalls, sessions: runner.created.length, prompts: runner.sent.length, reads: runner.readCount() },
  }
}

async function mention(user: string, channel = general, options: { rejectUsernameScope?: boolean; reply?: string } = {}) {
  const ts = await deliver({ user, channel })
  const worked = await work(options)
  assert.ok(worked, "the mention was queued")
  return { ...worked, ts }
}

const nothingRan = { model: 0, sessions: 0, prompts: 0, reads: 0 }
function toldPrivately(seen: Awaited<ReturnType<typeof mention>>, user: string, line: string, channel = general) {
  assert.deepEqual(seen.calls, [{ method: "chat.postEphemeral", body: { channel, user, thread_ts: seen.ts, text: line } }])
  assert.deepEqual(seen.spend, nothingRan)
  assert.deepEqual(seen.assistantFor, [], "the speaker's own assistant never runs for an agent's channel")
  assert.equal(seen.status, "done")
}

const mentionsLogged = () => db.select().from(AgentEvent).where(and(eq(AgentEvent.agent_id, normalizeDenTypeId("personalAgent", agentId)), eq(AgentEvent.action, "slack_channel.mention")))
const logged = (action: string) => db.select().from(AgentEvent).where(and(eq(AgentEvent.agent_id, normalizeDenTypeId("personalAgent", agentId)), eq(AgentEvent.action, action)))
async function allowed(member: Member, channel = general, expectedDisplayName = "Forecast desk") {
  const before = new Set((await mentionsLogged()).map((row) => row.id))
  const slackUserId = slackIds.get(member.memberId) ?? ""
  const seen = await mention(slackUserId, channel)
  assert.equal(seen.status, "done")
  assert.equal(seen.spend.sessions >= 1, true, "the agent turn ran")
  const settings = seen.createdSettings[0]
  assert.ok(settings && settings.instructions.includes("Answer questions about the weekly forecast."))
  assert.ok(settings.mcpScopes?.some((scope) => scope.startsWith("openwork:personal-agent-chat-turn:")))
  const posted = seen.calls.filter((call) => call.method === "chat.postMessage")
  assert.ok(posted.some((call) => call.body.channel === channel && call.body.username === expectedDisplayName && String(call.body.text).includes("Forecast updated for Northstar.")))
  const added = (await mentionsLogged()).filter((row) => !before.has(row.id))
  assert.deepEqual(added.map((row) => [row.actor_member_id, row.detail]), [[member.memberId, { channel, answered: true }]], "the mention is logged under the speaker, without the message")
}
async function refused(slackUserId: string, channel = general) {
  const before = (await mentionsLogged()).length
  toldPrivately(await mention(slackUserId, channel), slackUserId, AGENT_SLACK_NO_ACCESS, channel)
  assert.equal((await mentionsLogged()).length, before)
}
const share = (member: Member, role: "manager" | "collaborator" | null) => role
  ? asDana("PUT", `${agent}/shares/${member.memberId}`, { role })
  : asDana("DELETE", `${agent}/shares/${member.memberId}`)
const audience = (body: { organization: boolean; teams: Array<{ teamId: string }> }) => asDana("PUT", `${agent}/audience`, body)

test("with the flag off the routes are not found and a bound channel still belongs to the speaker's own assistant", async () => {
  const off = { error: "feature_disabled", feature: "agentSlackChannels", message: "Agents in Slack channels are not turned on for this organization." }
  for (const refusedCall of [await asDana("GET", channels), await asDana("POST", channels, { channelId: general }), await asDana("DELETE", `${channels}/${general}`)]) {
    assert.equal(refusedCall.status, 404, summary(refusedCall))
    assert.deepEqual(refusedCall.body, off)
  }
  const id = createDenTypeId("personalAgentSlackChannel")
  await db.insert(Binding).values({ id, organization_id: normalizeDenTypeId("organization", acme.orgId), agent_id: normalizeDenTypeId("personalAgent", agentId), slack_team_id: "TACME", slack_channel_id: general, created_by_member_id: normalizeDenTypeId("member", dana.memberId) })
  const seen = await mention("USAM")
  assert.deepEqual(seen.assistantFor, [sam.memberId])
  assert.equal(seen.calls.some((call) => [AGENT_SLACK_NO_ACCESS, AGENT_SLACK_NOT_ANSWERING, AGENT_SLACK_NOT_BUILT].includes(String(call.body.text))), false)
  assert.equal((await mentionsLogged()).length, 0)
  await db.delete(Binding).where(eq(Binding.id, id))
  for (const org of [acme, northstar]) assert.equal((await den.setFeature(org.orgId, "agentSlackChannels", true)).status, 200)
})

test("only someone who manages the agent, holds Manage connections and signed in recently can put it in a channel", async () => {
  const stranger = await asSam("GET", channels)
  assert.equal(stranger.status, 404, summary(stranger))
  assert.equal((await share(sam, "manager")).status, 200)
  assert.deepEqual((await asSam("GET", channels)).body, { channels: [] })
  for (const call of [await asSam("POST", channels, { channelId: general }), await asSam("DELETE", `${channels}/${general}`)]) {
    assert.deepEqual([call.status, field(call.body, "error"), field(call.body, "requiredPermission")], [403, "forbidden", "connections.manage"], summary(call))
  }
  const adminWithoutTheAgent = await asLee("POST", channels, { channelId: general })
  assert.equal(adminWithoutTheAgent.status, 404, summary(adminWithoutTheAgent))
  assert.equal((await share(lee, "collaborator")).status, 200)
  const adminWhoOnlyUsesIt = await asLee("POST", channels, { channelId: general })
  assert.deepEqual([adminWhoOnlyUsesIt.status, field(adminWhoOnlyUsesIt.body, "error")], [403, "personal_agent_forbidden"], summary(adminWhoOnlyUsesIt))
  assert.equal((await share(lee, null)).status, 200)
  assert.equal((await share(sam, null)).status, 200)

  const danaUser = normalizeDenTypeId("user", dana.userId)
  await db.update(AuthSessionTable).set({ createdAt: new Date(Date.now() - 3 * 60 * 60_000) }).where(eq(AuthSessionTable.userId, danaUser))
  for (const stale of [await asDana("POST", channels, { channelId: general }), await asDana("DELETE", `${channels}/${general}`)]) {
    assert.deepEqual([stale.status, field(stale.body, "error")], [403, "reauth"], summary(stale))
  }
  await db.update(AuthSessionTable).set({ createdAt: new Date() }).where(eq(AuthSessionTable.userId, danaUser))

  for (const channelId of ["#general", "general", "c0123abcd", "D0123ABCD", "U0123ABCD", ""]) {
    const invalid = await asDana("POST", channels, { channelId })
    assert.equal(invalid.status, 400, summary(invalid))
  }
  assert.equal((await db.select().from(Binding)).length, 0)

  const added = await asDana("POST", channels, { channelId: general })
  assert.equal(added.status, 200, summary(added))
  assert.deepEqual([field(added.body, "channelId"), field(added.body, "addedByMemberId")], [general, dana.memberId])
  const again = await asDana("POST", channels, { channelId: general })
  assert.deepEqual(again.body, added.body)
  assert.equal((await logged("slack_channel.added")).length, 1)
  assert.equal((await asDana("POST", channels, { channelId: finance })).status, 200)
  assert.deepEqual(list(field((await asDana("GET", channels)).body, "channels")).map((channel) => channel.channelId), [general, finance])

  const second = await asDana("POST", agents, { name: "Travel desk", brief: "Answer questions about travel bookings." })
  assert.equal(second.status, 201, summary(second))
  const taken = await asDana("POST", `${agents}/${text(field(second.body, "agent", "id"), "agent id")}/slack-channels`, { channelId: general })
  assert.deepEqual([taken.status, field(taken.body, "error")], [409, "slack_channel_taken"], summary(taken))
})

test("an agent of another organization cannot be put in a channel, and each organization binds in its own Slack workspace", async () => {
  for (const call of [await asNoor("GET", channels), await asNoor("POST", channels, { channelId: lobby }), await asNoor("DELETE", `${channels}/${general}`)]) assert.equal(call.status, 404, summary(call))
  const theirs = await asNoor("POST", agents, { name: "Northstar desk", brief: "Answer questions about Northstar." })
  assert.equal(theirs.status, 201, summary(theirs))
  const theirChannels = `${agents}/${text(field(theirs.body, "agent", "id"), "agent id")}/slack-channels`
  const notInstalled = await asNoor("POST", theirChannels, { channelId: general })
  assert.deepEqual([notInstalled.status, field(notInstalled.body, "error")], [409, "slack_not_installed"], summary(notInstalled))
  await install(northstar, "TNORTH")
  const extra = await install(northstar, "TNORTHEAST")
  const ambiguous = await asNoor("POST", theirChannels, { channelId: general })
  assert.deepEqual([ambiguous.status, field(ambiguous.body, "error")], [409, "slack_workspace_ambiguous"], summary(ambiguous))
  await db.delete(Installation).where(eq(Installation.connectionId, extra.id))
  assert.equal((await asNoor("POST", theirChannels, { channelId: general })).status, 200)
  const rows = await db.select({ team: Binding.slack_team_id, organization: Binding.organization_id }).from(Binding).where(eq(Binding.slack_channel_id, general))
  assert.deepEqual(rows.map((row) => [row.team, row.organization]).sort(), [["TACME", acme.orgId], ["TNORTH", northstar.orgId]])
})

test("the agent's owner is let through", async () => {
  await allowed(dana)
})

test("a person the agent is shared with is let through", async () => {
  await refused("USAM")
  assert.equal((await share(sam, "collaborator")).status, 200)
  await allowed(sam)
  assert.equal((await share(sam, null)).status, 200)
})

test("a member of a team the agent is shared with is let through, and a member outside that team is not", async () => {
  const teamId = await den.createTeam(dana, acme.orgId, "Finance", [priya.memberId])
  await refused("UPRIYA")
  const set = await audience({ organization: false, teams: [{ teamId }] })
  assert.equal(set.status, 200, summary(set))
  await allowed(priya)
  await refused("UKIM")
  assert.equal((await audience({ organization: false, teams: [] })).status, 200)
  await refused("UPRIYA")
})

test("every member is let through when the agent is shared with the organization", async () => {
  assert.equal((await audience({ organization: true, teams: [] })).status, 200)
  await allowed(kim)
  await allowed(lee, finance)
  assert.equal((await audience({ organization: false, teams: [] })).status, 200)
})

test("a member with no access is refused, and no model or tool runs", async () => {
  await refused("UKIM")
  await refused("ULEE")
})

test("a Slack user who is not linked to a member is refused", async () => {
  await refused("UGHOST")
})

test("a member of another organization is refused, even when their Slack user is linked on this workspace", async () => {
  await refused("UNOOR")
  await db.insert(Identity).values({ id: scopeKey(acmeSlack.id, "TACME", "UNOOR"), connectionId: acmeSlack.id, memberId: normalizeDenTypeId("member", noor.memberId), teamId: "TACME", slackUserId: "UNOOR" })
  await refused("UNOOR")
  assert.equal((await asDana("PUT", `${agent}/audience`, { organization: true, teams: [] })).status, 200)
  await refused("UNOOR")
  assert.equal((await audience({ organization: false, teams: [] })).status, 200)
})

test("access taken away between two messages refuses the second one", async () => {
  assert.equal((await share(sam, "collaborator")).status, 200)
  await allowed(sam)
  assert.equal((await share(sam, null)).status, 200)
  await refused("USAM")
})

test("a paused agent says it is not answering to people who can use it, and nothing more to anyone else", async () => {
  const paused = await asLee("POST", `/v1/org/personal-agents/${agentId}/pause`)
  assert.equal(paused.status, 200, summary(paused))
  const before = (await mentionsLogged()).length
  toldPrivately(await mention("UDANA"), "UDANA", AGENT_SLACK_NOT_ANSWERING)
  toldPrivately(await mention("UKIM"), "UKIM", AGENT_SLACK_NO_ACCESS)
  assert.equal((await mentionsLogged()).length, before)
  assert.equal((await asLee("POST", `/v1/org/personal-agents/${agentId}/resume`)).status, 200)
  await allowed(dana)
})

test("a retried Slack delivery is handled once, and the bot's own messages are ignored", async () => {
  const ts = await deliver({ user: "UDANA", channel: general, eventId: "EvRetried" })
  await deliver({ user: "UDANA", channel: general, eventId: "EvRetried" })
  const first = await work()
  assert.ok(first)
  assert.equal(first.status, "done")
  assert.ok(first.calls.some((call) => call.method === "chat.postMessage" && call.body.thread_ts === ts && call.body.username === "Forecast desk"))
  assert.equal(await work(), null)
  await deliver({ user: botUser, channel: general })
  await deliver({ user: "UDANA", channel: general, event: { bot_id: "BOPENWORK" } })
  await deliver({ user: "UDANA", channel: general, event: { app_id: appId } })
  assert.equal(await work(), null)
})

test("can bind by #channel-name with any custom display name, and falls back when chat:write.customize is missing", async () => {
  setSlackChannelLookupClientForTests(() => async (method) => {
    assert.equal(method, "conversations.list")
    return { ok: true, channels: [{ id: "C0999ACCT", name: "accounting-help" }] }
  })
  try {
    const added = await asDana("POST", channels, { channel: "#accounting-help", displayName: "Close Bot" })
    assert.equal(added.status, 200, summary(added))
    assert.deepEqual(
      [field(added.body, "channelId"), field(added.body, "channelName"), field(added.body, "displayName")],
      ["C0999ACCT", "accounting-help", "Close Bot"],
    )
    await allowed(dana, "C0999ACCT", "Close Bot")

    const fallback = await mention("UDANA", "C0999ACCT", { rejectUsernameScope: true, reply: "All entries reconciled." })
    assert.equal(fallback.status, "done")
    const posts = fallback.calls.filter((call) => call.method === "chat.postMessage")
    assert.ok(posts.some((call) => call.body.username === "Close Bot"))
    assert.ok(posts.some((call) => call.body.username === undefined && String(call.body.text).startsWith("*Close Bot*\n")))

    const removed = await asDana("DELETE", `${channels}/accounting-help`)
    assert.equal(removed.status, 200, summary(removed))
    assert.equal(list(field(removed.body, "channels")).some((entry) => entry.channelId === "C0999ACCT"), false)
  } finally {
    setSlackChannelLookupClientForTests(null)
  }
})

test("a channel with no agent still goes to the speaker's own assistant", async () => {
  const seen = await mention("UDANA", lobby)
  assert.deepEqual(seen.assistantFor, [dana.memberId])
  assert.equal(seen.calls.some((call) => [AGENT_SLACK_NO_ACCESS, AGENT_SLACK_NOT_ANSWERING, AGENT_SLACK_NOT_BUILT].includes(String(call.body.text))), false)
})

test("taking the agent out of a channel stops its mentions going to the agent", async () => {
  assert.equal((await share(sam, "manager")).status, 200)
  const notAllowed = await asSam("DELETE", `${channels}/${general}`)
  assert.equal(notAllowed.status, 403, summary(notAllowed))
  assert.equal((await share(sam, null)).status, 200)
  const beforeRemoved = (await logged("slack_channel.removed")).length
  const removed = await asDana("DELETE", `${channels}/${general}`)
  assert.equal(removed.status, 200, summary(removed))
  assert.deepEqual(list(field(removed.body, "channels")).map((channel) => channel.channelId), [finance])
  assert.equal((await logged("slack_channel.removed")).length, beforeRemoved + 1)
  const missing = await asDana("DELETE", `${channels}/${general}`)
  assert.deepEqual([missing.status, field(missing.body, "error")], [404, "slack_channel_not_found"], summary(missing))
  const before = (await mentionsLogged()).length
  const seen = await mention("UDANA")
  assert.deepEqual(seen.assistantFor, [dana.memberId], "another organization's binding of the same channel id does not claim it")
  assert.equal((await mentionsLogged()).length, before)
  await allowed(dana, finance)
})

test("archiving the agent or disconnecting Slack removes its channels", async () => {
  const inAcme = () => db.select({ channel: Binding.slack_channel_id }).from(Binding).where(eq(Binding.organization_id, normalizeDenTypeId("organization", acme.orgId)))
  const third = await asDana("POST", agents, { name: "Hiring desk", brief: "Answer questions about open roles." })
  assert.equal(third.status, 201, summary(third))
  const thirdAgent = `${agents}/${text(field(third.body, "agent", "id"), "agent id")}`
  assert.equal((await asDana("POST", `${thirdAgent}/slack-channels`, { channelId: lobby })).status, 200)
  assert.deepEqual((await inAcme()).map((row) => row.channel).sort(), [finance, lobby].sort())
  const archived = await asDana("DELETE", thirdAgent)
  assert.equal(archived.status, 200, summary(archived))
  assert.deepEqual((await inAcme()).map((row) => row.channel), [finance])
  assert.equal((await asDana("POST", `${thirdAgent}/slack-channels`, { channelId: lobby })).status, 404)
  await revokeSlackInstallation(acmeSlack.id)
  assert.deepEqual(await inAcme(), [])
  assert.equal((await db.select().from(Binding)).length, 1, "the other organization keeps its own channel")
})

test("deleting an organization removes its agents from their Slack channels", async () => {
  const before = await db.select({ organization: Binding.organization_id, channel: Binding.slack_channel_id }).from(Binding)
  assert.deepEqual(before, [{ organization: normalizeDenTypeId("organization", northstar.orgId), channel: general }])
  const deleted = await asNoor("DELETE", "/v1/org", { confirmation: "Northstar" })
  assert.ok(deleted.status < 300, summary(deleted))
  assert.deepEqual(await db.select().from(Binding), [])
})
