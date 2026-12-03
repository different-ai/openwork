import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import {
  MemberTable,
  SlackAssistantEventTable as Event,
  SlackAssistantIdentityTable as Identity,
  SlackAssistantInstallationTable as Installation,
  SlackAssistantThreadTable as Thread,
} from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { db } = await import("../../src/db.js")
const { createExternalMcpConnection } = await import("../../src/capability-sources/external-mcp-connections.js")
const { upsertConnectedAccount } = await import("../../src/capability-sources/oauth-credentials.js")
const { bindSlackOAuthMember, enqueueSlackEvent, findSlackThread, latestSlackContext, resolveSlackActor, revokeSlackInstallation } = await import("../../src/slack-assistant/repository.js")
const { scopeKey } = await import("../../src/slack-assistant/protocol.js")

const teamId = "TTEST"
const slackUserId = "UTEST"
const authTest = (team = teamId) => () => async (method: string) => {
  assert.equal(method, "auth.test")
  return { ok: true, user_id: slackUserId, team_id: team }
}

async function setup(workspace = teamId) {
  const org = await den.createOrg(await den.signUp(`Fixture Owner ${workspace}`), "Slack relink fixture")
  const priorMember = await den.newMember(org.owner, org.orgId, `Prior Member ${workspace}`)
  const nextMember = await den.newMember(org.owner, org.orgId, `Next Member ${workspace}`)
  const organizationId = normalizeDenTypeId("organization", org.orgId)
  const priorId = normalizeDenTypeId("member", priorMember.memberId)
  const nextId = normalizeDenTypeId("member", nextMember.memberId)
  const connection = await createExternalMcpConnection({
    organizationId, name: "Slack", url: "https://mcp.slack.com/mcp", authType: "oauth", credentialMode: "per_member",
    createdByOrgMembershipId: normalizeDenTypeId("member", org.owner.memberId),
    access: { orgWide: true, memberIds: [], teamIds: [] },
  })
  await db.insert(Installation).values({
    connectionId: connection.id, organizationId, enabled: true, teamId: workspace, signingSecret: "test-signing-secret", botToken: "test-bot-token",
  })
  for (const orgMembershipId of [priorId, nextId]) {
    await upsertConnectedAccount({ organizationId, orgMembershipId, providerId: connection.id, accessToken: `test-token-${orgMembershipId}` })
  }
  assert.equal(await bindSlackOAuthMember(connection, priorId, authTest(workspace)), true)
  return { connection, priorId, nextId }
}

test("verified Slack relink preserves an active binding and retires old work after offboarding", async () => {
  const { connection, priorId, nextId } = await setup()
  const connectionId = connection.id
  const binding = () => db.select({ memberId: Identity.memberId }).from(Identity).where(eq(Identity.connectionId, connectionId))
  const [installation] = await db.select().from(Installation).where(eq(Installation.connectionId, connectionId))
  assert.ok(installation)
  const channelId = "CTEST"
  const threadTs = "1900000000.000001"
  const oldThreadId = scopeKey(connectionId, teamId, channelId, threadTs, priorId)
  const work = { connectionId, teamId, slackUserId, channelId, threadTs }
  const oldStatuses = ["awaiting_link", "pending", "running", "watching", "context"]
  const oldEventIds = oldStatuses.map((status) => scopeKey(connectionId, status))
  await db.insert(Event).values(oldStatuses.map((status, index) => ({
    ...work, id: oldEventIds[index], status, payload: JSON.stringify({ type: "message", text: "Old work" }),
    ...(status === "running" ? { checkpoint: JSON.stringify({ sessionId: "old-session" }), leaseOwner: "test-lease", leaseUntil: new Date(Date.now() + 120_000) } : {}),
  })))
  await db.insert(Thread).values({
    id: oldThreadId, connectionId, memberId: priorId, channelId, threadTs, sessionId: "old-session",
    activeEventId: scopeKey(connectionId, "running"),
  })
  const queuedWork = () => db.select().from(Event).where(and(eq(Event.connectionId, connectionId), eq(Event.slackUserId, slackUserId)))
  const before = await queuedWork()

  await assert.rejects(bindSlackOAuthMember(connection, nextId, authTest(), { allowRelink: true }), /slack_assistant_identity_already_bound/)
  assert.deepEqual(await binding(), [{ memberId: priorId }])
  assert.deepEqual(await queuedWork(), before)

  await db.update(MemberTable).set({ removedAt: new Date() }).where(eq(MemberTable.id, priorId))
  await assert.rejects(bindSlackOAuthMember(connection, nextId, authTest()), /slack_assistant_identity_already_bound/)
  await assert.rejects(bindSlackOAuthMember(connection, nextId, authTest("TOTHER"), { allowRelink: true }), /slack_assistant_wrong_workspace/)
  assert.deepEqual(await binding(), [{ memberId: priorId }])
  assert.deepEqual(await queuedWork(), before)

  assert.equal(await bindSlackOAuthMember(connection, nextId, authTest(), { allowRelink: true }), true)
  assert.deepEqual(await binding(), [{ memberId: nextId }])
  const retired = await queuedWork()
  assert.deepEqual(retired.map((row) => row.id).sort(), oldEventIds.sort())
  for (const row of retired) {
    assert.equal(row.status, "expired")
    assert.equal(row.cancelled, true)
    assert.equal(row.leaseOwner, null)
    assert.equal(row.leaseUntil, null)
    assert.equal(row.checkpoint, null)
    assert.deepEqual(JSON.parse(row.payload), { type: "expired" })
  }
  const actor = await resolveSlackActor(installation, slackUserId)
  assert.equal(actor?.memberId, nextId)
  assert.ok(actor)
  const [oldEvent] = retired
  assert.ok(oldEvent)
  assert.equal(await findSlackThread(oldEvent, actor), null)
  const [oldThread] = await db.select().from(Thread).where(eq(Thread.id, oldThreadId))
  assert.equal(oldThread?.memberId, priorId)
  assert.equal(oldThread?.sessionId, "old-session")
  assert.equal(oldThread?.activeEventId, null)
})

test("revoking a Slack installation expires work and context even for unlinked users", async () => {
  const workspace = "TREVOKE"
  const { connection, priorId } = await setup(workspace)
  const connectionId = connection.id
  const [installation] = await db.select().from(Installation).where(eq(Installation.connectionId, connectionId))
  assert.ok(installation)
  const channelId = "CTEST"
  const threadTs = "1900000000.000001"
  const threadId = scopeKey(connectionId, workspace, channelId, threadTs, priorId)
  const runningId = scopeKey(connectionId, "running")
  const work = { connectionId, teamId: workspace, channelId, threadTs, payload: JSON.stringify({ type: "message" }) }
  await db.insert(Event).values([
    { ...work, id: runningId, slackUserId, status: "running", checkpoint: "{}", leaseOwner: "test-lease", leaseUntil: new Date(Date.now() + 120_000) },
    { ...work, id: scopeKey(connectionId, "awaiting_link"), slackUserId: "UUNLINKED", status: "awaiting_link" },
    { ...work, id: scopeKey(connectionId, "context"), slackUserId: "UUNLINKED", status: "context", payload: JSON.stringify({ type: "app_context_changed" }) },
  ])
  await db.insert(Thread).values({ id: threadId, connectionId, memberId: priorId, channelId, threadTs, activeEventId: runningId })
  const queuedWork = () => db.select().from(Event).where(eq(Event.connectionId, connectionId))
  const context = (await queuedWork()).find((event) => event.status === "context")
  assert.ok(context)
  assert.equal(await latestSlackContext(context), context.payload)

  await revokeSlackInstallation(connectionId)

  const [revoked] = await db.select().from(Installation).where(eq(Installation.connectionId, connectionId))
  assert.equal(revoked?.enabled, false)
  assert.equal(revoked?.botToken, null)
  assert.deepEqual(await db.select().from(Identity).where(eq(Identity.connectionId, connectionId)), [])
  assert.equal(await latestSlackContext(context), null)
  const [thread] = await db.select().from(Thread).where(eq(Thread.id, threadId))
  assert.equal(thread?.activeEventId, null)
  assert.equal(await enqueueSlackEvent(installation, "new-event", { type: "app_context_changed", user: "UUNLINKED" }), null)
  const retired = await queuedWork()
  assert.equal(retired.length, 3)
  for (const row of retired) {
    assert.equal(row.status, "expired")
    assert.equal(row.cancelled, true)
    assert.equal(row.leaseOwner, null)
    assert.equal(row.leaseUntil, null)
    assert.equal(row.checkpoint, null)
    assert.deepEqual(JSON.parse(row.payload), { type: "expired" })
  }
})
