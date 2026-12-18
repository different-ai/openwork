import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm"
import { MemberTable as member } from "./schema/org"
import { PersonalAgentTable as agent } from "./schema/personal-agents"

export function gatewayAgentMember() {
  return and(
    isNull(member.userId), isNotNull(member.sponsorMemberId), eq(member.isSetupAgent, false),
    sql`exists (select 1 from ${agent} where ${agent.member_id} = ${member.id}
      and ${agent.organization_id} = ${member.organizationId} and ${agent.state} = 'active'
      and ${agent.paused_at} is null)`,
  )
}

export function activeGatewayMember() {
  return and(isNull(member.removedAt), or(isNotNull(member.userId), gatewayAgentMember()))
}
