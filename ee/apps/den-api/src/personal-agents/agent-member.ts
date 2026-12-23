import { and, eq, inArray, isNull } from "@openwork-ee/den-db/drizzle"
import {
  CloudComputerGrantTable,
  ConfigObjectAccessGrantTable,
  ExternalMcpConnectionAccessGrantTable,
  MemberTable,
  PersonalAgentTable,
  PluginAccessGrantTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, isDenTypeId, normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import type { PersonalAgentSkill, PersonalAgentToolPolicy } from "@openwork/types/den/personal-agents"
import { listUsableExternalMcpConnections } from "../capability-sources/external-mcp-connections.js"
import { db } from "../db.js"
import { listTeamsForMember } from "../member-teams.js"
import { listBuiltinSkillDescriptors } from "../mcp/builtin-skills.js"
import type { McpMemberIdentity } from "../mcp/external-capabilities.js"
import {
  listAccessibleMarketplaceSkillDescriptors,
  parseMarketplaceCapabilityName,
  type RemoteSkillDescriptor,
} from "../mcp/marketplace-capabilities.js"
import { TOOL_PERMISSION_EVERY_TOOL } from "@openwork/types/den/tool-permissions"
import {
  limitAgentConnectionToChosenTools,
  readSubjectToolPolicy,
  setSubjectToolRule,
  type ToolPermissionSubject,
  type ToolPermissionTransaction,
} from "../tool-permissions/rules.js"
import { canManagePersonalAgent, type PersonalAgentAccess, type PersonalAgentCaller } from "./access.js"
import { recordPersonalAgentEvent } from "./events.js"

export const SKILLS_CONNECTION_ID = "skills"
export const SKILLS_CONNECTION_NAME = "Skills"
export const AGENT_CONNECTION_SOURCE_KEY = "agent"

export type AgentMemberIdentity = {
  agentId: DenTypeId<"personalAgent">
  memberId: DenTypeId<"member">
  sponsorMemberId: DenTypeId<"member">
}

export async function insertAgentMemberRow(tx: ToolPermissionTransaction, input: {
  organizationId: DenTypeId<"organization">
  sponsorMemberId: DenTypeId<"member">
  archivedAt?: Date | null
}): Promise<DenTypeId<"member">> {
  const memberId = createDenTypeId("member")
  await tx.insert(MemberTable).values({
    id: memberId,
    organizationId: input.organizationId,
    userId: null,
    inviteId: null,
    joinedAt: null,
    removedAt: input.archivedAt ?? null,
    sponsorMemberId: input.sponsorMemberId,
    isSetupAgent: false,
    openworkWeb: false,
    role: "member",
  })
  return memberId
}

function connectionEnabledInPolicy(
  agent: { legacy_connector_access: boolean; never_connection_ids: readonly string[] | null },
  policy: PersonalAgentToolPolicy,
  connectionId: string,
): boolean {
  const never = agent.never_connection_ids ?? []
  if (never.includes(connectionId)) return false
  const rule = policy.connections[connectionId]
  if (rule === "allow") return true
  if (rule === "ask") {
    return Object.values(policy.tools[connectionId] ?? {}).some((access) => access !== "block")
  }
  if (rule === "block") return false
  return agent.legacy_connector_access
}

export async function syncAgentMemberConnectionGrantsInTransaction(
  tx: ToolPermissionTransaction,
  input: {
    organizationId: DenTypeId<"organization">
    agentId: DenTypeId<"personalAgent">
    agentMemberId: DenTypeId<"member">
    sponsorMemberId: DenTypeId<"member">
    legacyConnectorAccess: boolean
    neverConnectionIds: readonly string[] | null
    policy?: PersonalAgentToolPolicy
  },
): Promise<void> {
  const policy = input.policy ?? await readSubjectToolPolicy({
    organizationId: input.organizationId,
    kind: "agent",
    id: input.agentId,
  }, tx)
  const sponsorTeams = await listTeamsForMember({
    organizationId: input.organizationId,
    memberId: input.sponsorMemberId,
  })
  const sponsorUsable = await listUsableExternalMcpConnections({
    organizationId: input.organizationId,
    orgMembershipId: input.sponsorMemberId,
    teamIds: sponsorTeams.map((team) => team.id),
  })
  const desired = new Set(
    sponsorUsable
      .filter((connection) => connectionEnabledInPolicy(
        { legacy_connector_access: input.legacyConnectorAccess, never_connection_ids: input.neverConnectionIds },
        policy,
        connection.id,
      ))
      .map((connection) => connection.id),
  )
  const existing = await tx
    .select({
      id: ExternalMcpConnectionAccessGrantTable.id,
      connectionId: ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId,
    })
    .from(ExternalMcpConnectionAccessGrantTable)
    .where(and(
      eq(ExternalMcpConnectionAccessGrantTable.organizationId, input.organizationId),
      eq(ExternalMcpConnectionAccessGrantTable.orgMembershipId, input.agentMemberId),
      eq(ExternalMcpConnectionAccessGrantTable.sourceKey, AGENT_CONNECTION_SOURCE_KEY),
    ))
  const current = new Set(existing.map((row) => row.connectionId))
  const removed = existing.filter((row) => !desired.has(row.connectionId)).map((row) => row.id)
  if (removed.length > 0) {
    await tx.delete(ExternalMcpConnectionAccessGrantTable)
      .where(inArray(ExternalMcpConnectionAccessGrantTable.id, removed))
  }
  const added = [...desired].filter((connectionId) => !current.has(connectionId))
  if (added.length > 0) {
    await tx.insert(ExternalMcpConnectionAccessGrantTable).values(added.map((connectionId) => ({
      id: createDenTypeId("externalMcpConnectionAccessGrant"),
      organizationId: input.organizationId,
      externalMcpConnectionId: connectionId,
      pluginMcpRequirementBindingId: null,
      sourceKey: AGENT_CONNECTION_SOURCE_KEY,
      orgMembershipId: input.agentMemberId,
      teamId: null,
      orgWide: false,
      createdByOrgMembershipId: input.sponsorMemberId,
    })))
  }
}

export async function ensurePersonalAgentMember(
  organizationIdInput: string,
  agentIdInput: string,
  tx?: ToolPermissionTransaction,
): Promise<AgentMemberIdentity | null> {
  const organizationId = normalizeDenTypeId("organization", organizationIdInput)
  const agentId = normalizeDenTypeId("personalAgent", agentIdInput)
  const reader = tx ?? db.$primary
  const [existing] = await reader
    .select({
      id: PersonalAgentTable.id,
      memberId: PersonalAgentTable.member_id,
      ownerMemberId: PersonalAgentTable.owner_member_id,
    })
    .from(PersonalAgentTable)
    .where(and(eq(PersonalAgentTable.id, agentId), eq(PersonalAgentTable.organization_id, organizationId)))
    .limit(1)
  if (!existing) return null
  if (existing.memberId) {
    return { agentId: existing.id, memberId: existing.memberId, sponsorMemberId: existing.ownerMemberId }
  }
  const provision = async (transaction: ToolPermissionTransaction): Promise<AgentMemberIdentity | null> => {
    const [locked] = await transaction
      .select()
      .from(PersonalAgentTable)
      .where(and(eq(PersonalAgentTable.id, agentId), eq(PersonalAgentTable.organization_id, organizationId)))
      .limit(1)
      .for("update")
    if (!locked) return null
    if (locked.member_id) {
      return { agentId: locked.id, memberId: locked.member_id, sponsorMemberId: locked.owner_member_id }
    }
    const memberId = await insertAgentMemberRow(transaction, {
      organizationId,
      sponsorMemberId: locked.owner_member_id,
      archivedAt: locked.state === "archived" ? (locked.archived_at ?? new Date()) : null,
    })
    await transaction
      .update(PersonalAgentTable)
      .set({ member_id: memberId })
      .where(and(eq(PersonalAgentTable.id, agentId), eq(PersonalAgentTable.organization_id, organizationId)))
    await syncAgentMemberConnectionGrantsInTransaction(transaction, {
      organizationId,
      agentId: locked.id,
      agentMemberId: memberId,
      sponsorMemberId: locked.owner_member_id,
      legacyConnectorAccess: locked.legacy_connector_access,
      neverConnectionIds: locked.never_connection_ids,
    })
    return { agentId: locked.id, memberId, sponsorMemberId: locked.owner_member_id }
  }
  return tx ? provision(tx) : db.transaction(provision)
}

export async function syncAgentMemberConnectionGrants(
  organizationIdInput: string,
  agentIdInput: string,
  tx?: ToolPermissionTransaction,
): Promise<void> {
  const organizationId = normalizeDenTypeId("organization", organizationIdInput)
  const agentId = normalizeDenTypeId("personalAgent", agentIdInput)
  const run = async (transaction: ToolPermissionTransaction) => {
    const identity = await ensurePersonalAgentMember(organizationId, agentId, transaction)
    if (!identity) return
    const [agent] = await transaction
      .select({
        legacyConnectorAccess: PersonalAgentTable.legacy_connector_access,
        neverConnectionIds: PersonalAgentTable.never_connection_ids,
      })
      .from(PersonalAgentTable)
      .where(and(eq(PersonalAgentTable.id, agentId), eq(PersonalAgentTable.organization_id, organizationId)))
      .limit(1)
    if (!agent) return
    await syncAgentMemberConnectionGrantsInTransaction(transaction, {
      organizationId,
      agentId,
      agentMemberId: identity.memberId,
      sponsorMemberId: identity.sponsorMemberId,
      legacyConnectorAccess: agent.legacyConnectorAccess,
      neverConnectionIds: agent.neverConnectionIds,
    })
  }
  await (tx ? run(tx) : db.transaction(run))
}

export async function archiveAgentMember(
  tx: ToolPermissionTransaction,
  organizationIdInput: string,
  agentIdInput: string,
  archivedAt: Date,
): Promise<void> {
  const organizationId = normalizeDenTypeId("organization", organizationIdInput)
  const agentId = normalizeDenTypeId("personalAgent", agentIdInput)
  const [agent] = await tx
    .select({ memberId: PersonalAgentTable.member_id })
    .from(PersonalAgentTable)
    .where(and(eq(PersonalAgentTable.id, agentId), eq(PersonalAgentTable.organization_id, organizationId)))
    .limit(1)
  if (!agent?.memberId) return
  await tx
    .update(MemberTable)
    .set({ removedAt: archivedAt })
    .where(and(eq(MemberTable.id, agent.memberId), eq(MemberTable.organizationId, organizationId)))
  await tx
    .delete(CloudComputerGrantTable)
    .where(and(eq(CloudComputerGrantTable.organization_id, organizationId), eq(CloudComputerGrantTable.member_id, agent.memberId)))
}

export async function responsorAgentMember(
  tx: ToolPermissionTransaction,
  organizationIdInput: string,
  agentIdInput: string,
  newSponsorMemberIdInput: string,
): Promise<void> {
  const organizationId = normalizeDenTypeId("organization", organizationIdInput)
  const agentId = normalizeDenTypeId("personalAgent", agentIdInput)
  const newSponsorMemberId = normalizeDenTypeId("member", newSponsorMemberIdInput)
  const identity = await ensurePersonalAgentMember(organizationId, agentId, tx)
  if (!identity) return
  await tx
    .update(MemberTable)
    .set({ sponsorMemberId: newSponsorMemberId })
    .where(and(eq(MemberTable.id, identity.memberId), eq(MemberTable.organizationId, organizationId)))
  const sponsorTeams = await listTeamsForMember({ organizationId, memberId: newSponsorMemberId })
  const sponsorSkills = await listAccessibleMarketplaceSkillDescriptors({
    organizationId,
    member: { orgMembershipId: newSponsorMemberId, teamIds: sponsorTeams.map((team) => team.id) },
  })
  const allowedObjects = new Set(
    sponsorSkills.flatMap((skill) => {
      const parsed = parseMarketplaceCapabilityName(skill.capability)
      return parsed ? [parsed.configObjectId] : []
    }),
  )
  const existingGrants = await tx
    .select({
      id: ConfigObjectAccessGrantTable.id,
      configObjectId: ConfigObjectAccessGrantTable.configObjectId,
    })
    .from(ConfigObjectAccessGrantTable)
    .where(and(
      eq(ConfigObjectAccessGrantTable.organizationId, organizationId),
      eq(ConfigObjectAccessGrantTable.orgMembershipId, identity.memberId),
      isNull(ConfigObjectAccessGrantTable.removedAt),
    ))
  const revoked = existingGrants
    .filter((grant) => !allowedObjects.has(grant.configObjectId))
    .map((grant) => grant.id)
  if (revoked.length > 0) {
    await tx
      .update(ConfigObjectAccessGrantTable)
      .set({ removedAt: new Date() })
      .where(inArray(ConfigObjectAccessGrantTable.id, revoked))
  }
  const [agent] = await tx
    .select({
      legacyConnectorAccess: PersonalAgentTable.legacy_connector_access,
      neverConnectionIds: PersonalAgentTable.never_connection_ids,
    })
    .from(PersonalAgentTable)
    .where(and(eq(PersonalAgentTable.id, agentId), eq(PersonalAgentTable.organization_id, organizationId)))
    .limit(1)
  if (!agent) return
  await syncAgentMemberConnectionGrantsInTransaction(tx, {
    organizationId,
    agentId,
    agentMemberId: identity.memberId,
    sponsorMemberId: newSponsorMemberId,
    legacyConnectorAccess: agent.legacyConnectorAccess,
    neverConnectionIds: agent.neverConnectionIds,
  })
}

export function skillItemId(skill: RemoteSkillDescriptor): string {
  const parsed = parseMarketplaceCapabilityName(skill.capability)
  return parsed ? parsed.configObjectId : skill.capability
}

function builtinSkillGranted(policy: PersonalAgentToolPolicy, capability: string): boolean {
  const chosen = Object.hasOwn(policy.tools[SKILLS_CONNECTION_ID] ?? {}, capability)
    ? policy.tools[SKILLS_CONNECTION_ID][capability]
    : null
  if (chosen === "block") return false
  if (policy.connections[SKILLS_CONNECTION_ID] === "allow") return true
  return policy.connections[SKILLS_CONNECTION_ID] === "ask" && chosen === "allow"
}

export async function listSponsoredAgentSkills(input: {
  organizationId: string
  agentId: string
  callerMemberId?: string
  approvedOnce?: ReadonlySet<string>
}): Promise<{
  granted: RemoteSkillDescriptor[]
  offForCaller: RemoteSkillDescriptor[]
  catalog: PersonalAgentSkill[]
}> {
  const organizationId = normalizeDenTypeId("organization", input.organizationId)
  const identity = await ensurePersonalAgentMember(organizationId, input.agentId)
  if (!identity) return { granted: [], offForCaller: [], catalog: [] }
  const callerMemberId = input.callerMemberId ? normalizeDenTypeId("member", input.callerMemberId) : identity.sponsorMemberId
  const [sponsorTeams, callerTeams, policy] = await Promise.all([
    listTeamsForMember({ organizationId, memberId: identity.sponsorMemberId }),
    callerMemberId === identity.sponsorMemberId
      ? Promise.resolve(null)
      : listTeamsForMember({ organizationId, memberId: callerMemberId }),
    readSubjectToolPolicy({ organizationId, kind: "agent", id: identity.agentId }),
  ])
  const sponsorMember: McpMemberIdentity = {
    orgMembershipId: identity.sponsorMemberId,
    teamIds: sponsorTeams.map((team) => team.id),
  }
  const agentMember: McpMemberIdentity = {
    orgMembershipId: identity.memberId,
    teamIds: [],
    includeOrgWide: false,
  }
  const [sponsorMarketplace, agentMarketplace, callerMarketplace] = await Promise.all([
    listAccessibleMarketplaceSkillDescriptors({ organizationId, member: sponsorMember }),
    listAccessibleMarketplaceSkillDescriptors({ organizationId, member: agentMember }),
    callerTeams
      ? listAccessibleMarketplaceSkillDescriptors({
          organizationId,
          member: { orgMembershipId: callerMemberId, teamIds: callerTeams.map((team) => team.id) },
        })
      : Promise.resolve(null),
  ])
  const builtins = listBuiltinSkillDescriptors()
  const agentGrantedSet = new Set(agentMarketplace.map((skill) => skill.capability))
  const callerAllowedSet = callerMarketplace
    ? new Set([...builtins.map((skill) => skill.capability), ...callerMarketplace.map((skill) => skill.capability)])
    : null
  const allSponsor = [...builtins, ...sponsorMarketplace]
  const isPersistentlyGranted = (skill: RemoteSkillDescriptor) => {
    const chosen = Object.hasOwn(policy.tools[SKILLS_CONNECTION_ID] ?? {}, skill.capability)
      ? policy.tools[SKILLS_CONNECTION_ID][skill.capability]
      : null
    if (chosen === "block") return false
    if (skill.capability.startsWith("skill:")) return builtinSkillGranted(policy, skill.capability)
    return agentGrantedSet.has(skill.capability) || policy.connections[SKILLS_CONNECTION_ID] === "allow"
  }
  const isGrantedNow = (skill: RemoteSkillDescriptor) =>
    isPersistentlyGranted(skill) || Boolean(input.approvedOnce?.has(skill.capability))

  const granted = allSponsor.filter(isGrantedNow)
  const visibleToCaller = allSponsor.filter((skill) => isPersistentlyGranted(skill) || !callerAllowedSet || callerAllowedSet.has(skill.capability))
  const offForCaller = visibleToCaller.filter((skill) => !isGrantedNow(skill)
    && (!Object.hasOwn(policy.tools[SKILLS_CONNECTION_ID] ?? {}, skill.capability)
      || policy.tools[SKILLS_CONNECTION_ID][skill.capability] !== "block"))
  const catalog: PersonalAgentSkill[] = visibleToCaller.map((skill) => ({
    id: skillItemId(skill),
    capability: skill.capability,
    name: skill.name.slice(0, 160),
    title: skill.title.slice(0, 240),
    description: skill.description.slice(0, 500),
    granted: isPersistentlyGranted(skill),
  }))
  return { granted, offForCaller, catalog }
}

export async function upsertAgentConfigObjectSkillGrant(
  tx: ToolPermissionTransaction,
  input: {
    organizationId: DenTypeId<"organization">
    agentMemberId: DenTypeId<"member">
    configObjectId: DenTypeId<"configObject">
    pluginId?: DenTypeId<"plugin">
    actorMemberId: DenTypeId<"member">
    granted: boolean
    role?: "viewer" | "manager"
  },
): Promise<void> {
  const [existing] = await tx
    .select({ id: ConfigObjectAccessGrantTable.id })
    .from(ConfigObjectAccessGrantTable)
    .where(and(
      eq(ConfigObjectAccessGrantTable.organizationId, input.organizationId),
      eq(ConfigObjectAccessGrantTable.configObjectId, input.configObjectId),
      eq(ConfigObjectAccessGrantTable.orgMembershipId, input.agentMemberId),
    ))
    .limit(1)
    .for("update")
  if (input.granted) {
    const role = input.role ?? "viewer"
    if (existing) {
      await tx
        .update(ConfigObjectAccessGrantTable)
        .set({ role, removedAt: null, createdByOrgMembershipId: input.actorMemberId })
        .where(eq(ConfigObjectAccessGrantTable.id, existing.id))
    } else {
      await tx.insert(ConfigObjectAccessGrantTable).values({
        id: createDenTypeId("configObjectAccessGrant"),
        organizationId: input.organizationId,
        configObjectId: input.configObjectId,
        orgMembershipId: input.agentMemberId,
        teamId: null,
        orgWide: false,
        role,
        createdByOrgMembershipId: input.actorMemberId,
        removedAt: null,
      })
    }
    return
  }
  const removedAt = new Date()
  if (existing) {
    await tx
      .update(ConfigObjectAccessGrantTable)
      .set({ removedAt })
      .where(eq(ConfigObjectAccessGrantTable.id, existing.id))
  }
  if (input.pluginId) {
    await tx
      .update(PluginAccessGrantTable)
      .set({ removedAt })
      .where(and(
        eq(PluginAccessGrantTable.organizationId, input.organizationId),
        eq(PluginAccessGrantTable.pluginId, input.pluginId),
        eq(PluginAccessGrantTable.orgMembershipId, input.agentMemberId),
        isNull(PluginAccessGrantTable.removedAt),
      ))
  }
}

export async function grantAgentSkillByCapability(
  tx: ToolPermissionTransaction,
  input: {
    organizationId: string
    agentId: string
    actorMemberId: string
    capability: string
    granted: boolean
  },
): Promise<void> {
  const organizationId = normalizeDenTypeId("organization", input.organizationId)
  const agentId = normalizeDenTypeId("personalAgent", input.agentId)
  const actorMemberId = normalizeDenTypeId("member", input.actorMemberId)
  const identity = await ensurePersonalAgentMember(organizationId, agentId, tx)
  if (!identity) throw new Error("personal_agent_not_found")
  const subject: ToolPermissionSubject & { kind: "agent" } = { organizationId, kind: "agent", id: agentId }
  const policy = await readSubjectToolPolicy(subject, tx)
  if (input.capability === TOOL_PERMISSION_EVERY_TOOL) {
    const sponsorTeams = await listTeamsForMember({ organizationId, memberId: identity.sponsorMemberId })
    const sponsorSkills = await listAccessibleMarketplaceSkillDescriptors({
      organizationId,
      member: { orgMembershipId: identity.sponsorMemberId, teamIds: sponsorTeams.map((team) => team.id) },
    })
    for (const skill of sponsorSkills) {
      const parsed = parseMarketplaceCapabilityName(skill.capability)
      if (!parsed || !isDenTypeId("configObject", parsed.configObjectId)) continue
      await upsertAgentConfigObjectSkillGrant(tx, {
        organizationId,
        agentMemberId: identity.memberId,
        configObjectId: normalizeDenTypeId("configObject", parsed.configObjectId),
        pluginId: isDenTypeId("plugin", parsed.pluginId) ? normalizeDenTypeId("plugin", parsed.pluginId) : undefined,
        actorMemberId,
        granted: input.granted,
      })
    }
    await setSubjectToolRule(subject, {
      connectionId: SKILLS_CONNECTION_ID,
      toolName: TOOL_PERMISSION_EVERY_TOOL,
      rule: input.granted ? "allow" : "block",
    }, actorMemberId, tx)
    return
  }
  const parsed = parseMarketplaceCapabilityName(input.capability)
  if (parsed && isDenTypeId("configObject", parsed.configObjectId)) {
    await upsertAgentConfigObjectSkillGrant(tx, {
      organizationId,
      agentMemberId: identity.memberId,
      configObjectId: normalizeDenTypeId("configObject", parsed.configObjectId),
      pluginId: isDenTypeId("plugin", parsed.pluginId) ? normalizeDenTypeId("plugin", parsed.pluginId) : undefined,
      actorMemberId,
      granted: input.granted,
    })
    if (!input.granted && policy.connections[SKILLS_CONNECTION_ID] === "allow") {
      await setSubjectToolRule(subject, {
        connectionId: SKILLS_CONNECTION_ID,
        toolName: input.capability,
        rule: "block",
      }, actorMemberId, tx)
    } else if (input.granted && policy.tools[SKILLS_CONNECTION_ID]?.[input.capability] === "block") {
      await setSubjectToolRule(subject, {
        connectionId: SKILLS_CONNECTION_ID,
        toolName: input.capability,
        rule: null,
      }, actorMemberId, tx)
    }
    return
  }
  if (input.granted) {
    if (policy.connections[SKILLS_CONNECTION_ID] !== "allow" && policy.connections[SKILLS_CONNECTION_ID] !== "ask") {
      await limitAgentConnectionToChosenTools(tx, subject, SKILLS_CONNECTION_ID, actorMemberId)
    }
    await setSubjectToolRule(subject, {
      connectionId: SKILLS_CONNECTION_ID,
      toolName: input.capability,
      rule: "allow",
    }, actorMemberId, tx)
  } else {
    await setSubjectToolRule(subject, {
      connectionId: SKILLS_CONNECTION_ID,
      toolName: input.capability,
      rule: policy.connections[SKILLS_CONNECTION_ID] === "allow" ? "block" : null,
    }, actorMemberId, tx)
  }
}

export async function setPersonalAgentSkillGrant(
  caller: PersonalAgentCaller,
  access: PersonalAgentAccess,
  skillReference: string,
  granted: boolean,
): Promise<void> {
  if (!canManagePersonalAgent(access.role) || access.state !== "active") {
    throw new Error("personal_agent_forbidden")
  }
  const organizationId = normalizeDenTypeId("organization", caller.organizationId)
  const callerMemberId = normalizeDenTypeId("member", caller.memberId)
  const listed = await listSponsoredAgentSkills({
    organizationId,
    agentId: access.agentId,
    callerMemberId,
  })
  const match = listed.catalog.find((skill) => skill.id === skillReference || skill.capability === skillReference || skill.name === skillReference)
  if (!match) throw new Error("personal_agent_skill_not_found")
  await db.transaction(async (tx) => {
    await grantAgentSkillByCapability(tx, {
      organizationId,
      agentId: access.agentId,
      actorMemberId: callerMemberId,
      capability: match.capability,
      granted,
    })
    await tx
      .update(PersonalAgentTable)
      .set({ updated_at: new Date() })
      .where(and(
        eq(PersonalAgentTable.id, normalizeDenTypeId("personalAgent", access.agentId)),
        eq(PersonalAgentTable.organization_id, organizationId),
      ))
    await recordPersonalAgentEvent({
      organizationId,
      agentId: access.agentId,
      actorMemberId: callerMemberId,
      action: "agent.updated",
      detail: { name: false, brief: false, tools: true, budget: false, skill: match.title.slice(0, 160), granted },
    }, tx)
  })
}
