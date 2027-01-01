import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { after, test, type TestContext } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import {
  AuthSessionTable,
  PersonalAgentChatTurnTable as Turn,
  PersonalAgentConversationTable as Conversation,
  PersonalAgentEventTable as AgentEvent,
  PersonalAgentSlackChannelTable as Binding,
  SlackAssistantEventTable as Event,
  SlackAssistantIdentityTable as Identity,
  SlackAssistantInstallationTable as Installation,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { fakeLive, fakeRunner, fakeSlack, idle } from "../slack-fakes.js"
import { bootDen, field, list, summary, text, type Member } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_HEADLESS_RUNNER_URL: "http://127.0.0.1:9", DEN_HEADLESS_RUNNER_TOKEN: "acme-runner-fixture-token-for-tests" } })
after(async () => { await den.close() })
const { db } = await import("../../src/db.js")
const { createExternalMcpConnection } = await import("../../src/capability-sources/external-mcp-connections.js")
const { upsertConnectedAccount } = await import("../../src/capability-sources/oauth-credentials.js")
const { bindSlackOAuthMember, claimSlackEvent, revokeSlackInstallation } = await import("../../src/slack-assistant/repository.js")
const { scopeKey, SlackApiError } = await import("../../src/slack-assistant/protocol.js")
const { checkpointSchema } = await import("../../src/slack-assistant/run.js")
const { handleSlackEventFailure, processSlackEvent } = await import("../../src/slack-assistant/worker.js")
const { AGENT_SLACK_NO_ACCESS, AGENT_SLACK_NOT_ANSWERING, setSlackChannelLookupClientForTests } = await import("../../src/personal-agents/slack-channels.js")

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
  const eventId = input.eventId ?? `Ev${sequence}`
  const connectionId = input.connectionId ?? acmeSlack.id
  const rawBody = JSON.stringify({
    type: "event_callback",
    team_id: input.team ?? "TACME",
    api_app_id: appId,
    event_id: eventId,
    event: { type: "app_mention", user: input.user, channel: input.channel, ts, text: `<@${botUser}> ${question}`, ...input.event },
  })
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`
  const accepted = await den.request(null, "POST", `/v1/integrations/slack/${connectionId}/events`, { rawBody, headers: { "content-type": "application/json", "x-slack-request-timestamp": timestamp, "x-slack-signature": signature } })
  assert.equal(accepted.status, 200, summary(accepted))
  return { ts, eventId: scopeKey(connectionId, eventId) }
}

const fixtureAnswer = "Forecast updated for Northstar."
type WorkOptions = { rejectUsernameScope?: boolean; reply?: string; terminalError?: { code: string }; speaker?: Member }

function fakeWorker(options: WorkOptions = {}, slackFailures?: Record<string, string>) {
  const slack = fakeSlack(slackFailures)
  const runner = fakeRunner([options.terminalError
    ? idle("", { terminalError: options.terminalError })
    : idle(options.reply ?? fixtureAnswer, { assistantWorked: [false] })])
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
  const recorded = () => ({
    calls,
    assistantFor,
    created: runner.created,
    sent: runner.sent,
    streamText: slack.text(),
    spend: { model: modelCalls, sessions: runner.created.length, prompts: runner.sent.length, reads: runner.readCount() },
  })
  return { deps, recorded }
}

const eventRow = async (eventId: string) => (await db.select().from(Event).where(eq(Event.id, eventId)))[0]

async function reclaim(eventId: string) {
  await db.update(Event).set({ availableAt: new Date(Date.now() - 60_000) }).where(eq(Event.id, eventId))
  const claimed = await claimSlackEvent()
  assert.ok(claimed, "the checkpointed event can be reclaimed")
  assert.equal(claimed.id, eventId)
  return claimed
}

async function work(options: WorkOptions = {}) {
  const first = await claimSlackEvent()
  return first && workClaimed(first, options)
}

async function workClaimed(first: NonNullable<Awaited<ReturnType<typeof claimSlackEvent>>>, options: WorkOptions) {
  const { deps, recorded } = fakeWorker(options)
  let firstTurnStatus: (typeof Turn.$inferSelect)["status"] | undefined
  let current = first
  for (let tick = 0; tick < 8; tick++) {
    await processSlackEvent(current, deps)
    const row = await eventRow(first.id)
    if (tick === 0 && options.speaker) firstTurnStatus = (await agentTurns(options.speaker, first.id))[0]?.status
    if (!row || row.status === "done") return { status: row?.status, eventId: first.id, firstTurnStatus, ...recorded() }
    if (row.status === "running") {
      current = await reclaim(first.id)
      continue
    }
    await db.update(Event).set({ status: "done" }).where(eq(Event.id, first.id))
    return { status: row.status, eventId: first.id, firstTurnStatus, ...recorded() }
  }
  await db.update(Event).set({ status: "done" }).where(eq(Event.id, first.id))
  return { status: "running", eventId: first.id, firstTurnStatus, ...recorded() }
}

async function mention(user: string, channel = general, options: WorkOptions = {}) {
  const { ts, eventId } = await deliver({ user, channel })
  const worked = await work(options)
  assert.ok(worked, "the mention was queued")
  assert.equal(worked.eventId, eventId, "the mention was claimed")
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

function agentTurns(member: Member, eventId?: string) {
  return db.select({ id: Turn.id, status: Turn.status, reply: Turn.reply, error: Turn.error, finishedAt: Turn.finished_at })
    .from(Turn)
    .innerJoin(Conversation, eq(Turn.conversation_id, Conversation.id))
    .where(and(
      eq(Conversation.organization_id, normalizeDenTypeId("organization", acme.orgId)),
      eq(Conversation.agent_id, normalizeDenTypeId("personalAgent", agentId)),
      eq(Conversation.member_id, normalizeDenTypeId("member", member.memberId)),
      eventId === undefined ? undefined : eq(Turn.client_message_id, `slack_${eventId}`),
    ))
}

type LogRecord = Record<string, unknown>
type WriteCallback = (error?: Error | null) => void
async function capturingLogs<T>(run: () => Promise<T>) {
  const logs: LogRecord[] = []
  const stdout = process.stdout.write
  const write = stdout.bind(process.stdout)
  process.stdout.write = (chunk: string | Uint8Array, encoding?: BufferEncoding | WriteCallback, callback?: WriteCallback): boolean => {
    const line = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    if (encoding === undefined && callback === undefined && line.startsWith('{"') && line.endsWith("}\n")) {
      logs.push(JSON.parse(line))
      return true
    }
    return typeof encoding === "function" ? write(chunk, encoding) : write(chunk, encoding, callback)
  }
  try {
    return { value: await run(), logs }
  } finally {
    process.stdout.write = stdout
  }
}

function workerLog(logs: LogRecord[], eventId: string, message = "slack_assistant_completed") {
  return logs.find((entry) => entry.message === message && entry.event_id === eventId)
}

function logFields(log: LogRecord | undefined) {
  if (!log) return "absent"
  const runnerError = Object.hasOwn(log, "runner_error") ? String(log.runner_error) : "<absent>"
  return `${log.message} (event_id matched, runner_error=${runnerError}${log.code ? `, code=${log.code}` : ""})`
}

function agentSessionOwner(member: Member) {
  return `agent-slack:${normalizeDenTypeId("organization", acme.orgId)}:${agentId}:${normalizeDenTypeId("member", member.memberId)}`
}

async function allowed(t: TestContext, member: Member, channel = general, expectedDisplayName = "Forecast desk") {
  const before = new Set((await mentionsLogged()).map((row) => row.id))
  const slackUserId = slackIds.get(member.memberId) ?? ""
  const { value: seen, logs } = await capturingLogs(() => mention(slackUserId, channel, { speaker: member }))
  const [turn] = await agentTurns(member, seen.eventId)
  const completed = workerLog(logs, seen.eventId)
  const settings = seen.created[0]?.settings
  const owner = agentSessionOwner(member)
  const scopes = seen.sent[0]?.settings?.mcpScopes
  const expectedScope = `openwork:personal-agent-chat-turn:${turn?.id}`
  t.diagnostic(`turn ${seen.firstTurnStatus ?? "absent"} → ${turn?.status ?? "absent"}; completion log absent → ${logFields(completed)}; owner matched=${settings?.agentChat?.owner === owner}, reactions=${settings?.reactions}, tasks=${settings?.tasks}, matching sole scope=${scopes?.length === 1 && scopes[0] === expectedScope}, reply matched=${turn?.reply === fixtureAnswer}, error=${turn?.error}`)
  assert.equal(seen.status, "done")
  assert.equal(seen.spend.sessions >= 1, true, "the agent turn ran")
  assert.ok(settings && settings.instructions.includes("Answer questions about the weekly forecast."))
  assert.equal(settings.agentChat?.owner, owner)
  assert.equal(settings.reactions, false)
  assert.equal(settings.tasks, false)
  assert.equal(seen.firstTurnStatus, "running")
  assert.ok(turn, "the mention has a turn for this speaker and event")
  assert.deepEqual(scopes, [expectedScope])
  assert.deepEqual({ status: turn.status, reply: turn.reply, error: turn.error }, { status: "succeeded", reply: fixtureAnswer, error: null })
  assert.ok(completed, "the worker logged completion for the scoped event id")
  assert.equal(Object.hasOwn(completed, "runner_error"), false)
  const posted = seen.calls.filter((call) => call.method === "chat.postMessage")
  assert.ok(posted.some((call) => call.body.channel === channel && call.body.username === expectedDisplayName && String(call.body.text).includes(fixtureAnswer)))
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

test("with personalAgents off the routes are not found and a bound channel still belongs to the speaker's own assistant", async (t) => {
  assert.equal((await den.setFeature(acme.orgId, "personalAgents", false)).status, 200)
  for (const refusedCall of [await asDana("GET", channels), await asDana("POST", channels, { channelId: general }), await asDana("DELETE", `${channels}/${general}`)]) {
    assert.equal(refusedCall.status, 404, summary(refusedCall))
    assert.equal(field(refusedCall.body, "error"), "feature_disabled")
    assert.equal(field(refusedCall.body, "feature"), "personalAgents")
  }
  const id = createDenTypeId("personalAgentSlackChannel")
  await db.insert(Binding).values({ id, organization_id: normalizeDenTypeId("organization", acme.orgId), agent_id: normalizeDenTypeId("personalAgent", agentId), slack_team_id: "TACME", slack_channel_id: general, created_by_member_id: normalizeDenTypeId("member", dana.memberId) })
  const { value: seen, logs } = await capturingLogs(() => mention("USAM", general, { speaker: sam }))
  const [turn] = await agentTurns(sam, seen.eventId)
  const agentOnlyReply = seen.calls.some((call) => [AGENT_SLACK_NO_ACCESS, AGENT_SLACK_NOT_ANSWERING].includes(String(call.body.text)))
  t.diagnostic(`agent turn ${seen.firstTurnStatus ?? "absent"} → ${turn?.status ?? "absent"}; completion log absent → ${logFields(workerLog(logs, seen.eventId))}; agent-only reply=${agentOnlyReply}`)
  assert.deepEqual(seen.assistantFor, [sam.memberId])
  assert.equal(agentOnlyReply, false)
  assert.equal((await mentionsLogged()).length, 0)
  await db.delete(Binding).where(eq(Binding.id, id))
  assert.equal((await den.setFeature(acme.orgId, "personalAgents", true)).status, 200)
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
  const secondId = text(field(second.body, "agent", "id"), "agent id")
  const shared = await asDana("POST", `${agents}/${secondId}/slack-channels`, { channelId: general })
  assert.equal(shared.status, 200, summary(shared))
  assert.equal((await share(lee, "collaborator")).status, 200)
  assert.equal((await asDana("PUT", `${agents}/${secondId}/shares/${lee.memberId}`, { role: "collaborator" })).status, 200)
  try {
    const { ts: travelTs } = await deliver({ user: "ULEE", channel: general, event: { text: `<@${botUser}> @Travel desk book a flight` } })
    const travelSeen = await work()
    assert.ok(travelSeen)
    assert.ok(travelSeen.calls.some((call) => call.method === "chat.postMessage" && call.body.channel === general && call.body.thread_ts === travelTs && call.body.username === "Travel desk"))
    const silent = await mention("ULEE", general, { reply: "[NO_REPLY]" })
    assert.equal(silent.status, "done")
    assert.equal(silent.calls.some((call) => call.method === "chat.postMessage"), false)
  } finally {
    assert.equal((await share(lee, null)).status, 200)
    assert.equal((await asDana("DELETE", `${agents}/${secondId}/slack-channels/${general}`)).status, 200)
  }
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

test("the agent's owner is let through", async (t) => {
  await allowed(t, dana)
})

test("a failed agent turn is recorded as failed and the worker logs the runner's code", async (t) => {
  assert.equal((await share(sam, "collaborator")).status, 200)
  try {
    const { value: seen, logs } = await capturingLogs(() => mention("USAM", general, {
      speaker: sam,
      terminalError: { code: "mcp_unavailable" },
    }))
    const [turn] = await agentTurns(sam, seen.eventId)
    const completed = workerLog(logs, seen.eventId)
    const failureLine = "This task couldn't finish. Try again, or ask in a different way."
    const failureDelivered = seen.streamText.includes(failureLine)
      || seen.calls.some((call) => call.method === "chat.postMessage" && String(call.body.text).includes(failureLine))
    t.diagnostic(`turn ${seen.firstTurnStatus ?? "absent"} → ${turn?.status ?? "absent"} (error=${turn?.error}, reply=${turn?.reply === null ? "null" : "not null"}); completion log absent → ${logFields(completed)}; Slack failure line delivered=${failureDelivered}`)
    assert.equal(seen.firstTurnStatus, "running")
    assert.equal(seen.status, "done")
    assert.ok(turn, "the failed mention has a turn for this speaker and event")
    assert.deepEqual({ status: turn.status, error: turn.error, reply: turn.reply }, { status: "failed", error: "mcp_unavailable", reply: null })
    assert.ok(failureDelivered, "Slack received the runner failure line")
    assert.equal(completed?.runner_error, "mcp_unavailable")
  } finally {
    assert.equal((await share(sam, null)).status, 200)
  }
})

test("a channel turn the worker gives up on is not left running", async (t) => {
  assert.equal((await share(sam, "collaborator")).status, 200)
  try {
    const { deps } = fakeWorker()
    const { eventId } = await deliver({ user: "USAM", channel: general })
    const first = await claimSlackEvent()
    assert.ok(first, "the mention was queued")
    assert.equal(first.id, eventId)
    await processSlackEvent(first, deps)
    const event = await reclaim(eventId)
    const [before] = await agentTurns(sam, eventId)
    assert.ok(before, "the accepted mention has a turn for this speaker and event")
    assert.equal(event.status, "running")
    assert.ok(event.checkpoint, "the worker persisted a checkpoint before giving up")
    assert.equal(checkpointSchema.parse(JSON.parse(event.checkpoint)).agentChannel?.turnId, before.id)
    assert.equal(before.status, "running")
    assert.equal(before.finishedAt, null)

    const { logs } = await capturingLogs(() => handleSlackEventFailure(event, new SlackApiError("channel_not_found"), deps))
    const turns = await agentTurns(sam)
    const after = turns.find((turn) => turn.id === before.id)
    const runningCount = turns.filter((turn) => turn.status === "running").length
    const failedEvent = await eventRow(eventId)
    const failedLog = workerLog(logs, eventId, "slack_assistant_failed")
    t.diagnostic(`turn ${before.status} → ${after?.status ?? "absent"} (error=${after?.error}); finished_at ${Boolean(before.finishedAt)} → ${Boolean(after?.finishedAt)}; event ${event.status} → ${failedEvent?.status}; speaker's remaining running turns=${runningCount}; failure log absent → ${logFields(failedLog)}`)
    assert.equal(after?.status, "failed")
    assert.equal(after.error, "channel_not_found")
    assert.ok(after.finishedAt, "the failed turn has a finish time")
    assert.equal(runningCount, 0, "the member no longer has a running turn for this agent")
    assert.equal(failedEvent?.status, "failed")
    assert.equal(failedLog?.code, "channel_not_found")
  } finally {
    assert.equal((await share(sam, null)).status, 200)
  }
})

test("a failure right after the mention is accepted keeps the mention with the agent", async (t) => {
  assert.equal((await share(sam, "collaborator")).status, 200)
  try {
    const broken = fakeWorker({}, { "agents.sessions.setStatus": "ratelimited" })
    const { eventId, ts } = await deliver({ user: "USAM", channel: general })
    const first = await claimSlackEvent()
    assert.ok(first, "the mention was queued")
    assert.equal(first.id, eventId)
    const mentionsBefore = (await mentionsLogged()).length
    const [unclaimedTurn] = await agentTurns(sam, eventId)

    const error = await processSlackEvent(first, broken.deps).then(() => undefined, (error: unknown) => error)
    assert.ok(error instanceof SlackApiError)
    assert.equal(error.code, "ratelimited")
    assert.ok(broken.recorded().calls.some((call) => call.method === "agents.sessions.setStatus"))
    assert.deepEqual(broken.recorded().spend, nothingRan, "the first tick threw before the runner did any work")
    const [before] = await agentTurns(sam, eventId)
    assert.ok(before, "the first tick accepted the mention and inserted a turn")
    const failedTick = await eventRow(eventId)
    const checkpoint = checkpointSchema.parse(JSON.parse(failedTick?.checkpoint ?? "{}"))
    const checkpointMatches = checkpoint.agentChannel?.turnId === before.id
    t.diagnostic(`after first tick: event ${first.status} → ${failedTick?.status}, turn ${unclaimedTurn?.status ?? "absent"} → ${before.status}; Slack error=${error.code}, checkpoint turn matched=${checkpointMatches}`)
    assert.equal(unclaimedTurn, undefined)
    assert.equal(before.status, "running")
    assert.equal(checkpoint.agentChannel?.turnId, before.id, "the claim checkpoint was persisted before Slack threw")

    await handleSlackEventFailure(first, error, broken.deps)
    const retry = await reclaim(eventId)
    assert.equal(retry.attempts, first.attempts + 1)
    const { value: seen, logs } = await capturingLogs(() => workClaimed(retry, { speaker: sam }))
    const turns = await agentTurns(sam, eventId)
    const [settled] = turns
    const sameTurn = settled?.id === before.id
    const owner = seen.created[0]?.settings?.agentChat?.owner
    const agentReplied = seen.calls.some((call) => call.method === "chat.postMessage"
      && call.body.channel === general && call.body.thread_ts === ts && call.body.username === "Forecast desk" && call.body.text === fixtureAnswer)
    const completed = workerLog(logs, eventId)
    const mentionCount = (await mentionsLogged()).length - mentionsBefore
    t.diagnostic(`after retry: turn ${before.status} → ${settled?.status ?? "absent"} (same turn=${sameTurn}, rows=${turns.length}); attempts ${first.attempts} → ${retry.attempts}; agent replied=${agentReplied}, agent owner matched=${owner === agentSessionOwner(sam)}, claims logged=${mentionCount}; completion log absent → ${logFields(completed)}`)
    assert.equal(seen.status, "done")
    assert.equal(owner, agentSessionOwner(sam), "the retry used the agent's session, not the speaker's own assistant")
    assert.ok(agentReplied, "the agent posted its answer under its display name in the same thread")
    assert.deepEqual(turns.map((turn) => [turn.id, turn.status]), [[before.id, "succeeded"]])
    assert.equal(mentionCount, 1, "the retry resumed the existing claim")
  } finally {
    assert.equal((await share(sam, null)).status, 200)
  }
})

test("a person the agent is shared with is let through", async (t) => {
  await refused("USAM")
  assert.equal((await share(sam, "collaborator")).status, 200)
  await allowed(t, sam)
  assert.equal((await share(sam, null)).status, 200)
})

test("a member of a team the agent is shared with is let through, and a member outside that team is not", async (t) => {
  const teamId = await den.createTeam(dana, acme.orgId, "Finance", [priya.memberId])
  await refused("UPRIYA")
  const set = await audience({ organization: false, teams: [{ teamId }] })
  assert.equal(set.status, 200, summary(set))
  await allowed(t, priya)
  await refused("UKIM")
  assert.equal((await audience({ organization: false, teams: [] })).status, 200)
  await refused("UPRIYA")
})

test("every member is let through when the agent is shared with the organization", async (t) => {
  assert.equal((await audience({ organization: true, teams: [] })).status, 200)
  await allowed(t, kim)
  await allowed(t, lee, finance)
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

test("access taken away between two messages refuses the second one", async (t) => {
  assert.equal((await share(sam, "collaborator")).status, 200)
  await allowed(t, sam)
  assert.equal((await share(sam, null)).status, 200)
  await refused("USAM")
})

test("a paused agent says it is not answering to people who can use it, and nothing more to anyone else", async (t) => {
  const paused = await asLee("POST", `/v1/org/personal-agents/${agentId}/pause`)
  assert.equal(paused.status, 200, summary(paused))
  const before = (await mentionsLogged()).length
  toldPrivately(await mention("UDANA"), "UDANA", AGENT_SLACK_NOT_ANSWERING)
  toldPrivately(await mention("UKIM"), "UKIM", AGENT_SLACK_NO_ACCESS)
  assert.equal((await mentionsLogged()).length, before)
  assert.equal((await asLee("POST", `/v1/org/personal-agents/${agentId}/resume`)).status, 200)
  await allowed(t, dana)
})

test("a retried Slack delivery is handled once, and the bot's own messages are ignored", async (t) => {
  const { ts, eventId } = await deliver({ user: "UDANA", channel: general, eventId: "EvRetried" })
  await deliver({ user: "UDANA", channel: general, eventId: "EvRetried" })
  const { value: first, logs } = await capturingLogs(() => work({ speaker: dana }))
  assert.ok(first)
  const [turn] = await agentTurns(dana, eventId)
  t.diagnostic(`turn ${first.firstTurnStatus ?? "absent"} → ${turn?.status ?? "absent"}; completion log absent → ${logFields(workerLog(logs, eventId))}`)
  assert.equal(first.status, "done")
  assert.ok(first.calls.some((call) => call.method === "chat.postMessage" && call.body.thread_ts === ts && call.body.username === "Forecast desk"))
  assert.equal(await work(), null)
  await deliver({ user: botUser, channel: general })
  await deliver({ user: "UDANA", channel: general, event: { bot_id: "BOPENWORK" } })
  await deliver({ user: "UDANA", channel: general, event: { app_id: appId } })
  assert.equal(await work(), null)
})

test("can bind by #channel-name with any custom display name, and falls back when chat:write.customize is missing", async (t) => {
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
    await allowed(t, dana, "C0999ACCT", "Close Bot")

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

test("a channel with no agent still goes to the speaker's own assistant", async (t) => {
  const { value: seen, logs } = await capturingLogs(() => mention("UDANA", lobby, { speaker: dana }))
  const [turn] = await agentTurns(dana, seen.eventId)
  const agentOnlyReply = seen.calls.some((call) => [AGENT_SLACK_NO_ACCESS, AGENT_SLACK_NOT_ANSWERING].includes(String(call.body.text)))
  t.diagnostic(`agent turn ${seen.firstTurnStatus ?? "absent"} → ${turn?.status ?? "absent"}; completion log absent → ${logFields(workerLog(logs, seen.eventId))}; agent-only reply=${agentOnlyReply}`)
  assert.deepEqual(seen.assistantFor, [dana.memberId])
  assert.equal(agentOnlyReply, false)
})

test("taking the agent out of a channel stops its mentions going to the agent", async (t) => {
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
  await allowed(t, dana, finance)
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
