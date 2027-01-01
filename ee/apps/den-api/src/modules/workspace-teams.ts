import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { and, asc, eq } from "@openwork-ee/den-db/drizzle"
import { ExtensionWorkspaceTeamTable as teams, ExtensionWorkspaceTable as spaces, TeamMemberTable, TeamTable } from "@openwork-ee/den-db/schema"
import { combineTeams, resourceRules, type WorkspaceOperation } from "@openwork/types/extension-workspace"
import { capacity, denied, scoped, type Access, type Resource, type Scope, type Tx } from "./workspace-access.js"

function currentTeam(organizationId: Scope["organizationId"]) {
  return and(eq(TeamTable.id, teams.teamId), eq(TeamTable.organizationId, organizationId))
}

export async function teamGrants(tx: Tx, scope: Scope, memberId: string) {
  const rows = await tx.select({ rules: teams.rules, name: TeamTable.name }).from(teams)
    .innerJoin(TeamTable, currentTeam(scope.organizationId))
    .innerJoin(TeamMemberTable, and(eq(TeamMemberTable.teamId, TeamTable.id), eq(TeamMemberTable.orgMembershipId, normalizeDenTypeId("member", memberId))))
    .where(scoped(teams, scope)).orderBy(asc(teams.teamId)).limit(16).for("share")
  return { names: rows.map(item => item.name), rules: combineTeams(rows.map(item => resourceRules.parse(item.rules))) }
}

export async function teamOptions(tx: Tx, room: Resource) {
  if (!await room.canViewTeams()) return null
  return tx.select({ teamId: TeamTable.id, name: TeamTable.name }).from(TeamTable)
    .where(eq(TeamTable.organizationId, room.organizationId)).orderBy(asc(TeamTable.name), asc(TeamTable.id)).limit(500)
}

export async function teamSpaces(tx: Tx, access: Access) {
  return tx.select({ id: spaces.workspaceId, name: spaces.name, revision: spaces.revision }).from(teams)
    .innerJoin(TeamTable, currentTeam(access.organizationId))
    .innerJoin(TeamMemberTable, and(eq(TeamMemberTable.teamId, TeamTable.id), eq(TeamMemberTable.orgMembershipId, access.memberId)))
    .innerJoin(spaces, and(eq(spaces.organizationId, teams.organizationId), eq(spaces.extensionId, teams.extensionId),
      eq(spaces.workspaceId, teams.workspaceId)))
    .where(and(eq(teams.organizationId, access.organizationId), eq(teams.extensionId, access.extensionId)))
    .orderBy(asc(spaces.workspaceId)).limit(3200).for("share")
}

export async function activeTeams(tx: Tx, scope: Scope) {
  const rows = await tx.select({ teamId: teams.teamId, rules: teams.rules }).from(teams)
    .innerJoin(TeamTable, currentTeam(scope.organizationId)).where(scoped(teams, scope)).orderBy(asc(teams.teamId)).limit(16)
  return rows.map(row => ({ teamId: row.teamId, resources: resourceRules.parse(row.rules) }))
}

export async function setTeam(tx: Tx, room: Resource, input: Extract<WorkspaceOperation, { op: "team" }>) {
  const teamId = normalizeDenTypeId("team", input.teamId)
  const { resources } = input
  if (!resources) {
    await tx.delete(teams).where(and(scoped(teams, room.scope), eq(teams.teamId, teamId)))
    return
  }
  const [team] = await tx.select({ id: TeamTable.id }).from(TeamTable)
    .where(and(eq(TeamTable.organizationId, room.organizationId), eq(TeamTable.id, teamId))).limit(1).for("share")
  if (!team) denied()
  const existing = await tx.select({ id: teams.teamId }).from(teams).where(scoped(teams, room.scope))
  if (existing.length >= 16 && !existing.some(item => item.id === teamId)) capacity()
  await tx.insert(teams).values({ ...room.scope, teamId, rules: resources }).onDuplicateKeyUpdate({ set: { rules: resources } })
}
