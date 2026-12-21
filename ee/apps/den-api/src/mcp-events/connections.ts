import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { listUsableExternalMcpConnections, readyExternalMcpConnectionsForMember } from "../capability-sources/external-mcp-connections.js"
import { connectionsWithheld } from "../mcp/workbot-turn-limits.js"
import { resolveMcpMemberIdentity } from "../mcp/external-capabilities.js"

export async function memberEventConnections(actor: { organizationId: string; userId: string; memberId: string }, scopes: readonly string[]) {
  const identity = await resolveMcpMemberIdentity(actor)
  if (!identity) return null
  const usable = await listUsableExternalMcpConnections({
    organizationId: normalizeDenTypeId("organization", actor.organizationId), ...identity, withheldConnectionIds: connectionsWithheld(new Set(scopes)),
  })
  const connections = await readyExternalMcpConnectionsForMember(usable.filter((connection) => connection.kind === "external_mcp"), normalizeDenTypeId("member", actor.memberId))
  return { memberId: identity.orgMembershipId, connections }
}
