import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { MemberTable, OrganizationTable, TeamMemberTable, TeamTable, WorkbotTeamSettingTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { readWorkbotTeamSettings, resolveWorkbotTeamSettings } from "@openwork/types/den/workbot-team-settings"
import { db } from "../db.js"
import { organizationFeatureEnabled } from "../features.js"
import type { HeadlessRunnerActor } from "../headless-runner/client.js"
import { organizationWorkbotSettings } from "../workbot/team-settings.js"
import type { TeamsConfig } from "./config.js"
import type { TeamsTurn } from "./protocol.js"

export type TeamsActor = HeadlessRunnerActor & { memberId: string }

export async function resolveTeamsActor(config: TeamsConfig, turn: TeamsTurn): Promise<TeamsActor | null> {
  if (turn.tenantId !== config.tenantId || !Object.hasOwn(config.bindings, turn.aadId)) return null
  const userId = config.bindings[turn.aadId]
  const { organizationId } = config
  if (!isDenTypeId("user", userId) || !isDenTypeId("organization", organizationId)) return null

  const database = db.$primary
  const [member] = await database
    .select({ memberId: MemberTable.id, metadata: OrganizationTable.metadata })
    .from(MemberTable)
    .innerJoin(OrganizationTable, eq(OrganizationTable.id, MemberTable.organizationId))
    .where(and(eq(MemberTable.organizationId, organizationId), eq(MemberTable.userId, userId), isNull(MemberTable.removedAt)))
    .limit(1)
  if (!member || (turn.boundMemberId && turn.boundMemberId !== member.memberId)) return null
  if (!await organizationFeatureEnabled(organizationId, "teamsAssistant", { userId, database })) return null

  const teams = await database
    .select({ name: TeamTable.name, settings: WorkbotTeamSettingTable.settings })
    .from(TeamMemberTable)
    .innerJoin(TeamTable, eq(TeamTable.id, TeamMemberTable.teamId))
    .innerJoin(WorkbotTeamSettingTable, and(
      eq(WorkbotTeamSettingTable.teamId, TeamTable.id),
      eq(WorkbotTeamSettingTable.organizationId, TeamTable.organizationId),
    ))
    .where(and(eq(TeamMemberTable.orgMembershipId, member.memberId), eq(TeamTable.organizationId, organizationId)))
  const policy = resolveWorkbotTeamSettings({
    organization: organizationWorkbotSettings(member.metadata),
    teams: teams.map(({ name, settings }) => ({ name, settings: readWorkbotTeamSettings(settings) })),
  })
  return policy.enabled.value ? { userId, organizationId, memberId: member.memberId } : null
}
