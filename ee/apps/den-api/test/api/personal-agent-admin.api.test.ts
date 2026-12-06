import assert from "node:assert/strict"
import { after, mock, test } from "node:test"
import { automationDetailSchema } from "@openwork/types/automations"
import {
  personalAgentAdminItemSchema,
  personalAgentAdminListSchema,
  personalAgentDetailSchema,
  personalAgentEventListSchema,
  personalAgentListSchema,
  personalAgentOrgPolicySchema,
  personalAgentRunListSchema,
} from "@openwork/types/den/personal-agents"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"
import { bootDen, field, startFakeHttpServer, startFakeMcpServer, summary, text } from "./harness.js"

const restoreCatalog = stubPublicModelCatalog()
const runner = await startFakeHttpServer((_request, _raw, response) => response.writeHead(404).end())
const tracker = await startFakeMcpServer({ tools: [
  { name: "create_issue", description: "File an issue", text: "Issue filed" },
  { name: "update_issue", description: "Update an issue", text: "Issue updated" },
  { name: "delete_issue", description: "Delete an issue", text: "Issue deleted" },
] })
const den = await bootDen({ env: {
  ...gatewayFixtureEnv,
  DEN_DEPLOYMENT: "cloud",
  DEN_HEADLESS_RUNNER_URL: runner.url,
  DEN_HEADLESS_RUNNER_TOKEN: "fixture-runner-token-at-least-thirty-two-characters",
} })
const { automationRepository: fixtureRepository } = await import("../../src/automations/repository.js")
// Exercise durable admission and explicit worker claims without racing the inline cloud dispatcher.
const inlineDispatch = mock.method(fixtureRepository, "cloudRunTarget", async () => null)
after(async () => { inlineDispatch.mock.restore(); await runner.close(); await tracker.close(); await den.close(); restoreCatalog() })
const { env } = await import("../../src/env.js")
assert.equal(env.features.deployment, "cloud", "Personal agent admin tests require cloud deployment")

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana-reyes@acme.test"), "Personal agents admin fixture")
const lee = await den.newMember(dana, orgId, "Lee Park", "admin")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const asDana = den.as(dana, orgId)
const asLee = den.as(lee, orgId)
const asSam = den.as(sam, orgId)
const agents = "/v1/org/personal-agents"
const policyPath = "/v1/org/personal-agent-policy"
const eventsPath = "/v1/org/personal-agent-events"
const brief = "Private instructions to collect the morning bug reports."
const emptyPolicy = { toolPolicy: { connections: {}, tools: {} }, monthlyBudgetMicros: null, shareMode: "everyone", sharedLogins: false, rules: "", maxAgentsPerMember: null }

function agentRoutes(id: string) {
  return [
    ["POST", `${agents}/${id}/pause`, undefined],
    ["POST", `${agents}/${id}/resume`, undefined],
    ["PUT", `${agents}/${id}/budget`, { monthlyBudgetMicros: 1 }],
    ["PUT", `${agents}/${id}/audience`, { organization: true, teams: [] }],
    ["POST", `${agents}/${id}/transfer`, { memberId: sam.memberId }],
    ["POST", `${agents}/${id}/archive`, undefined],
  ] as const
}

const routes = [
  ["GET", agents, undefined],
  ...agentRoutes(createDenTypeId("personalAgent")),
  ["GET", policyPath, undefined],
  ["PUT", policyPath, { monthlyBudgetMicros: 1 }],
  ["GET", eventsPath, undefined],
] as const

test("all ten admin routes honor the feature flag and require admin access", async () => {
  for (const [method, path, body] of routes) {
    const result = await asLee(method, path, body)
    assert.equal(result.status, 404, summary(result))
    assert.deepEqual(result.body, { error: "feature_disabled", feature: "personalAgents" })
  }
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  for (const [method, path, body] of routes) {
    const result = await asSam(method, path, body)
    assert.equal(result.status, 403, `${method} ${path}: ${summary(result)}`)
  }
  const ownerRead = await asDana("GET", policyPath)
  assert.equal(ownerRead.status, 200, summary(ownerRead))
  assert.deepEqual(ownerRead.body, emptyPolicy)
})

test("admins can manage agents across owners without getting their briefs", async () => {
  await grantGatewayModels(den, dana, orgId, [dana, sam])
  const connected = await asDana("POST", "/v1/mcp-connections", {
    name: "Bug tracker", url: `${tracker.url}/mcp`, authType: "none", credentialMode: "shared", access: { orgWide: true, memberIds: [], teamIds: [] },
  })
  assert.equal(connected.status, 200, summary(connected))
  const connectionId = text(field(connected.body, "id"), "connection id")
  const created = await asDana("POST", "/v1/personal-agents", {
    name: "Bug watcher", brief, connectorNames: ["Bug tracker"],
    toolPolicy: { tools: { [connectionId]: { create_issue: "allow", update_issue: "ask", delete_issue: "block" } } },
  })
  assert.equal(created.status, 201, summary(created))
  const { agent: { id } } = personalAgentDetailSchema.parse(created.body)
  const adminAgent = `${agents}/${id}`
  const memberAgent = `/v1/personal-agents/${id}`
  const samAgentCreated = await asSam("POST", "/v1/personal-agents", {
    name: "Bug reporter", brief: "Private instructions for Sam's agent.", toolPolicy: { connections: { [connectionId]: "block" } },
  })
  assert.equal(samAgentCreated.status, 201, summary(samAgentCreated))
  const samAgent = personalAgentDetailSchema.parse(samAgentCreated.body).agent
  const share = await asDana("PUT", `${memberAgent}/shares/${sam.memberId}`, { role: "manager" })
  assert.equal(share.status, 200, summary(share))
  const routineCreated = await asDana("POST", `${memberAgent}/routines`, {
    name: "Morning bugs", instructions: "Collect yesterday's reports.", schedule: { kind: "daily", hour: 8, minute: 0, timezone: "UTC" },
  })
  assert.equal(routineCreated.status, 201, summary(routineCreated))
  const routine = automationDetailSchema.parse(routineCreated.body).automation
  const adminList = await asLee("GET", agents)
  assert.equal(adminList.status, 200, summary(adminList))
  assert.doesNotMatch(adminList.text, /"brief"|Private instructions/)
  const listed = personalAgentAdminListSchema.parse(adminList.body)
  assert.deepEqual(listed.policy, emptyPolicy)
  assert.deepEqual(listed.items.map((entry) => [entry.agent.id, entry.owner.name]), [[samAgent.id, sam.name], [id, dana.name]])
  const danaItem = listed.items.find((item) => item.agent.id === id)
  assert.ok(danaItem)
  assert.deepEqual(danaItem.sharedWith.map((person) => [person.name, person.role]), [[sam.name, "manager"]])
  assert.deepEqual(danaItem.writeAccess, { allowed: 1, ask: 1, blocked: 1 })
  assert.deepEqual(listed.items[0]?.writeAccess, { allowed: 0, ask: 0, blocked: 1 })
  assert.deepEqual(danaItem.routines.map((entry) => entry.id), [routine.id])
  assert.equal(listed.monthMicros, listed.items.reduce((total, item) => total + item.spend.monthMicros, 0))

  const unshared = await asLee("PUT", `${agents}/${samAgent.id}/audience`, { organization: true, teams: [] })
  assert.equal(unshared.status, 409, summary(unshared))
  assert.equal(field(unshared.body, "error"), "personal_agent_not_shared")
  assert.equal((await asLee("GET", memberAgent)).status, 404)
  const teamId = await den.createTeam(dana, orgId, "Support", [sam.memberId])
  const broadened = await asLee("PUT", `${adminAgent}/audience`, { organization: false, teams: [{ teamId, autoAdd: true }] })
  assert.equal(broadened.status, 200, summary(broadened))
  assert.doesNotMatch(broadened.text, /"brief"|Private instructions|"chat"/)
  const adminAudience = personalAgentAdminItemSchema.parse(broadened.body).audience
  assert.deepEqual(adminAudience, { organization: false, autoAddOrganization: false, teams: [{ teamId, name: "Support", autoAdd: true }] })
  const listWithAudience = await asLee("GET", agents)
  assert.equal(listWithAudience.status, 200, summary(listWithAudience))
  assert.deepEqual(personalAgentAdminListSchema.parse(listWithAudience.body).items.find((item) => item.agent.id === id)?.audience, adminAudience)
  const cleared = await asLee("PUT", `${adminAgent}/audience`, { organization: false, teams: [] })
  assert.equal(cleared.status, 200, summary(cleared))
  assert.deepEqual(personalAgentAdminItemSchema.parse(cleared.body).audience, { organization: false, autoAddOrganization: false, teams: [] })

  const paused = await asLee("POST", `${adminAgent}/pause`)
  assert.equal(paused.status, 200, summary(paused))
  const pausedAt = personalAgentAdminItemSchema.parse(paused.body).agent.pausedAt
  assert.ok(pausedAt)
  const whilePaused = await asDana("GET", memberAgent)
  assert.equal(whilePaused.status, 200, summary(whilePaused))
  assert.equal(personalAgentDetailSchema.parse(whilePaused.body).agent.pausedAt, pausedAt)
  const pausedAgain = await asLee("POST", `${adminAgent}/pause`)
  assert.equal(pausedAgain.status, 200, summary(pausedAgain))
  assert.deepEqual(pausedAgain.body, paused.body)
  const resumed = await asLee("POST", `${adminAgent}/resume`)
  assert.equal(resumed.status, 200, summary(resumed))
  assert.equal(personalAgentAdminItemSchema.parse(resumed.body).agent.pausedAt, null)
  const whileResumed = await asDana("GET", memberAgent)
  assert.equal(whileResumed.status, 200, summary(whileResumed))
  assert.equal(personalAgentDetailSchema.parse(whileResumed.body).agent.pausedAt, null)
  const resumedAgain = await asLee("POST", `${adminAgent}/resume`)
  assert.equal(resumedAgain.status, 200, summary(resumedAgain))
  assert.deepEqual(resumedAgain.body, resumed.body)

  const budget = await asLee("PUT", `${adminAgent}/budget`, { monthlyBudgetMicros: 100_000 })
  assert.equal(budget.status, 200, summary(budget))
  assert.equal(personalAgentAdminItemSchema.parse(budget.body).spend.adminBudgetMicros, 100_000)

  const { orgId: otherOrgId, owner: priya } = await den.createOrg(await den.signUp("Priya Nair", "priya-nair@acme.test"), "Other organization admin fixture")
  const otherLee = await den.join(priya, otherOrgId, lee, "admin")
  const asOtherAdmin = den.as(otherLee, otherOrgId)
  assert.equal((await den.setFeature(otherOrgId, "personalAgents", true)).status, 200)
  for (const [invoke, invalidId] of [[asLee, "malformed"], [asOtherAdmin, id]] as const) {
    for (const [method, path, body] of [...agentRoutes(invalidId), ["GET", `${eventsPath}?agentId=${invalidId}`, undefined]] as const) {
      const hidden = await invoke(method, path, body)
      assert.equal(hidden.status, 404, summary(hidden))
      assert.deepEqual(hidden.body, { error: "personal_agent_not_found" })
    }
  }
  const foreignOwner = await asLee("POST", `${adminAgent}/transfer`, { memberId: otherLee.memberId })
  assert.equal(foreignOwner.status, 400, summary(foreignOwner))
  const { automationRepository } = await import("../../src/automations/repository.js")
  const { db } = await import("../../src/db.js")
  const { AutomationRunTable } = await import("@openwork-ee/den-db/schema")
  const { eq } = await import("@openwork-ee/den-db/drizzle")
  const { normalizeDenTypeId } = await import("@openwork-ee/utils/typeid")
  const revision = automationDetailSchema.parse(routineCreated.body).revision
  const now = Date.now()
  const queued = await automationRepository.claim({ automation: routine, revision, trigger: "scheduled", scheduledFor: now, leaseOwner: "fixture", leaseMs: 60_000, now })
  const legacy = await automationRepository.claim({ automation: routine, revision, trigger: "manual", scheduledFor: null, nonce: "legacy", leaseOwner: "fixture", leaseMs: 60_000, now })
  const actorFor = async (id: string) => (await db.$primary.select({ actor: AutomationRunTable.acting_member_id }).from(AutomationRunTable)
    .where(eq(AutomationRunTable.id, normalizeDenTypeId("automationRun", id))).limit(1))[0]?.actor
  assert.equal(await actorFor(queued.run.id), dana.memberId)
  await db.update(AutomationRunTable).set({ acting_member_id: null }).where(eq(AutomationRunTable.id, normalizeDenTypeId("automationRun", legacy.run.id)))
  assert.equal((await asDana("GET", `${memberAgent}/runs/${legacy.run.id}`)).status, 200)
  const dueBeforeTransfer = automationDetailSchema.parse((await asDana("GET", `/v1/automations/${routine.id}`)).body).automation.nextDueAt
  const transferred = await asLee("POST", `${adminAgent}/transfer`, { memberId: sam.memberId })
  assert.equal(transferred.status, 200, summary(transferred))
  const moved = personalAgentAdminItemSchema.parse(transferred.body)
  assert.equal(moved.owner.name, sam.name)
  assert.deepEqual(moved.sharedWith, [])
  const samList = await asSam("GET", "/v1/personal-agents")
  assert.equal(samList.status, 200, summary(samList))
  assert.equal(personalAgentListSchema.parse(samList.body).items.find((item) => item.agent.id === id)?.role, "owner")
  assert.equal((await asDana("GET", memberAgent)).status, 404)
  const samRoutine = await asSam("GET", `/v1/automations/${routine.id}`)
  assert.equal(samRoutine.status, 200, summary(samRoutine))
  const movedRoutine = automationDetailSchema.parse(samRoutine.body).automation
  assert.equal(movedRoutine.ownerMemberId, sam.memberId)
  assert.equal(movedRoutine.nextDueAt, dueBeforeTransfer)
  await assert.rejects(automationRepository.claim({ automation: routine, revision, trigger: "scheduled", scheduledFor: now + 1, leaseOwner: "fixture", leaseMs: 60_000, now }), {
    message: "automation_ownership_changed",
  })
  assert.equal(await actorFor(queued.run.id), dana.memberId)
  assert.equal(await actorFor(legacy.run.id), dana.memberId)
  assert.equal((await asSam("GET", `${memberAgent}/runs/${legacy.run.id}`)).status, 404)
  const samRuns = await asSam("GET", `${memberAgent}/runs`)
  const [scheduledSummary, ...otherRuns] = personalAgentRunListSchema.parse(samRuns.body).items
  assert.deepEqual(otherRuns, [])
  assert.equal(scheduledSummary?.id, queued.run.id)
  assert.equal(scheduledSummary?.executionThread, null)
  assert.equal(scheduledSummary?.validatedResult, null)
  assert.equal(personalAgentDetailSchema.parse((await asSam("GET", memberAgent)).body).routines[0]?.latestRun?.id, queued.run.id)

  const archived = await asLee("POST", `${adminAgent}/archive`)
  assert.equal(archived.status, 200, summary(archived))
  assert.doesNotMatch(archived.text, /"brief"|Private instructions/)
  assert.equal(personalAgentAdminItemSchema.parse(archived.body).agent.state, "archived")
  const archivedRoutine = await asSam("GET", `/v1/automations/${routine.id}`)
  assert.equal(archivedRoutine.status, 200, summary(archivedRoutine))
  assert.equal(automationDetailSchema.parse(archivedRoutine.body).automation.state, "archived")
  const remaining = await asLee("GET", agents)
  assert.equal(remaining.status, 200, summary(remaining))
  assert.deepEqual(personalAgentAdminListSchema.parse(remaining.body).items.map((item) => item.agent.id), [samAgent.id])

  for (const access of ["allow", "ask"] as const) {
    const refused = await asLee("PUT", policyPath, { toolPolicy: { connections: { [connectionId]: access } } })
    assert.equal(refused.status, 400, summary(refused))
    assert.match(text(field(refused.body, "message"), "error message"), /A whole connection can only be blocked/)
  }
  const unknown = await asLee("PUT", policyPath, { toolPolicy: { connections: { [createDenTypeId("externalMcpConnection")]: "block" } } })
  assert.equal(unknown.status, 400, summary(unknown))
  const rules = "Summarize decisions without quoting internal messages."
  const policy = {
    toolPolicy: { connections: {}, tools: { [connectionId]: { create_issue: "block", update_issue: "ask", list_issues: "allow" } } },
    monthlyBudgetMicros: 200_000, shareMode: "admins", sharedLogins: true, rules, maxAgentsPerMember: null,
  }
  const stored = await asLee("PUT", policyPath, { ...policy, rules: `  ${rules}  ` })
  assert.equal(stored.status, 200, summary(stored))
  assert.deepEqual(personalAgentOrgPolicySchema.parse(stored.body), policy)
  const lowered = await asLee("PUT", policyPath, { monthlyBudgetMicros: 150_000 })
  assert.equal(lowered.status, 200, summary(lowered))
  const read = await asLee("GET", policyPath)
  assert.equal(read.status, 200, summary(read))
  assert.deepEqual(read.body, { ...policy, monthlyBudgetMicros: 150_000 })

  const allEvents = await asLee("GET", eventsPath)
  assert.equal(allEvents.status, 200, summary(allEvents))
  const events = personalAgentEventListSchema.parse(allEvents.body).items
  const orgEvents = events.filter((entry) => entry.agentId === null)
  assert.equal(orgEvents.every((entry) => entry.actor.name === lee.name), true)
  assert.deepEqual(orgEvents.find((entry) => entry.action === "organization.tools_changed")?.detail, { blockedTools: 1, blockedConnections: 0 })
  assert.deepEqual(orgEvents.find((entry) => entry.action === "organization.sharing_changed")?.detail, { shareMode: "admins" })
  assert.deepEqual(orgEvents.find((entry) => entry.action === "organization.shared_logins_changed")?.detail, { on: true })
  assert.deepEqual(orgEvents.find((entry) => entry.action === "organization.rules_changed")?.detail, {})
  assert.equal(allEvents.text.includes(rules), false)
  assert.deepEqual(orgEvents.filter((entry) => entry.action === "organization.budget_set").map((entry) => entry.detail.monthlyBudgetMicros), [150_000, 200_000])
  assert.ok(events.some((entry) => entry.agentId === id && entry.action === "share.changed" && entry.detail.teams === 1 && entry.detail.organization === false))
  const agentEvents = await asLee("GET", `${eventsPath}?agentId=${id}&limit=5`)
  assert.equal(agentEvents.status, 200, summary(agentEvents))
  assert.deepEqual(personalAgentEventListSchema.parse(agentEvents.body).items.map((entry) => [entry.action, entry.actor.name, entry.detail]), [
    ["agent.archived", lee.name, { byAdmin: true }], ["agent.transferred", lee.name, { from: dana.name, to: sam.name }],
    ["agent.budget_set", lee.name, { monthlyBudgetMicros: 100_000 }], ["agent.resumed", lee.name, {}], ["agent.paused", lee.name, {}],
  ])
})

test("member removal suspends owner-bound routines without stopping a run or blocking collaborators", async () => {
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const sharing = await asLee("PUT", policyPath, { shareMode: "everyone" })
  assert.equal(sharing.status, 200, summary(sharing))
  const departing = await den.newMember(dana, orgId, "Departing member")
  const asDeparting = den.as(departing, orgId)
  await grantGatewayModels(den, dana, orgId, [departing, sam])
  const created = await asDeparting("POST", "/v1/personal-agents", { name: "Daily status", brief: "Summarize updates." })
  assert.equal(created.status, 201, summary(created))
  const { agent: { id } } = personalAgentDetailSchema.parse(created.body)
  const memberAgent = `/v1/personal-agents/${id}`
  const adminAgent = `${agents}/${id}`
  assert.equal((await asDeparting("PUT", `${memberAgent}/shares/${sam.memberId}`, { role: "manager" })).status, 200)
  const makeRoutine = async (name: string, event = false) => {
    const result = await asDeparting("POST", `${memberAgent}/routines`, {
      name, instructions: "Summarize updates.", schedule: event ? { kind: "event" } : { kind: "daily", hour: 8, minute: 0, timezone: "UTC" },
    })
    assert.equal(result.status, 201, summary(result))
    return automationDetailSchema.parse(result.body)
  }
  const active = await makeRoutine("Daily updates")
  const paused = await makeRoutine("Paused updates")
  const stale = await makeRoutine("Late scheduler snapshot")
  assert.equal((await den.setFeature(orgId, "eventListeners", true)).status, 200)
  const staleListener = await makeRoutine("Late listener delivery", true)
  assert.equal((await asDeparting("POST", `/v1/automations/${paused.automation.id}/deactivate`)).status, 200)
  const { automationRepository } = await import("../../src/automations/repository.js")
  const { db } = await import("../../src/db.js")
  const { AutomationTable, AutomationRunTable } = await import("@openwork-ee/den-db/schema")
  const { eq } = await import("@openwork-ee/den-db/drizzle")
  const { normalizeDenTypeId } = await import("@openwork-ee/utils/typeid")
  const now = Date.now()
  const occurrence = (routine: typeof active, scheduledFor: number) => ({
    ...routine, trigger: "scheduled" as const, scheduledFor, leaseOwner: "fixture", leaseMs: 60_000, now,
  })
  const { run } = await automationRepository.claim(occurrence(active, now - 1))
  const startRun = (runId: string) => automationRepository.claimCloud({ runId, leaseOwner: "fixture", leaseMs: 60_000, now, maxConcurrency: 5 })
  assert.equal((await startRun(run.id))?.run.status, "running")
  const { run: collaboratorRun } = await automationRepository.claim({
    ...occurrence(paused, now), trigger: "manual", actingMemberId: sam.memberId, scheduledFor: null, nonce: "collaborator-fixture",
  })
  assert.equal((await startRun(collaboratorRun.id))?.run.status, "running")
  const { createExternalMcpConnection } = await import("../../src/capability-sources/external-mcp-connections.js")
  const { upsertConnectedAccount } = await import("../../src/capability-sources/oauth-credentials.js")
  const { ensurePersonalAgentMember } = await import("../../src/personal-agents/agent-member.js")
  const { personalAgentCredentialMember } = await import("../../src/personal-agents/shared-logins.js")
  const { personalAgentRunScope } = await import("../../src/mcp/workbot-turn-limits.js")
  const organizationId = normalizeDenTypeId("organization", orgId)
  const actingMemberId = normalizeDenTypeId("member", sam.memberId)
  const identity = await ensurePersonalAgentMember(organizationId, id)
  assert.ok(identity)
  const connection = await createExternalMcpConnection({
    organizationId, createdByOrgMembershipId: normalizeDenTypeId("member", dana.memberId),
    name: "Fixture notes", url: `${tracker.url}/mcp`, authType: "oauth", credentialMode: "per_member",
    access: { orgWide: true, memberIds: [], teamIds: [] },
  })
  await upsertConnectedAccount({ organizationId, orgMembershipId: identity.memberId, providerId: connection.id, accessToken: "fixture-agent-access" })
  const credentialMember = () => personalAgentCredentialMember({
    scopes: new Set([personalAgentRunScope(collaboratorRun.id)]), connection, actingMemberId,
  })
  assert.equal(await credentialMember(), identity.memberId)
  const removed = await asDana("DELETE", `/v1/members/${departing.memberId}`)
  assert.equal(removed.status, 204, summary(removed))
  assert.equal(await credentialMember(), actingMemberId)
  const adminList = await asLee("GET", agents)
  assert.equal(adminList.status, 200, summary(adminList))
  const orphan = personalAgentAdminListSchema.parse(adminList.body).items.find(({ agent }) => agent.id === id)
  assert.equal(orphan?.agent.state, "active")
  assert.equal(orphan?.routines.find(({ id }) => id === active.automation.id)?.state, "needs_attention")
  assert.equal(orphan?.routines.find(({ id }) => id === active.automation.id)?.latestRun?.status, "running")
  assert.equal(orphan?.routines.find(({ id }) => id === paused.automation.id)?.state, "inactive")

  for (const claim of [occurrence(stale, now), {
    ...occurrence(staleListener, now), trigger: "manual" as const, listenerDelivery: true, scheduledFor: null, nonce: "listener-fixture",
  }]) {
    const staleId = normalizeDenTypeId("automation", claim.automation.id)
    // Cover routines left active by removals before offboarding suspended them.
    await db.update(AutomationTable).set({ state: "active", needs_attention_reason: null, next_due_at: new Date(now) })
      .where(eq(AutomationTable.id, staleId))
    await assert.rejects(automationRepository.claim(claim), { message: "automation_owner_inactive" })
    const [suspended] = await db.$primary.select().from(AutomationTable).where(eq(AutomationTable.id, staleId))
    assert.equal(suspended?.state, "needs_attention")
    assert.equal(suspended?.needs_attention_reason?.code, "owner_membership_lost")
    assert.equal(suspended?.next_due_at, null)
    assert.deepEqual(await db.$primary.select().from(AutomationRunTable).where(eq(AutomationRunTable.automation_id, staleId)), [])
  }

  const manual = await asSam("POST", `${memberAgent}/run`, { routineId: active.automation.id })
  assert.equal(manual.status, 202, summary(manual))
  assert.equal(field(manual.body, "run", "status"), "queued")
  assert.equal(field(manual.body, "routine", "automation", "state"), "needs_attention")
  const transferred = await asLee("POST", `${adminAgent}/transfer`, { memberId: sam.memberId })
  assert.equal(transferred.status, 200, summary(transferred))
  const moved = personalAgentAdminItemSchema.parse(transferred.body)
  assert.equal(moved.owner.name, sam.name)
  assert.equal(moved.routines.find(({ id }) => id === paused.automation.id)?.state, "inactive")
  const edited = await asSam("PATCH", `/v1/automations/${active.automation.id}`, { instructions: "Summarize open updates." })
  assert.equal(edited.status, 200, summary(edited))
  const suspendedAfterEdit = automationDetailSchema.parse(edited.body).automation
  assert.equal(suspendedAfterEdit.needsAttentionReason?.code, "owner_membership_lost")
  assert.equal(suspendedAfterEdit.nextDueAt, null)
  const reactivated = await asSam("POST", `/v1/automations/${active.automation.id}/activate`)
  assert.equal(reactivated.status, 200, summary(reactivated))
  const resumed = automationDetailSchema.parse(reactivated.body).automation
  assert.equal(resumed.state, "active")
  assert.equal(resumed.needsAttentionReason, null)
  assert.ok(resumed.nextDueAt !== null && resumed.nextDueAt > now)
})

test("transfer preserves schedule attention for a departed owner and permits manual runs", async (t) => {
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  assert.equal((await den.setFeature(orgId, "eventListeners", true)).status, 200)
  const departing = await den.newMember(dana, orgId, "Former routine owner")
  await grantGatewayModels(den, dana, orgId, [departing, sam])
  const asDeparting = den.as(departing, orgId)
  const created = await asDeparting("POST", "/v1/personal-agents", { name: "Routine handover", brief: "Summarize updates." })
  assert.equal(created.status, 201, summary(created))
  const { agent: { id } } = personalAgentDetailSchema.parse(created.body)
  const path = `/v1/personal-agents/${id}`
  const routine = await asDeparting("POST", `${path}/routines`, {
    name: "Daily handover", instructions: "Summarize updates.", schedule: { kind: "daily", hour: 8, minute: 0, timezone: "UTC" },
  })
  assert.equal(routine.status, 201, summary(routine))
  const { automation } = automationDetailSchema.parse(routine.body)
  assert.equal(automation.state, "active")
  assert.notEqual(automation.nextDueAt, null)

  const deleted = await den.asPlatformAdmin("DELETE", `/v1/admin/users/${departing.userId}`)
  assert.equal(deleted.status, 200, summary(deleted))
  const transfer = await asLee("POST", `${agents}/${id}/transfer`, { memberId: sam.memberId })
  assert.equal(transfer.status, 200, summary(transfer))
  const item = personalAgentAdminItemSchema.parse(transfer.body)
  assert.equal(item.owner.memberId, sam.memberId)
  assert.equal(item.routines[0]?.state, "needs_attention")
  assert.equal(item.routines[0]?.nextDueAt, null)
  assert.equal(item.routines[0]?.latestRun, null)

  const manual = await asSam("POST", `${path}/run`, { routineId: automation.id })
  assert.equal(manual.status, 202, summary(manual))
  assert.equal(field(manual.body, "run", "status"), "queued")
  assert.equal(field(manual.body, "routine", "automation", "needsAttentionReason", "code"), "owner_membership_lost")
  assert.equal(field(manual.body, "routine", "automation", "nextDueAt"), null)

  const listener = await asSam("POST", "/v1/listeners", {
    name: "handover-listener", provider: "custom", event: "test", target: { automationId: automation.id },
  })
  assert.equal(listener.status, 201, summary(listener))
  const listenerId = text(field(listener.body, "listener", "id"), "listener id")
  const { dispatchListenerDelivery } = await import("../../src/listeners/worker.js")
  const { db } = await import("../../src/db.js")
  const { ListenerDeliveryTable } = await import("@openwork-ee/den-db/schema")
  const { eq } = await import("@openwork-ee/den-db/drizzle")
  const { normalizeDenTypeId } = await import("@openwork-ee/utils/typeid")
  const deliveries = () => db.$primary.select().from(ListenerDeliveryTable)
    .where(eq(ListenerDeliveryTable.listener_id, normalizeDenTypeId("listener", listenerId)))
  const deliver = async () => {
    const sent = await asSam("POST", `/v1/listeners/${listenerId}/test`, {})
    assert.equal(field(sent.body, "result"), "queued", summary(sent))
    assert.equal(await dispatchListenerDelivery(), true)
  }
  await deliver()
  const [skipped] = await deliveries()
  assert.equal(skipped?.status, "skipped")
  assert.equal(skipped?.error, "target_inactive")
  assert.equal(skipped?.run_id, null)

  const deactivate = () => asSam("POST", `/v1/automations/${automation.id}/deactivate`)
  const stillSuspended = await deactivate()
  assert.equal(stillSuspended.status, 200, summary(stillSuspended))
  assert.equal(automationDetailSchema.parse(stillSuspended.body).automation.needsAttentionReason?.code, "owner_membership_lost")
  const activated = await asSam("POST", `/v1/automations/${automation.id}/activate`)
  assert.equal(activated.status, 200, summary(activated))

  const { automationRepository } = await import("../../src/automations/repository.js")
  const ownershipChanged = new Error("automation_ownership_changed")
  const claimRace = t.mock.method(automationRepository, "claim", async () => { throw ownershipChanged })
  try {
    const conflict = await asSam("POST", `${path}/run`, { routineId: automation.id })
    assert.equal(conflict.status, 409, summary(conflict))
    assert.equal(field(conflict.body, "error"), ownershipChanged.message)
    await deliver()
    const retried = (await deliveries()).find((delivery) => delivery.status === "pending")
    assert.equal(retried?.error, ownershipChanged.message)
    assert.ok(retried?.payload)
    assert.equal(retried.run_id, null)
  } finally {
    claimRace.mock.restore()
  }

  const paused = await deactivate()
  assert.equal(paused.status, 200, summary(paused))
  await deliver()
  const delivered = (await deliveries()).find((delivery) => delivery.status === "delivered")
  assert.ok(delivered?.run_id)
  const detail = await asSam("GET", `/v1/automations/${automation.id}`)
  assert.equal(automationDetailSchema.parse(detail.body).automation.state, "inactive")
})
