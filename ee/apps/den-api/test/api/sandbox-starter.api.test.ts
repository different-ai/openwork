import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { FeatureChangeTable, MemberTable, OrganizationFeatureTable, PersonalAgentTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { gatewayUsageLimitPolicySchema } from "@openwork/types/den/gateway-usage-limits"
import { personalAgentAdminListSchema, personalAgentListSchema } from "@openwork/types/den/personal-agents"
import { sandboxCreatedSchema, sandboxListSchema, type SandboxCreateInput } from "@openwork/types/den/sandbox-organizations"
import { z } from "zod"
import { gatewayFixtureEnv } from "./gateway-fixture.js"
import { bootDen, field, summary, text, type Call } from "./harness.js"

const den = await bootDen({ env: {
  ...gatewayFixtureEnv,
  DEN_DEPLOYMENT: "cloud",
  DEN_SANDBOX_GATEWAY_API_KEY: "",
  OPENROUTER_MANAGEMENT_API_KEY: "",
  DEN_FEATURE_PERSONAL_AGENTS: "",
  DEN_FEATURE_TOOL_PERMISSIONS: "",
} })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { env } = await import("../../src/env.js")
const { dbQueryCounter } = await import("../../src/observability/db-query-count.js")
const { appLogger } = await import("../../src/observability/logger.js")
const { enableSandboxDemoFeatures, seedSandboxStarterData } = await import("../../src/sandbox-starter.js")

const sandboxPath = "/v1/admin/sandbox-orgs"
const ownerAgentsPath = "/v1/personal-agents"
const adminAgentsPath = "/v1/org/personal-agents"
const toolPermissionsPath = "/v1/org/tool-permissions"
const teamNames = ["Engineering", "Operations", "Reviewers"]
const demoFeatures = ["personalAgents", "toolPermissions"]
const input = { connectorBaseUrl: null, days: 2, memberLimit: 5, allowedEmailDomains: [] }
const teamsSchema = z.array(z.object({ id: z.string(), name: z.string(), memberIds: z.array(z.string()) }))
const policiesSchema = z.object({ policies: z.array(gatewayUsageLimitPolicySchema) })

async function status(pending: Promise<Call>, expected = 200) {
  const call = await pending
  assert.equal(call.status, expected, summary(call))
  return call.body
}

const profile = await status(den.asPlatformAdmin("GET", "/v1/me"))
const creator = {
  userId: normalizeDenTypeId("user", text(field(profile, "user", "id"), "platform admin user id")),
  email: text(field(profile, "user", "email"), "platform admin email"),
  name: text(field(profile, "user", "name"), "platform admin display name"),
  token: text(field(profile, "session", "token"), "platform admin session token"),
  cookie: "",
}

async function createSandbox(name: string, choices: Pick<SandboxCreateInput, "demoFeatures" | "starterData"> = {}) {
  const created = await status(den.asPlatformAdmin("POST", sandboxPath, { ...input, ...choices, name }))
  const { sandbox } = sandboxCreatedSchema.parse(created)
  const organizationId = normalizeDenTypeId("organization", sandbox.organizationId)
  const request = den.as(creator, organizationId)
  const org = await status(request("GET", "/v1/org"))
  const ownerMemberId = normalizeDenTypeId("member", text(field(org, "currentMember", "id"), "creator membership id"))
  assert.equal(field(org, "organization", "owner", "userId"), creator.userId)
  return {
    sandbox, organizationId, ownerMemberId, request,
    teams: async () => teamsSchema.parse(field(await status(request("GET", "/v1/org")), "teams")).sort((a, b) => a.name.localeCompare(b.name)),
    policies: async () => policiesSchema.parse(await status(request("GET", "/v1/gateway/usage-limit-policies"))).policies,
    ownerAgents: async () => personalAgentListSchema.parse(await status(request("GET", ownerAgentsPath))).items,
    adminAgents: async () => personalAgentAdminListSchema.parse(await status(request("GET", adminAgentsPath))).items,
  }
}

type SandboxFixture = Awaited<ReturnType<typeof createSandbox>>

async function assertStarterTeams(sandbox: SandboxFixture, names = teamNames) {
  const teams = await sandbox.teams()
  assert.deepEqual(teams.map(({ name, memberIds }) => ({ name, memberIds })), names.map((name) => ({ name, memberIds: [] })))
}

async function assertStarterPolicy(sandbox: SandboxFixture) {
  const policies = await sandbox.policies()
  assert.equal(policies.length, 1, "one starter policy")
  const [policy] = policies
  assert.ok(policy)
  assert.equal(policy.name, "Starter weekly limit")
  assert.equal(policy.archivedAt, null)
  assert.equal(policy.hardLimit, false, "the starter limit tracks spending and never refuses a request")
  assert.deepEqual(policy.limits, [{ timeframe: "week", costLimitMicroUsd: 20_000_000 }])
  assert.deepEqual(policy.assignments.map(({ organization, memberId, teamId }) => ({ organization, memberId, teamId })), [
    { organization: true, memberId: null, teamId: null },
  ])
}

async function assertSampleAgent(sandbox: SandboxFixture) {
  const [owned, managed] = await Promise.all([sandbox.ownerAgents(), sandbox.adminAgents()])
  assert.equal(owned.length, 1, "one agent in the owner's list")
  assert.equal(managed.length, 1, "one agent in the organization's list")
  const [item] = owned
  const [adminItem] = managed
  assert.ok(item && adminItem)
  assert.equal(item.agent.name, "Sample agent")
  assert.equal(item.agent.ownerMemberId, sandbox.ownerMemberId)
  assert.notEqual(item.agent.pausedAt, null, "the sample agent is paused")
  assert.equal(item.routineCount, 0)
  assert.deepEqual(adminItem.agent, item.agent)
  assert.equal(adminItem.owner.memberId, sandbox.ownerMemberId)
  assert.deepEqual(adminItem.routines, [])
  return item.agent
}

function featureRows(organizationId: DenTypeId<"organization">) {
  return Promise.all([
    db.$primary.select({ key: OrganizationFeatureTable.feature_key, enabled: OrganizationFeatureTable.enabled, source: OrganizationFeatureTable.source, by: OrganizationFeatureTable.set_by_user_id })
      .from(OrganizationFeatureTable).where(eq(OrganizationFeatureTable.organization_id, organizationId)).orderBy(OrganizationFeatureTable.feature_key),
    db.$primary.select({ key: FeatureChangeTable.feature_key, scope: FeatureChangeTable.scope, action: FeatureChangeTable.action, by: FeatureChangeTable.changed_by_user_id })
      .from(FeatureChangeTable).where(eq(FeatureChangeTable.organization_id, organizationId)).orderBy(FeatureChangeTable.feature_key),
  ])
}

test("cloud sandbox defaults turn on the demo routes and create the starter teams, weekly limit, and paused agent", async () => {
  const sandbox = await createSandbox("Example Sandbox")
  await status(sandbox.request("GET", toolPermissionsPath))
  await assertStarterTeams(sandbox)
  await assertStarterPolicy(sandbox)
  await assertSampleAgent(sandbox)
})

test("demo feature overrides and change history are attributed to the creating platform admin", async () => {
  const { organizationId } = await createSandbox("Example Sandbox Feature History", { starterData: false })
  const [overrides, changes] = await featureRows(organizationId)
  assert.deepEqual(overrides, demoFeatures.map((key) => ({ key, enabled: true, source: "platform", by: creator.userId })))
  assert.deepEqual(changes, demoFeatures.map((key) => ({ key, scope: "organization", action: "on", by: creator.userId })))
})

test("opting out of demo features leaves their routes disabled and omits only the sample agent", async () => {
  const sandbox = await createSandbox("Example Sandbox Without Demo Features", { demoFeatures: false })
  for (const [path, feature] of [[ownerAgentsPath, "personalAgents"], [adminAgentsPath, "personalAgents"], [toolPermissionsPath, "toolPermissions"]]) {
    const body = await status(sandbox.request("GET", path), 404)
    assert.equal(field(body, "error"), "feature_disabled", path)
    assert.equal(field(body, "feature"), feature, path)
  }
  const agents = await db.$primary.select({ id: PersonalAgentTable.id }).from(PersonalAgentTable)
    .where(eq(PersonalAgentTable.organization_id, sandbox.organizationId))
  assert.deepEqual(agents, [])
  assert.deepEqual(await featureRows(sandbox.organizationId), [[], []])
  await assertStarterTeams(sandbox)
  await assertStarterPolicy(sandbox)
})

test("opting out of starter data leaves the demo routes on but creates no teams, policies, or agents", async () => {
  const sandbox = await createSandbox("Example Sandbox Without Starter Data", { starterData: false })
  await status(sandbox.request("GET", toolPermissionsPath))
  assert.deepEqual(await sandbox.teams(), [])
  assert.deepEqual(await sandbox.policies(), [])
  assert.deepEqual(await sandbox.ownerAgents(), [])
  assert.deepEqual(await sandbox.adminAgents(), [])
})

test("seeding an existing starter again preserves teams, policy, assignment, and agent identities", async (t) => {
  const sandbox = await createSandbox("Example Sandbox Reseeded")
  await assertStarterTeams(sandbox)
  await assertStarterPolicy(sandbox)
  await assertSampleAgent(sandbox)
  const before = await Promise.all([sandbox.teams(), sandbox.policies(), sandbox.ownerAgents()])
  const { organizationId, ownerMemberId } = sandbox
  const errors = t.mock.method(appLogger, "error")
  await seedSandboxStarterData({ organizationId, ownerMemberId })
  assert.equal(errors.mock.callCount(), 0, "reseeding does not silently fail")
  const after = await Promise.all([sandbox.teams(), sandbox.policies(), sandbox.ownerAgents()])
  assert.deepEqual(after, before)
})

test("the sandbox create response and admin list count the human owner, not the sponsored agent member", async () => {
  const fixture = await createSandbox("Example Sandbox Human Membership")
  const agent = await assertSampleAgent(fixture)
  const members = await db.$primary.select({ id: MemberTable.id, userId: MemberTable.userId, sponsor: MemberTable.sponsorMemberId })
    .from(MemberTable).where(eq(MemberTable.organizationId, fixture.organizationId))
  assert.deepEqual(members.find(({ id }) => id === agent.memberId), { id: agent.memberId, userId: null, sponsor: fixture.ownerMemberId })
  assert.equal(fixture.sandbox.memberCount, 1, "create response member count")
  const listed = sandboxListSchema.parse(await status(den.asPlatformAdmin("GET", sandboxPath)))
  assert.equal(listed.sandboxes.find(({ id }) => id === fixture.sandbox.id)?.memberCount, 1, "admin list member count")
})

test("a failed starter team insert does not stop sandbox creation or the remaining starter steps", async (t) => {
  const logQuery = dbQueryCounter.logQuery.bind(dbQueryCounter)
  let failures = 0
  t.mock.method(dbQueryCounter, "logQuery", (query: string, params: unknown[]) => {
    if (/^insert into `team` /i.test(query) && params.includes("Operations")) {
      failures += 1
      throw new Error("fixture starter team insert failure")
    }
    return logQuery(query, params)
  })
  const errors = t.mock.method(appLogger, "error")
  const sandbox = await createSandbox("Example Sandbox With Failed Team Insert")
  assert.equal(failures, 1, "the Operations team insert was attempted and failed")
  assert.deepEqual(errors.mock.calls.filter(({ arguments: [message] }) => message === "sandbox starter step failed").map((call) => call.arguments), [
    ["sandbox starter step failed", { organization_id: sandbox.organizationId, step: "teams", error: "fixture starter team insert failure" }],
  ])
  await assertStarterTeams(sandbox, ["Engineering", "Reviewers"])
  await assertStarterPolicy(sandbox)
  await assertSampleAgent(sandbox)
})

test("the demo feature enabler is a no-op in self-hosted mode", async () => {
  const { organizationId } = await createSandbox("Example Sandbox Self-Hosted Demo Check", { demoFeatures: false, starterData: false })
  // The harness caches the app and its database in module singletons. Switch just the deployment setting used by the enabler.
  const deployment = env.features.deployment
  env.features.deployment = "self_hosted"
  try {
    assert.deepEqual(await enableSandboxDemoFeatures({ organizationId, actorUserId: creator.userId }), [])
    assert.deepEqual(await featureRows(organizationId), [[], []])
  } finally {
    env.features.deployment = deployment
  }
})

test("two starter seeds at the same time leave one active limit, three teams and one agent", async (t) => {
  const sandbox = await createSandbox("Example Sandbox Seeded Twice At Once", { starterData: false })
  const { organizationId, ownerMemberId } = sandbox
  const errors = t.mock.method(appLogger, "error")
  await Promise.all([seedSandboxStarterData({ organizationId, ownerMemberId }), seedSandboxStarterData({ organizationId, ownerMemberId })])
  assert.deepEqual(errors.mock.calls.map((call) => call.arguments), [], "neither seed logged a failed step")
  await assertStarterTeams(sandbox)
  const active = (await sandbox.policies()).filter((policy) => policy.name === "Starter weekly limit" && policy.archivedAt === null)
  assert.equal(active.length, 1, "one active starter limit")
  assert.deepEqual(active[0]?.assignments.map(({ organization }) => organization), [true])
  await assertSampleAgent(sandbox)
  await seedSandboxStarterData({ organizationId, ownerMemberId })
  assert.deepEqual((await sandbox.policies()).filter((policy) => policy.archivedAt === null).map(({ id }) => id), [active[0]?.id])
})

test("seeding again leaves a sample agent the owner resumed running", async () => {
  const sandbox = await createSandbox("Example Sandbox With Resumed Agent")
  const agent = await assertSampleAgent(sandbox)
  await status(sandbox.request("POST", `${adminAgentsPath}/${agent.id}/resume`))
  const { organizationId, ownerMemberId } = sandbox
  assert.deepEqual(await seedSandboxStarterData({ organizationId, ownerMemberId }), { teams: 3, spendLimit: true, sampleAgent: true })
  const [item] = await sandbox.ownerAgents()
  assert.equal(item?.agent.id, agent.id)
  assert.equal(item?.agent.pausedAt, null, "the resumed sample agent was not paused again")
})

test("a sandbox address with a query or a fragment is refused before anything is created", async () => {
  for (const connectorBaseUrl of ["https://workplace.example.com/apps?demo=1", "https://workplace.example.com/apps#section"]) {
    const refused = await status(den.asPlatformAdmin("POST", sandboxPath, { ...input, connectorBaseUrl, name: "Example Sandbox Refused" }), 400)
    assert.equal(field(refused, "error"), "invalid_request")
  }
  const listed = sandboxListSchema.parse(await status(den.asPlatformAdmin("GET", sandboxPath)))
  assert.equal(listed.sandboxes.some(({ name }) => name === "Example Sandbox Refused"), false)
})
