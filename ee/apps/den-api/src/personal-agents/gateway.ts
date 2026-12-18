import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { GatewayProviderAccessTable as grant, GatewayProviderTable as provider, PersonalAgentTable as agent } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "../db.js"
import type { HeadlessModelCatalog } from "@openwork-ee/headless-protocol"

export async function agentGatewayMemberId(organizationId: string, agentId: string) {
  const org = normalizeDenTypeId("organization", organizationId)
  const [row] = await db.$primary.select({ memberId: grant.org_membership_id }).from(agent)
    .innerJoin(grant, and(eq(grant.org_membership_id, agent.member_id), isNull(grant.team_id)))
    .innerJoin(provider, and(eq(provider.id, grant.gateway_provider_id), eq(provider.organization_id, org)))
    .where(and(eq(agent.id, normalizeDenTypeId("personalAgent", agentId)), eq(agent.organization_id, org))).limit(1)
  return row?.memberId ?? undefined
}

export function agentDefaultModel(catalog: HeadlessModelCatalog) {
  return catalog.models.find(model => model.id === catalog.defaultModel)?.id ?? catalog.models[0]?.id
}
