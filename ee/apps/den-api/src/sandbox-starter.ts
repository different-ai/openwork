import { and, eq } from "@openwork-ee/den-db/drizzle"
import { createGatewayUsageLimits, type GatewayUsageScope } from "@openwork-ee/den-db/gateway-usage-limits"
import { TeamTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { featureAvailableOn, type FeatureKey } from "@openwork/features"
import { gatewayUsagePolicyWriteSchema } from "@openwork/types/den/gateway-usage-limits"
import { db } from "./db.js"
import { env } from "./env.js"
import { organizationFeatureEnabled, updateOrganizationFeatureOverrides } from "./features.js"
import { appLogger } from "./observability/logger.js"
import { changeAdminPersonalAgent } from "./personal-agents/admin.js"
import { personalAgentService } from "./personal-agents/service.js"

export const SANDBOX_DEMO_FEATURES: readonly FeatureKey[] = ["personalAgents", "toolPermissions"]
export const SANDBOX_STARTER_TEAMS: readonly string[] = ["Engineering", "Operations", "Reviewers"]
export const SANDBOX_STARTER_WEEKLY_LIMIT_USD: number = 20
export const SANDBOX_STARTER_LIMIT_NAME: string = "Starter weekly limit"
export const SANDBOX_STARTER_AGENT_NAME: string = "Sample agent"

export async function enableSandboxDemoFeatures(input: {
  organizationId: DenTypeId<"organization">
  actorUserId: DenTypeId<"user">
}): Promise<FeatureKey[]> {
  const keys = SANDBOX_DEMO_FEATURES.filter((key) => featureAvailableOn(key, env.features.deployment))
  if (keys.length === 0) return keys

  const changes: Partial<Record<FeatureKey, true>> = {}
  for (const key of keys) changes[key] = true
  await updateOrganizationFeatureOverrides({
    organizationId: input.organizationId,
    changes,
    source: "platform",
    setByUserId: input.actorUserId,
  })
  return keys
}

async function ensureStarterTeam(organizationId: DenTypeId<"organization">, name: string) {
  const [existing] = await db.$primary.select({ id: TeamTable.id }).from(TeamTable)
    .where(and(eq(TeamTable.organizationId, organizationId), eq(TeamTable.name, name)))
    .limit(1)
  if (!existing) await db.insert(TeamTable).values({ id: createDenTypeId("team"), organizationId, name })
  return true
}

async function ensureStarterSpendLimit(scope: GatewayUsageScope) {
  const service = createGatewayUsageLimits(db)
  const { policies } = await service.listPolicies(scope)
  const existing = policies.find((policy) => policy.name === SANDBOX_STARTER_LIMIT_NAME)
  const policy = existing ?? await service.savePolicy(scope, gatewayUsagePolicyWriteSchema.parse({
    name: SANDBOX_STARTER_LIMIT_NAME,
    hardLimit: false,
    limits: [{ timeframe: "week", costUsd: String(SANDBOX_STARTER_WEEKLY_LIMIT_USD) }],
  }))
  const activePolicy = policy.archivedAt ? await service.restorePolicy(scope, policy.id, policy.revision) : policy
  if (!activePolicy.assignments.some((assignment) => assignment.organization)) {
    await service.assign(scope, activePolicy.id, { organization: true })
  }
  return true
}

async function ensureStarterAgent(scope: GatewayUsageScope) {
  const { organizationId, memberId } = scope
  if (!await organizationFeatureEnabled(organizationId, "personalAgents", { database: db.$primary })) return false

  const { agent } = await personalAgentService.create({ organizationId, ownerMemberId: memberId }, {
    name: SANDBOX_STARTER_AGENT_NAME,
    brief: "Summarize the week's open tasks. Highlight upcoming deadlines and note any blockers.",
    idempotencyKey: "sandbox-starter-sample-agent",
  })
  if (agent.state === "archived") return false
  if (agent.pausedAt !== null) return true
  return Boolean(await changeAdminPersonalAgent(scope, agent.id, { kind: "pause" }))
}

export async function seedSandboxStarterData(input: {
  organizationId: DenTypeId<"organization">
  ownerMemberId: DenTypeId<"member">
}): Promise<{ teams: number; spendLimit: boolean; sampleAgent: boolean }> {
  const { organizationId, ownerMemberId: memberId } = input
  const scope = { organizationId, memberId }
  async function runStep(step: "teams" | "spendLimit" | "sampleAgent", run: () => Promise<boolean>) {
    try {
      return await run()
    } catch (error) {
      appLogger.error("sandbox starter step failed", { organization_id: organizationId, step, error: error instanceof Error ? error.message : "unknown" })
      return false
    }
  }

  let teams = 0
  for (const name of SANDBOX_STARTER_TEAMS) {
    if (await runStep("teams", () => ensureStarterTeam(organizationId, name))) teams += 1
  }
  const spendLimit = await runStep("spendLimit", () => ensureStarterSpendLimit(scope))
  const sampleAgent = await runStep("sampleAgent", () => ensureStarterAgent(scope))
  return { teams, spendLimit, sampleAgent }
}
