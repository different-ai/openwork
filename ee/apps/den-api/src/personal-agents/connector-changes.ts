import { and, eq } from "@openwork-ee/den-db/drizzle"
import { PersonalAgentTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import {
  personalAgentToolPolicySchema,
  type AddPersonalAgentConnector,
  type PersonalAgentConnectorChange,
  type PersonalAgentRequest,
  type PersonalAgentToolPolicy,
} from "@openwork/types/den/personal-agents"
import { TOOL_PERMISSION_EVERY_TOOL } from "@openwork/types/den/tool-permissions"
import { externalMcpConnectionReadyForMember, getExternalMcpConnection, type ExternalMcpConnectionRow } from "../capability-sources/external-mcp-connections.js"
import { db } from "../db.js"
import { readSubjectToolPolicy, setSubjectToolRule } from "../tool-permissions/rules.js"
import type { PersonalAgentAccess, PersonalAgentCaller } from "./access.js"
import { syncAgentMemberConnectionGrants } from "./agent-member.js"
import { isBuiltInAgentConnection } from "./builtin-connection.js"
import { normalizedPersonalAgentConnectorName } from "./connector-access.js"
import { recordPersonalAgentEvent } from "./events.js"
import { personalAgentUsableConnections } from "./permissions-catalog.js"
import { createPersonalAgentChangeRequest } from "./requests.js"

export const PERSONAL_AGENT_CONNECTOR_ERRORS = {
  personal_agent_connector_not_found: { status: 404, message: "No connector you can use matches that." },
  personal_agent_connector_ambiguous: { status: 409, message: "More than one connector has that name. Use its id instead." },
  personal_agent_connector_owner_unavailable: { status: 409, message: "The agent's owner cannot use this connector, so the agent cannot either." },
  personal_agent_connector_not_ready: { status: 409, message: "The agent's owner has not connected this connector yet." },
  personal_agent_connector_blocked: { status: 403, message: "Your organization does not let agents use this connector." },
  personal_agent_connector_never: { status: 403, message: "This agent was set up to never use this connector." },
} as const

type ConnectorError = keyof typeof PERSONAL_AGENT_CONNECTOR_ERRORS
type Connector = Pick<ExternalMcpConnectionRow, "id" | "name">

export type PersonalAgentConnectorChangeResult =
  | { kind: "applied"; change: PersonalAgentConnectorChange }
  | { kind: "requested"; request: PersonalAgentRequest }
  | null

function refuse(code: ConnectorError): never {
  throw new Error(code)
}

function isConnectorError(code: string): code is ConnectorError {
  return Object.hasOwn(PERSONAL_AGENT_CONNECTOR_ERRORS, code)
}

export function personalAgentConnectorError(error: unknown) {
  if (!(error instanceof Error) || !isConnectorError(error.message)) return null
  const code = error.message
  const { status, message } = PERSONAL_AGENT_CONNECTOR_ERRORS[code]
  return { status, body: { error: code, message } }
}

function withConnector(policy: PersonalAgentToolPolicy, legacyConnectorAccess: boolean, connectionId: string, enabled: boolean): PersonalAgentToolPolicy | null {
  const rule = Object.hasOwn(policy.connections, connectionId) ? policy.connections[connectionId] : undefined
  const unchanged = enabled
    ? rule === "allow" || (rule === undefined && legacyConnectorAccess)
    : rule === "block" || (rule === undefined && !legacyConnectorAccess)
  if (unchanged) return null
  const connections = { ...policy.connections }
  Object.defineProperty(connections, connectionId, { value: enabled ? "allow" : "block", enumerable: true, configurable: true, writable: true })
  const merged = { connections, tools: policy.tools }
  if (!personalAgentToolPolicySchema.safeParse(merged).success) throw new Error("personal_agent_tool_policy_too_large")
  return merged
}

async function withoutDeletedConnectors(organizationId: string, policy: PersonalAgentToolPolicy): Promise<PersonalAgentToolPolicy> {
  const gone = new Set<string>()
  for (const connectionId of new Set([...Object.keys(policy.connections), ...Object.keys(policy.tools)])) {
    if (isBuiltInAgentConnection(connectionId)) continue
    const found = isDenTypeId("externalMcpConnection", connectionId) && await getExternalMcpConnection({
      organizationId: normalizeDenTypeId("organization", organizationId),
      connectionId: normalizeDenTypeId("externalMcpConnection", connectionId),
    })
    if (!found) gone.add(connectionId)
  }
  if (gone.size === 0) return policy
  return {
    connections: Object.fromEntries(Object.entries(policy.connections).filter(([id]) => !gone.has(id))),
    tools: Object.fromEntries(Object.entries(policy.tools).filter(([id]) => !gone.has(id))),
  }
}

async function connectorToAdd(access: PersonalAgentAccess, caller: PersonalAgentCaller, input: AddPersonalAgentConnector): Promise<Connector> {
  const usable = await personalAgentUsableConnections(caller)
  const wanted = input.connectionId
  const name = input.name === undefined ? undefined : normalizedPersonalAgentConnectorName(input.name)
  const matches = wanted !== undefined
    ? usable.filter((connection) => isDenTypeId("externalMcpConnection", wanted) && connection.id === normalizeDenTypeId("externalMcpConnection", wanted))
    : usable.filter((connection) => normalizedPersonalAgentConnectorName(connection.name) === name)
  if (matches.length === 0) refuse("personal_agent_connector_not_found")
  if (matches.length > 1) refuse("personal_agent_connector_ambiguous")
  const [connection] = matches
  const ownerMemberId = normalizeDenTypeId("member", access.ownerMemberId)
  if (ownerMemberId !== normalizeDenTypeId("member", caller.memberId)) {
    const ownerUsable = await personalAgentUsableConnections({ organizationId: access.organizationId, memberId: ownerMemberId })
    if (!ownerUsable.some((entry) => entry.id === connection.id)) refuse("personal_agent_connector_owner_unavailable")
  }
  if (access.neverConnectionIds.includes(connection.id)) refuse("personal_agent_connector_never")
  const organization = await readSubjectToolPolicy({ organizationId: access.organizationId, kind: "organization", id: normalizeDenTypeId("organization", access.organizationId) })
  if (organization.connections[connection.id] === "block") refuse("personal_agent_connector_blocked")
  if (!await externalMcpConnectionReadyForMember(connection, ownerMemberId)) refuse("personal_agent_connector_not_ready")
  return connection
}

async function connectorToRemove(access: PersonalAgentAccess, caller: PersonalAgentCaller, connectionId: string): Promise<Connector> {
  if (!isDenTypeId("externalMcpConnection", connectionId)) refuse("personal_agent_connector_not_found")
  const connection = await getExternalMcpConnection({
    organizationId: normalizeDenTypeId("organization", access.organizationId),
    connectionId: normalizeDenTypeId("externalMcpConnection", connectionId),
  }, db.$primary)
  if (!connection) refuse("personal_agent_connector_not_found")
  const policy = await readSubjectToolPolicy({ organizationId: access.organizationId, kind: "agent", id: access.agentId })
  const named = Object.hasOwn(policy.connections, connection.id) || Object.hasOwn(policy.tools, connection.id)
  if (!named && !(await personalAgentUsableConnections(caller)).some((entry) => entry.id === connection.id)) refuse("personal_agent_connector_not_found")
  return connection
}

async function applyAsOwner(access: PersonalAgentAccess, caller: PersonalAgentCaller, connector: Connector, enabled: boolean): Promise<boolean | null> {
  const organizationId = normalizeDenTypeId("organization", access.organizationId)
  const memberId = normalizeDenTypeId("member", caller.memberId)
  return db.transaction(async (tx) => {
    const [agent] = await tx.select({
      id: PersonalAgentTable.id,
      state: PersonalAgentTable.state,
      legacyConnectorAccess: PersonalAgentTable.legacy_connector_access,
      neverConnectionIds: PersonalAgentTable.never_connection_ids,
    }).from(PersonalAgentTable).where(and(
      eq(PersonalAgentTable.id, normalizeDenTypeId("personalAgent", access.agentId)),
      eq(PersonalAgentTable.organization_id, organizationId),
      eq(PersonalAgentTable.owner_member_id, memberId),
    )).limit(1).for("update")
    if (!agent || agent.state === "archived") return null
    if (enabled && (agent.neverConnectionIds ?? []).includes(connector.id)) refuse("personal_agent_connector_never")
    const subject = { organizationId, kind: "agent", id: agent.id } as const
    const merged = withConnector(await readSubjectToolPolicy(subject, tx), agent.legacyConnectorAccess, connector.id, enabled)
    if (!merged) return false
    await setSubjectToolRule(subject, { connectionId: connector.id, toolName: TOOL_PERMISSION_EVERY_TOOL, rule: merged.connections[connector.id] }, memberId, tx)
    await syncAgentMemberConnectionGrants(organizationId, agent.id, tx)
    await tx.update(PersonalAgentTable).set({ updated_at: new Date() }).where(eq(PersonalAgentTable.id, agent.id))
    await recordPersonalAgentEvent({
      organizationId, agentId: agent.id, actorMemberId: memberId, action: "agent.updated",
      detail: { name: false, brief: false, tools: true, budget: false, connector: connector.name.slice(0, 240), connectorChange: enabled ? "added" : "removed" },
    }, tx)
    return true
  })
}

async function changeConnector(access: PersonalAgentAccess, caller: PersonalAgentCaller, connector: Connector, enabled: boolean): Promise<PersonalAgentConnectorChangeResult> {
  const change = (changed: boolean): PersonalAgentConnectorChangeResult => ({
    kind: "applied", change: { changed, connectionId: connector.id, name: connector.name.slice(0, 160), enabled },
  })
  if (access.role === "owner") {
    const changed = await applyAsOwner(access, caller, connector, enabled)
    return changed === null ? null : change(changed)
  }
  if (access.role !== "manager") throw new Error("personal_agent_forbidden")
  if (access.state !== "active") return null
  const current = await readSubjectToolPolicy({ organizationId: access.organizationId, kind: "agent", id: access.agentId })
  const merged = withConnector(current, access.legacyConnectorAccess, connector.id, enabled)
  if (!merged) return change(false)
  const request = await createPersonalAgentChangeRequest(access, caller, {
    summary: `${enabled ? "Add" : "Remove"} the connector ${connector.name}`.slice(0, 500),
    change: { toolPolicy: await withoutDeletedConnectors(access.organizationId, merged) },
  })
  return { kind: "requested", request }
}

export async function addPersonalAgentConnector(access: PersonalAgentAccess, caller: PersonalAgentCaller, input: AddPersonalAgentConnector): Promise<PersonalAgentConnectorChangeResult> {
  if (access.role !== "owner" && access.role !== "manager") throw new Error("personal_agent_forbidden")
  return changeConnector(access, caller, await connectorToAdd(access, caller, input), true)
}

export async function removePersonalAgentConnector(access: PersonalAgentAccess, caller: PersonalAgentCaller, connectionId: string): Promise<PersonalAgentConnectorChangeResult> {
  if (access.role !== "owner" && access.role !== "manager") throw new Error("personal_agent_forbidden")
  return changeConnector(access, caller, await connectorToRemove(access, caller, connectionId), false)
}
