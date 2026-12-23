import { and, eq, isNull, notExists } from "@openwork-ee/den-db/drizzle"
import { ScimGroupTable, ScimProviderTable, TeamMemberTable, TeamTable, type MemberTable } from "@openwork-ee/den-db/schema"
import { recordScimGroupTeamLink } from "./audit/domain/scim.js"
import { db } from "./db.js"
import type { TeamMutationTransaction } from "./organization-team-roles.js"
import { PermissionRevokedError } from "./permissions/in-transaction.js"
import { resolveTeamActorInTransaction, teamGrantDecisionInTransaction } from "./permissions/team-grants.js"

type Provider = typeof ScimProviderTable.$inferSelect
export type ScimTeamLink = { groupId: string; teamId: string }

export class ScimAdminTeamRequiresAdmin extends Error {}

export class ScimTeamLinkConflict extends Error {
  constructor() {
    super("The groups or teams changed. Refresh User provisioning and review the team links again.")
  }
}

export async function scimTeamLinkCandidates(provider: Provider, database: Pick<typeof db, "select"> = db.$primary) {
  if (provider.groupMappingMode !== "metadata_only") return []
  const rows = await database.select({
    groupId: ScimGroupTable.id, teamId: TeamTable.id, name: TeamTable.name,
    groupName: ScimGroupTable.displayName, grantsOrganizationAdmin: TeamTable.grantsOrganizationAdmin,
  }).from(ScimGroupTable)
    .innerJoin(TeamTable, and(eq(TeamTable.organizationId, ScimGroupTable.organizationId), eq(TeamTable.name, ScimGroupTable.displayName)))
    .leftJoin(TeamMemberTable, eq(TeamMemberTable.teamId, TeamTable.id))
    .where(and(
      eq(ScimGroupTable.organizationId, provider.organizationId), eq(ScimGroupTable.providerId, provider.providerId),
      isNull(ScimGroupTable.teamId), isNull(TeamMemberTable.id),
      notExists(database.select({ id: ScimGroupTable.id }).from(ScimGroupTable).where(eq(ScimGroupTable.teamId, TeamTable.id))),
    )).orderBy(TeamTable.name, ScimGroupTable.id)
  const exact = rows.filter(row => row.groupName === row.name)
  const seen = new Set<string>()
  const ambiguous = new Set<string>()
  for (const { teamId } of exact) {
    if (seen.has(teamId)) ambiguous.add(teamId)
    seen.add(teamId)
  }
  return exact.filter(row => !ambiguous.has(row.teamId)).map(({ groupId, teamId, name, grantsOrganizationAdmin }) => ({
    groupId, teamId, name, grantsOrganizationAdmin,
  }))
}

export async function linkScimTeams(
  tx: TeamMutationTransaction, provider: Provider, memberId: typeof MemberTable.$inferSelect.id,
  links: readonly ScimTeamLink[],
) {
  const actor = await resolveTeamActorInTransaction(tx, provider.organizationId, memberId)
  if (!actor.has("teams.manage")) throw new PermissionRevokedError("teams.manage")
  if (provider.groupMappingMode === "create_teams") {
    const bound = await tx.select({ groupId: ScimGroupTable.id, teamId: ScimGroupTable.teamId }).from(ScimGroupTable)
      .where(and(eq(ScimGroupTable.organizationId, provider.organizationId), eq(ScimGroupTable.providerId, provider.providerId)))
    const boundTeams = new Map<string, string | null>(bound.map(row => [row.groupId, row.teamId]))
    if (links.every(link => boundTeams.get(link.groupId) === link.teamId)) return
    throw new ScimTeamLinkConflict()
  }

  const candidates = new Map((await scimTeamLinkCandidates(provider, tx)).map(row => [String(row.groupId), row]))
  const usedTeams = new Set<string>()
  for (const link of links) {
    const candidate = candidates.get(link.groupId)
    if (!candidate || candidate.teamId !== link.teamId || usedTeams.has(link.teamId)) throw new ScimTeamLinkConflict()
    usedTeams.add(link.teamId)
    if (candidate.grantsOrganizationAdmin && !actor.has("teams.manage_admin")) throw new PermissionRevokedError("teams.manage_admin")
    const grant = await teamGrantDecisionInTransaction({
      tx, organizationId: provider.organizationId, actor,
      teamId: candidate.teamId, grantsOrganizationAdmin: candidate.grantsOrganizationAdmin,
    })
    if (!grant.ok) {
      if (grant.reason === "requires_admin") throw new ScimAdminTeamRequiresAdmin()
      throw new PermissionRevokedError(grant.requiredPermission)
    }
    await tx.update(ScimGroupTable).set({ teamId: candidate.teamId, updatedAt: new Date() }).where(eq(ScimGroupTable.id, candidate.groupId))
    await recordScimGroupTeamLink(tx, provider.organizationId, candidate.groupId, candidate.teamId, "linked_existing")
  }
}
