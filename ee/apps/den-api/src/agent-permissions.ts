import { and, asc, count, eq, inArray, or } from "@openwork-ee/den-db/drizzle"
import { AgentPermissionPolicyTable, AgentPermissionSettingTable, TeamMemberTable, TeamTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import {
  AGENT_PERMISSION_EVERYONE,
  agentPermissionDefinitions,
  normalizeAgentPermissionSetting,
  resolveAgentPermissionRules,
  type AgentPermissionKey,
  type AgentPermissionRule,
  type AgentPermissionSettings,
} from "@openwork/types/den/agent-permissions"
import { normalizePrivateValueRules, privateValueLayersSchema, privateValueLegacyRules, type PrivateValueLayers, type PrivateValueRule } from "@openwork/types/den/private-value-layers"
import { db } from "./db.js"
import { listTeamsForMember } from "./member-teams.js"
import { requestRead } from "./request-reads.js"

type OrganizationId = DenTypeId<"organization">
type TeamId = DenTypeId<"team">
type MemberId = DenTypeId<"member">
type PolicyId = DenTypeId<"agentPermissionPolicy">
type Database = typeof db | Parameters<Parameters<typeof db["transaction"]>[0]>[0]

const EVERYONE_SCOPE = "everyone"

export type AgentPermissionPolicyRecord = {
  teamId: TeamId | null
  settings: AgentPermissionSettings
  privateValueRules: PrivateValueRule[]
  updatedAt: Date | null
}

export type AgentPermissionPolicyState = {
  policyId: PolicyId | null
  settings: AgentPermissionSettings
  privateValueRules: PrivateValueRule[]
}

type Transaction = Parameters<Parameters<typeof db["transaction"]>[0]>[0]

export type AgentPermissionPolicyChange = (
  tx: Transaction,
  change: { before: AgentPermissionPolicyState; after: AgentPermissionPolicyState },
) => Promise<unknown>

export type AgentPermissionTeamPolicyRecord = AgentPermissionPolicyRecord & {
  teamId: TeamId
  teamName: string
  memberCount: number
}

function jsonList(value: unknown): unknown {
  if (typeof value !== "string") return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function storedPrivateValueRules(value: unknown) {
  return normalizePrivateValueRules(jsonList(value))
}

function policyColumns(includeRules: boolean) {
  return {
    id: AgentPermissionPolicyTable.id, teamId: AgentPermissionPolicyTable.teamId, scopeKey: AgentPermissionPolicyTable.scopeKey,
    ...(includeRules ? { privateValueRules: AgentPermissionPolicyTable.privateValueRules } : {}),
  }
}

async function readSettings(database: Pick<Database, "select">, policyIds: PolicyId[]): Promise<Map<PolicyId, AgentPermissionSettings>> {
  const settings = new Map<PolicyId, AgentPermissionSettings>()
  if (policyIds.length === 0) return settings
  const rows = await database
    .select()
    .from(AgentPermissionSettingTable)
    .where(inArray(AgentPermissionSettingTable.policyId, policyIds))
  for (const row of rows) {
    const definition = agentPermissionDefinitions.find((entry) => entry.key === row.permissionKey)
    if (!definition) continue
    const setting = normalizeAgentPermissionSetting(definition, {
      decision: row.decision,
      allow: jsonList(row.allowPatterns),
      block: jsonList(row.blockPatterns),
    })
    if (!setting) continue
    const policySettings = settings.get(row.policyId) ?? {}
    policySettings[definition.key] = setting
    settings.set(row.policyId, policySettings)
  }
  return settings
}

async function teamMemberCounts(teamIds: TeamId[]): Promise<Map<TeamId, number>> {
  if (teamIds.length === 0) return new Map()
  const rows = await db
    .select({ teamId: TeamMemberTable.teamId, members: count(TeamMemberTable.orgMembershipId) })
    .from(TeamMemberTable)
    .where(inArray(TeamMemberTable.teamId, teamIds))
    .groupBy(TeamMemberTable.teamId)
  return new Map(rows.map((row) => [row.teamId, Number(row.members)]))
}

export async function listAgentPermissionPolicies(organizationId: OrganizationId, includeRules: boolean): Promise<{
  everyone: AgentPermissionPolicyRecord
  teams: AgentPermissionTeamPolicyRecord[]
}> {
  const database = includeRules ? db.$primary : db
  const [policies, teams] = await Promise.all([
    database.select({ ...policyColumns(includeRules), updatedAt: AgentPermissionPolicyTable.updatedAt }).from(AgentPermissionPolicyTable).where(eq(AgentPermissionPolicyTable.organizationId, organizationId)),
    database
      .select({ id: TeamTable.id, name: TeamTable.name })
      .from(TeamTable)
      .where(eq(TeamTable.organizationId, organizationId))
      .orderBy(asc(TeamTable.name)),
  ])
  const [settings, memberCounts] = await Promise.all([
    readSettings(database, policies.map((policy) => policy.id)),
    teamMemberCounts(teams.map((team) => team.id)),
  ])
  const everyone = policies.find((policy) => policy.scopeKey === EVERYONE_SCOPE)
  const byTeam = new Map(policies.flatMap((policy) => policy.teamId ? [[policy.teamId, policy] as const] : []))
  return {
    everyone: {
      teamId: null,
      settings: everyone ? settings.get(everyone.id) ?? {} : {},
      privateValueRules: storedPrivateValueRules(everyone?.privateValueRules),
      updatedAt: everyone?.updatedAt ?? null,
    },
    teams: teams.map((team) => {
      const policy = byTeam.get(team.id)
      return {
        teamId: team.id,
        teamName: team.name,
        memberCount: memberCounts.get(team.id) ?? 0,
        settings: policy ? settings.get(policy.id) ?? {} : {},
        privateValueRules: storedPrivateValueRules(policy?.privateValueRules),
        updatedAt: policy?.updatedAt ?? null,
      }
    }),
  }
}

export async function findOrganizationTeam(organizationId: OrganizationId, teamId: TeamId) {
  const [team] = await db
    .select({ id: TeamTable.id, name: TeamTable.name })
    .from(TeamTable)
    .where(and(eq(TeamTable.organizationId, organizationId), eq(TeamTable.id, teamId)))
    .limit(1)
  if (!team) return null
  return { ...team, memberCount: (await teamMemberCounts([team.id])).get(team.id) ?? 0 }
}

export async function saveAgentPermissionPolicy(input: {
  organizationId: OrganizationId
  teamId: TeamId | null
  settings: AgentPermissionSettings
  preserveKeys?: readonly AgentPermissionKey[]
  privateValueRules?: PrivateValueRule[]
  preserveRules: boolean
  updatedByOrgMemberId: MemberId
  onChange?: AgentPermissionPolicyChange
}): Promise<Omit<AgentPermissionPolicyRecord, "teamId">> {
  const scopeKey = input.teamId ?? EVERYONE_SCOPE
  const now = new Date()
  return db.transaction(async (tx) => {
    const scope = and(
      eq(AgentPermissionPolicyTable.organizationId, input.organizationId),
      eq(AgentPermissionPolicyTable.scopeKey, scopeKey),
    )
    const [existing] = await tx.select({ id: AgentPermissionPolicyTable.id, privateValueRules: AgentPermissionPolicyTable.privateValueRules }).from(AgentPermissionPolicyTable).where(scope).limit(1).for("update")
    const previousRules = jsonList(existing?.privateValueRules ?? [])
    const before: AgentPermissionPolicyState = {
      policyId: existing?.id ?? null,
      settings: existing ? (await readSettings(tx, [existing.id])).get(existing.id) ?? {} : {},
      privateValueRules: normalizePrivateValueRules(previousRules),
    }
    const privateValueRules = input.preserveRules ? before.privateValueRules : normalizePrivateValueRules(input.privateValueRules)
    const hasRules = input.preserveRules ? !(Array.isArray(previousRules) && previousRules.length === 0) : privateValueRules.length > 0
    const settings: AgentPermissionSettings = {}
    const entries = agentPermissionDefinitions.flatMap((definition) => {
      const value = input.preserveKeys?.includes(definition.key) ? before.settings[definition.key] : input.settings[definition.key]
      const setting = normalizeAgentPermissionSetting(definition, value)
      if (setting) settings[definition.key] = setting
      return setting ? [{ key: definition.key, setting }] : []
    })
    if (existing) {
      await tx.delete(AgentPermissionSettingTable).where(eq(AgentPermissionSettingTable.policyId, existing.id))
    }
    if (entries.length === 0 && !hasRules) {
      if (existing) await tx.delete(AgentPermissionPolicyTable).where(eq(AgentPermissionPolicyTable.id, existing.id))
      await input.onChange?.(tx, { before, after: { policyId: null, settings, privateValueRules } })
      return { settings, privateValueRules, updatedAt: null }
    }
    const policyId = existing?.id ?? createDenTypeId("agentPermissionPolicy")
    if (existing) {
      await tx
        .update(AgentPermissionPolicyTable)
        .set({ updatedByOrgMemberId: input.updatedByOrgMemberId, updatedAt: now, ...(input.preserveRules ? {} : { privateValueRules: hasRules ? privateValueRules : null }) })
        .where(eq(AgentPermissionPolicyTable.id, existing.id))
    } else {
      await tx.insert(AgentPermissionPolicyTable).values({
        id: policyId,
        organizationId: input.organizationId,
        teamId: input.teamId,
        scopeKey,
        privateValueRules: hasRules ? privateValueRules : null,
        updatedByOrgMemberId: input.updatedByOrgMemberId,
        createdAt: now,
        updatedAt: now,
      })
    }
    if (entries.length) await tx.insert(AgentPermissionSettingTable).values(entries.map(({ key, setting }) => ({
      id: createDenTypeId("agentPermissionSetting"),
      organizationId: input.organizationId,
      policyId,
      permissionKey: key,
      decision: setting.decision ?? null,
      allowPatterns: setting.allow ?? [],
      blockPatterns: setting.block ?? [],
      updatedAt: now,
    })))
    await input.onChange?.(tx, { before, after: { policyId, settings, privateValueRules } })
    return { settings, privateValueRules, updatedAt: now }
  })
}

export async function deleteTeamAgentPermissionPolicy(database: Database, teamId: TeamId): Promise<void> {
  const policies = await database
    .select({ id: AgentPermissionPolicyTable.id })
    .from(AgentPermissionPolicyTable)
    .where(eq(AgentPermissionPolicyTable.teamId, teamId))
  if (policies.length === 0) return
  const ids = policies.map((policy) => policy.id)
  await database.delete(AgentPermissionSettingTable).where(inArray(AgentPermissionSettingTable.policyId, ids))
  await database.delete(AgentPermissionPolicyTable).where(inArray(AgentPermissionPolicyTable.id, ids))
}

export async function deleteOrganizationAgentPermissions(database: Database, organizationId: OrganizationId): Promise<void> {
  await database.delete(AgentPermissionSettingTable).where(eq(AgentPermissionSettingTable.organizationId, organizationId))
  await database.delete(AgentPermissionPolicyTable).where(eq(AgentPermissionPolicyTable.organizationId, organizationId))
}

type MemberPolicyInput = {
  includePrivateValueRules?: boolean
  organizationId: OrganizationId
  orgMemberId: MemberId
  teams?: readonly { id: TeamId; name: string }[]
}

async function readMemberPolicies(input: MemberPolicyInput) {
  const memberTeams = input.teams ?? await listTeamsForMember({
    organizationId: input.organizationId,
    memberId: input.orgMemberId,
  })
  const teams = [...memberTeams].sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
  const teamIds = teams.map((team) => team.id)
  const includeRules = input.includePrivateValueRules === true
  const database = includeRules ? db.$primary : db
  const policies = await requestRead(`member-agent-policies:${input.organizationId}:${input.orgMemberId}:${includeRules}:${teamIds.join(",")}`, () => database
    .select(policyColumns(includeRules))
    .from(AgentPermissionPolicyTable)
    .where(and(
      eq(AgentPermissionPolicyTable.organizationId, input.organizationId),
      teamIds.length > 0
        ? or(eq(AgentPermissionPolicyTable.scopeKey, EVERYONE_SCOPE), inArray(AgentPermissionPolicyTable.teamId, teamIds))
        : eq(AgentPermissionPolicyTable.scopeKey, EVERYONE_SCOPE),
    )))
  const everyone = policies.find((policy) => policy.scopeKey === EVERYONE_SCOPE)
  const byTeam = new Map(policies.flatMap((policy) => policy.teamId ? [[policy.teamId, policy] as const] : []))
  return { policies, everyone, teams: teams.map((team) => ({ ...team, policy: byTeam.get(team.id) })) }
}

export async function readPrivateValueLayersForMember(input: MemberPolicyInput & { organization: string }): Promise<PrivateValueLayers> {
  const { everyone, teams } = await readMemberPolicies({ ...input, includePrivateValueRules: true })
  const layers = privateValueLayersSchema.safeParse({
    version: 1,
    organization: input.organization,
    everyone: jsonList(everyone?.privateValueRules ?? []),
    teams: teams.map(({ name, policy }) => ({ name, rules: jsonList(policy?.privateValueRules ?? []) })),
  })
  if (!layers.success) throw new Error("Invalid stored private-value policy.")
  return layers.data
}

export function withLegacyPrivateValueRules(rules: AgentPermissionRule[], layers: PrivateValueLayers): AgentPermissionRule[] {
  const projected = privateValueLegacyRules(layers)
  if (!projected.length) return rules
  const maximum = 2_000
  if (rules.length + projected.length > maximum) {
    const deny = { resource: "*", effect: "deny", source: "Private value rules require an updated OpenWork app" } as const
    const base = rules.length <= maximum - 2 ? rules : rules.filter(({ action }) => action !== "private_value_fill" && action !== "private_value_run")
    if (base.length > maximum - 2) throw new Error("Too many agent permission rules for this desktop.")
    return [...base, { ...deny, action: "private_value_fill" }, { ...deny, action: "private_value_run" }]
  }
  const actions = new Set<AgentPermissionRule["action"]>(projected.map(({ action }) => action))
  const other: AgentPermissionRule[] = []
  const existingBounds: AgentPermissionRule[] = []
  for (const rule of rules) {
    if (rule.action !== "private_value_fill" && rule.action !== "private_value_run" && rule.action !== "private_value_command") other.push(rule)
    else if (rule.action !== "private_value_command" && rule.effect === "allow" && actions.has(rule.action)) existingBounds.push({ ...rule, effect: "ask" })
    else existingBounds.push(rule)
  }
  return [...other, ...projected.filter(({ effect }) => effect === "ask"), ...existingBounds, ...projected.filter(({ effect }) => effect === "deny")]
}

export async function readAgentPermissionRulesForMember(input: MemberPolicyInput): Promise<AgentPermissionRule[]> {
  const { policies, everyone, teams } = await readMemberPolicies(input)
  if (policies.length === 0) return []
  const settings = await readSettings(input.includePrivateValueRules ? db.$primary : db, policies.map((policy) => policy.id))
  return resolveAgentPermissionRules({
    everyone: everyone ? { source: AGENT_PERMISSION_EVERYONE, settings: settings.get(everyone.id) ?? {} } : null,
    teams: teams.map(({ name, policy }) => ({ source: name, settings: policy ? settings.get(policy.id) ?? {} : {} })),
  })
}
