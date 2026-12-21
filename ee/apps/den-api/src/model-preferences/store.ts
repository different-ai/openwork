import { and, eq, inArray, isNotNull, isNull } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, MemberTable, OrganizationTable, TeamMemberTable, TeamTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { readOrganizationMetadata } from "@openwork/types/den/managed-models-policy"
import {
  applyPreferences,
  preferenceChangeSchema,
  preferenceRuleSchema,
  type PreferenceChange,
  type PreferenceChoice,
  type PreferenceMember,
  type PreferenceRule,
} from "@openwork/types/den/model-preferences"
import { cache } from "../cache.js"
import { db } from "../db.js"
import { organizationFeatureEnabled } from "../features.js"

export type PreferenceActor = { organizationId: string; userId: string; memberId?: string }

const metadataKey = "experienceModelPreferences"
const rulesSchema = preferenceRuleSchema.array()

function normalizeRules(value: unknown): PreferenceRule[] {
  const scopes = new Set<string>()
  return rulesSchema.parse(value).map((rule) => {
    const teamId = rule.teamId === null ? null : normalizeDenTypeId("team", rule.teamId)
    const scope = `${rule.experience}:${teamId ?? "everyone"}`
    if (scopes.has(scope)) throw new Error("duplicate_preference_scope")
    scopes.add(scope)
    const models = rule.models.map((choice) => ({
      ...choice,
      providerId: normalizeDenTypeId("inferenceProvider", choice.providerId),
    }))
    return { ...rule, teamId, models }
  })
}

function storedPreferences(value: unknown) {
  try {
    const metadata = readOrganizationMetadata(value)
    const rules = Object.hasOwn(metadata, metadataKey) ? normalizeRules(metadata[metadataKey]) : []
    return { metadata, rules }
  } catch (cause) {
    throw new Error("model_preferences_unavailable", { cause })
  }
}

export async function preferencesEnabled(actor: PreferenceActor): Promise<boolean> {
  return organizationFeatureEnabled(normalizeDenTypeId("organization", actor.organizationId), "experienceModelPreferences", {
    userId: normalizeDenTypeId("user", actor.userId),
  })
}

export async function readRules(organizationId: string): Promise<PreferenceRule[]> {
  const id = normalizeDenTypeId("organization", organizationId)
  const [organization] = await db.$primary.select({ metadata: OrganizationTable.metadata })
    .from(OrganizationTable).where(eq(OrganizationTable.id, id)).limit(1)
  if (!organization) throw new Error("organization_not_found")
  return storedPreferences(organization.metadata).rules
}

export async function saveRules(organizationId: string, change: PreferenceChange, models: PreferenceChoice[]): Promise<void> {
  const id = normalizeDenTypeId("organization", organizationId)
  const input = preferenceChangeSchema.parse(change)
  let teamIds: DenTypeId<"team">[]
  try {
    teamIds = [...new Set(input.teamIds.map((teamId) => normalizeDenTypeId("team", teamId)))].sort()
  } catch {
    throw new Error("team_not_found")
  }

  await db.transaction(async (tx) => {
    const [organization] = await tx.select({ metadata: OrganizationTable.metadata })
      .from(OrganizationTable).where(eq(OrganizationTable.id, id)).limit(1).for("update")
    if (!organization) throw new Error("organization_not_found")
    const { metadata, rules } = storedPreferences(organization.metadata)

    if (teamIds.length) {
      const teams = await tx.select({ id: TeamTable.id }).from(TeamTable)
        .where(and(eq(TeamTable.organizationId, id), inArray(TeamTable.id, teamIds)))
        .orderBy(TeamTable.id).for("share")
      if (teams.length !== teamIds.length) throw new Error("team_not_found")
    }

    const next = normalizeRules(applyPreferences(rules, { ...input, teamIds }, models))
    await tx.update(OrganizationTable).set({ metadata: { ...metadata, [metadataKey]: next } }).where(eq(OrganizationTable.id, id))
  })
  await cache.inventory.bump([id])
}

async function findMembers(
  organizationId: DenTypeId<"organization">,
  filter: { memberId?: DenTypeId<"member">; userId?: DenTypeId<"user"> },
): Promise<PreferenceMember[]> {
  const rows = await db.$primary.select({
    memberId: MemberTable.id,
    userId: AuthUserTable.id,
    email: AuthUserTable.email,
    team: { id: TeamTable.id, name: TeamTable.name },
  }).from(MemberTable)
    .innerJoin(OrganizationTable, eq(OrganizationTable.id, MemberTable.organizationId))
    .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .leftJoin(TeamMemberTable, eq(TeamMemberTable.orgMembershipId, MemberTable.id))
    .leftJoin(TeamTable, and(eq(TeamTable.id, TeamMemberTable.teamId), eq(TeamTable.organizationId, organizationId)))
    .where(and(
      eq(MemberTable.organizationId, organizationId),
      isNull(MemberTable.removedAt),
      isNotNull(MemberTable.joinedAt),
      filter.memberId === undefined ? undefined : eq(MemberTable.id, filter.memberId),
      filter.userId === undefined ? undefined : eq(MemberTable.userId, filter.userId),
    )).orderBy(MemberTable.id, TeamTable.id)

  const members = new Map<string, PreferenceMember>()
  for (const { memberId, userId, email, team } of rows) {
    let member = members.get(memberId)
    if (!member) {
      member = { organizationId, memberId, userId, email, teams: [] }
      members.set(memberId, member)
    }
    if (team) member.teams.push(team)
  }
  return [...members.values()]
}

export async function preferenceMember(actor: PreferenceActor): Promise<PreferenceMember> {
  const [member] = await findMembers(normalizeDenTypeId("organization", actor.organizationId), {
    userId: normalizeDenTypeId("user", actor.userId),
    memberId: actor.memberId === undefined ? undefined : normalizeDenTypeId("member", actor.memberId),
  })
  if (!member) throw new Error("member_not_found")
  return member
}

export async function preferenceMembers(organizationId: string, memberId?: string): Promise<PreferenceMember[]> {
  return findMembers(normalizeDenTypeId("organization", organizationId), {
    memberId: memberId === undefined ? undefined : normalizeDenTypeId("member", memberId),
  })
}
