import { and, asc, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { MemberTable, OrganizationTable, TeamMemberTable, TeamTable } from "@openwork-ee/den-db/schema"
import { db } from "./db.js"
import { cache } from "./cache.js"
import { shouldReadFromPrimary } from "./read-routing.js"
import { requestRead } from "./request-reads.js"

type MemberTeamsInput = Parameters<typeof loadMemberTeams>[0] & {
  teamMembershipRevision?: string | null
}

function readScope() {
  return shouldReadFromPrimary() ? "primary" : "replica"
}

function memberTeamRevisionKey(input: Pick<MemberTeamsInput, "organizationId" | "memberId">) {
  return `member-team-revision:${readScope()}:${input.organizationId}:${input.memberId}`
}

export function rememberMemberTeamMembershipRevision(input: {
  organizationId: typeof TeamTable.$inferSelect.organizationId
  memberId: typeof MemberTable.$inferSelect.id
  revision: string
}) {
  void requestRead(memberTeamRevisionKey(input), () => Promise.resolve(input.revision))
}

export async function listTeamsForMember(member: MemberTeamsInput) {
  const revisionTag = member.teamMembershipRevision === undefined ? "auto" : String(member.teamMembershipRevision)
  const teams = await requestRead(
    `member-teams:${readScope()}:${member.organizationId}:${member.memberId}:${revisionTag}`,
    () => cache.org.memberTeams({
      organizationId: member.organizationId,
      memberId: member.memberId,
      enabled: async () => true,
      revision: () => {
        if (member.teamMembershipRevision !== undefined) {
          return Promise.resolve(member.teamMembershipRevision)
        }
        return requestRead(memberTeamRevisionKey(member), async () => {
          const [row] = await db.select({ revision: OrganizationTable.teamMembershipRevision })
            .from(MemberTable)
            .innerJoin(OrganizationTable, eq(OrganizationTable.id, MemberTable.organizationId))
            .where(and(eq(MemberTable.id, member.memberId), eq(MemberTable.organizationId, member.organizationId), isNull(MemberTable.removedAt)))
            .limit(1)
          return row?.revision ?? null
        })
      },
      load: () => loadMemberTeams(member),
    }),
  )
  return [...teams]
}

async function loadMemberTeams(input: {
  organizationId: typeof TeamTable.$inferSelect.organizationId
  memberId: typeof MemberTable.$inferSelect.id
}) {
  return db
    .select({
      id: TeamTable.id,
      name: TeamTable.name,
      organizationId: TeamTable.organizationId,
      createdAt: TeamTable.createdAt,
      updatedAt: TeamTable.updatedAt,
    })
    .from(TeamMemberTable)
    .innerJoin(TeamTable, eq(TeamMemberTable.teamId, TeamTable.id))
    .innerJoin(MemberTable, and(eq(MemberTable.id, TeamMemberTable.orgMembershipId), eq(MemberTable.organizationId, TeamTable.organizationId), isNull(MemberTable.removedAt)))
    .where(and(eq(TeamTable.organizationId, input.organizationId), eq(TeamMemberTable.orgMembershipId, input.memberId)))
    .orderBy(asc(TeamTable.createdAt))
}
