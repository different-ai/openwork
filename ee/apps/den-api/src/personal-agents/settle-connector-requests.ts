import { and, eq, inArray } from "@openwork-ee/den-db/drizzle"
import { ToolApprovalTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { PersonalAgentToolPolicy } from "@openwork/types/den/personal-agents"
import { CONNECTOR_ONLY_TOOL_NAME } from "../tool-permissions/approvals.js"
import type { PersonalAgentTransaction } from "./access.js"
import { SKILLS_CONNECTION_ID } from "./agent-member.js"
import { personalAgentConnectorState } from "./connector-access.js"

type SettledAgent = {
  id: string
  legacy_connector_access: boolean
  never_connection_ids: readonly string[] | null
}

export function connectorRequestsTurnedOn<Id extends string>(
  agent: SettledAgent,
  policy: Pick<PersonalAgentToolPolicy, "connections">,
  pending: readonly { id: Id; connection_id: string; chat_turn_id: string | null }[],
): Id[] {
  return pending.filter((row) => row.connection_id !== SKILLS_CONNECTION_ID && personalAgentConnectorState({
    defaultConnectorsOff: row.chat_turn_id !== null,
    legacyConnectorAccess: agent.legacy_connector_access,
    neverConnectionIds: agent.never_connection_ids ?? [],
  }, policy, row.connection_id) === "on").map(({ id }) => id)
}

export async function settleConnectorRequestsTurnedOn(tx: PersonalAgentTransaction, input: {
  organizationId: string
  agent: SettledAgent
  policy: PersonalAgentToolPolicy
  actorMemberId: string
}) {
  const organizationId = normalizeDenTypeId("organization", input.organizationId)
  const pending = await tx.select({ id: ToolApprovalTable.id, connection_id: ToolApprovalTable.connection_id, chat_turn_id: ToolApprovalTable.chat_turn_id })
    .from(ToolApprovalTable).where(and(
      eq(ToolApprovalTable.organization_id, organizationId),
      eq(ToolApprovalTable.context_kind, "agent"), eq(ToolApprovalTable.context_id, input.agent.id),
      eq(ToolApprovalTable.connector_access, true), eq(ToolApprovalTable.tool_name, CONNECTOR_ONLY_TOOL_NAME),
      eq(ToolApprovalTable.status, "pending"),
    )).for("update")
  const settled = connectorRequestsTurnedOn(input.agent, input.policy, pending)
  if (!settled.length) return
  await tx.update(ToolApprovalTable).set({
    status: "always_allowed", decided_by_member_id: normalizeDenTypeId("member", input.actorMemberId), decided_at: new Date(),
  }).where(and(eq(ToolApprovalTable.organization_id, organizationId), inArray(ToolApprovalTable.id, settled)))
}
