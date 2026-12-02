import { and, asc, count, eq, inArray, isNull } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, CloudComputerGrantTable, CloudComputerTeamGrantTable, MemberTable, PersonalAgentTable, TeamMemberTable, TeamTable, WorkerTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import type { ComputerSize } from "@openwork/types/den/computer-sizes"
import { db } from "./db.js"
import { cloudComputersAvailable } from "./organization-computer-setup.js"
import { getOpenWorkWebRuntimeAccess } from "./openwork-web-runtime-access.js"
import { CLOUD_INSTANCE_BACKEND, CLOUD_INSTANCE_NAME } from "./workers/cloud-constants.js"
import { cloudComputerSizeMachines } from "./workers/cloud-runtime.js"
import { grantedSharedCloudWorkerCondition, sharedCloudWorkerCondition } from "./workers/worker-access.js"

type OrganizationId = DenTypeId<"organization">
type WorkerId = DenTypeId<"worker">
type MemberId = DenTypeId<"member">
type AgentId = DenTypeId<"personalAgent">
type TeamId = DenTypeId<"team">
type WorkerStatus = typeof WorkerTable.$inferSelect.status

export const SHARED_COMPUTER_NAME = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/

export type SharedComputer = { id: WorkerId; name: string; status: WorkerStatus; grants: number; teamGrants: number; createdAt: string; size?: ComputerSize | null }
export type SharedComputerGrant = {
  memberId: MemberId
  kind: "member" | "agent"
  name: string | null
  email: string | null
  agentId: AgentId | null
  grantedAt: string
  grantedByMemberId: MemberId
}
export type SharedComputerTeamGrant = {
  teamId: TeamId
  name: string
  members: number
  grantedAt: string
  grantedByMemberId: MemberId
}
export type GrantTarget = { memberId: MemberId } | { agentId: AgentId }

export type SharedComputerCreateOutcome =
  | { ok: true; result: "created" | "exists"; computer: SharedComputer }
  | { ok: false; reason: "cloud_unavailable" | "openwork_web_access_required" | "name_reserved" }
  | { ok: false; reason: "size_unavailable"; size: ComputerSize }

type ComputerRefusal = "computer_not_found" | "not_shared"
type TargetRefusal = "member_not_found" | "member_not_joined" | "agent_not_found"

export type SharedComputerGrantOutcome =
  | { ok: true; result: "granted" | "exists"; computer: SharedComputer; grant: SharedComputerGrant }
  | { ok: false; reason: ComputerRefusal | TargetRefusal }

export type SharedComputerRevokeOutcome =
  | { ok: true; result: "revoked" | "not_granted"; computer: SharedComputer; memberId: MemberId }
  | { ok: false; reason: ComputerRefusal }

export type SharedComputerGrantsOutcome =
  | { ok: true; computer: SharedComputer; grants: SharedComputerGrant[]; teams: SharedComputerTeamGrant[] }
  | { ok: false; reason: ComputerRefusal }

export type SharedComputerTeamGrantOutcome =
  | { ok: true; result: "granted" | "exists"; computer: SharedComputer; grant: SharedComputerTeamGrant }
  | { ok: false; reason: ComputerRefusal | "team_not_found" }

export type SharedComputerTeamRevokeOutcome =
  | { ok: true; result: "revoked" | "not_granted"; computer: SharedComputer; teamId: TeamId }
  | { ok: false; reason: ComputerRefusal }

const computerColumns = {
  id: WorkerTable.id,
  name: WorkerTable.shared_name,
  status: WorkerTable.status,
  size: WorkerTable.size,
  createdAt: WorkerTable.created_at,
}
type ComputerRow = { id: WorkerId; name: string | null; status: WorkerStatus; size: ComputerSize | null; createdAt: Date }

function sharedIn(organizationId: OrganizationId) {
  return and(eq(WorkerTable.org_id, organizationId), sharedCloudWorkerCondition())
}

function activeGrantee() {
  return and(
    eq(MemberTable.id, CloudComputerGrantTable.member_id),
    eq(MemberTable.organizationId, CloudComputerGrantTable.organization_id),
    isNull(MemberTable.removedAt),
    eq(MemberTable.isSetupAgent, false),
  )
}

function grantedTeam() {
  return and(
    eq(TeamTable.id, CloudComputerTeamGrantTable.team_id),
    eq(TeamTable.organizationId, CloudComputerTeamGrantTable.organization_id),
  )
}

async function grantCounts(organizationId: OrganizationId, workerIds: WorkerId[]): Promise<Map<WorkerId, number>> {
  if (workerIds.length === 0) return new Map()
  const rows = await db.$primary
    .select({ workerId: CloudComputerGrantTable.worker_id, grants: count() })
    .from(CloudComputerGrantTable)
    .innerJoin(MemberTable, activeGrantee())
    .where(and(eq(CloudComputerGrantTable.organization_id, organizationId), inArray(CloudComputerGrantTable.worker_id, workerIds)))
    .groupBy(CloudComputerGrantTable.worker_id)
  return new Map(rows.map((row) => [row.workerId, Number(row.grants)]))
}

async function teamGrantCounts(organizationId: OrganizationId, workerIds: WorkerId[]): Promise<Map<WorkerId, number>> {
  if (workerIds.length === 0) return new Map()
  const rows = await db.$primary
    .select({ workerId: CloudComputerTeamGrantTable.worker_id, grants: count() })
    .from(CloudComputerTeamGrantTable)
    .innerJoin(TeamTable, grantedTeam())
    .where(and(eq(CloudComputerTeamGrantTable.organization_id, organizationId), inArray(CloudComputerTeamGrantTable.worker_id, workerIds)))
    .groupBy(CloudComputerTeamGrantTable.worker_id)
  return new Map(rows.map((row) => [row.workerId, Number(row.grants)]))
}

function view(row: ComputerRow, grants: number, teamGrants: number, includeSize: boolean): SharedComputer {
  return {
    id: row.id,
    name: row.name ?? "",
    status: row.status,
    grants,
    teamGrants,
    createdAt: row.createdAt.toISOString(),
    ...(includeSize ? { size: row.size } : {}),
  }
}

async function viewOne(organizationId: OrganizationId, row: ComputerRow, includeSize: boolean): Promise<SharedComputer> {
  const [members, teams] = await Promise.all([grantCounts(organizationId, [row.id]), teamGrantCounts(organizationId, [row.id])])
  return view(row, members.get(row.id) ?? 0, teams.get(row.id) ?? 0, includeSize)
}

function duplicateEntry(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (("code" in current && current.code === "ER_DUP_ENTRY") || ("errno" in current && current.errno === 1062) || /Duplicate entry|errno 1062/.test(current.message)) return true
  }
  return false
}

async function sharedByName(organizationId: OrganizationId, name: string): Promise<ComputerRow | null> {
  const [row] = await db.$primary.select(computerColumns).from(WorkerTable)
    .where(and(sharedIn(organizationId), eq(WorkerTable.shared_name, name)))
    .limit(1)
  return row ?? null
}

async function findSharedComputer(organizationId: OrganizationId, computerId: WorkerId): Promise<{ ok: true; row: ComputerRow } | { ok: false; reason: ComputerRefusal }> {
  const [row] = await db.$primary
    .select({
      ...computerColumns,
      createdByUserId: WorkerTable.created_by_user_id,
      destination: WorkerTable.destination,
      backend: WorkerTable.sandbox_backend,
    })
    .from(WorkerTable)
    .where(and(eq(WorkerTable.org_id, organizationId), eq(WorkerTable.id, computerId)))
    .limit(1)
  if (!row) return { ok: false, reason: "computer_not_found" }
  if (row.name === null || row.createdByUserId !== null || row.destination !== "cloud" || row.backend !== CLOUD_INSTANCE_BACKEND) {
    return { ok: false, reason: "not_shared" }
  }
  return { ok: true, row: { id: row.id, name: row.name, status: row.status, size: row.size, createdAt: row.createdAt } }
}

export async function createSharedCloudComputer(input: {
  organizationId: OrganizationId
  name: string
  size?: ComputerSize | null
}): Promise<SharedComputerCreateOutcome> {
  if (!cloudComputersAvailable()) return { ok: false, reason: "cloud_unavailable" }
  const access = await getOpenWorkWebRuntimeAccess(input.organizationId)
  if (!access.hasAccess) return { ok: false, reason: "openwork_web_access_required" }
  if (input.name === CLOUD_INSTANCE_NAME.toLowerCase()) return { ok: false, reason: "name_reserved" }
  if (input.size && !cloudComputerSizeMachines()[input.size]) return { ok: false, reason: "size_unavailable", size: input.size }
  const includeSize = input.size !== undefined

  const existing = await sharedByName(input.organizationId, input.name)
  if (existing) return { ok: true, result: "exists", computer: await viewOne(input.organizationId, existing, includeSize) }

  try {
    await db.insert(WorkerTable).values({
      id: createDenTypeId("worker"),
      org_id: input.organizationId,
      created_by_user_id: null,
      name: input.name,
      shared_name: input.name,
      description: "OpenWork Cloud shared computer",
      destination: "cloud",
      status: "stopped",
      sandbox_backend: CLOUD_INSTANCE_BACKEND,
      size: input.size ?? null,
    })
  } catch (error) {
    if (!duplicateEntry(error)) throw error
    const raced = await sharedByName(input.organizationId, input.name)
    if (!raced) throw error
    return { ok: true, result: "exists", computer: await viewOne(input.organizationId, raced, includeSize) }
  }
  const created = await sharedByName(input.organizationId, input.name)
  if (!created) throw new Error("shared computer was not stored")
  return { ok: true, result: "created", computer: view(created, 0, 0, includeSize) }
}

export async function listSharedCloudComputers(organizationId: OrganizationId, options: { includeSize: boolean }): Promise<SharedComputer[]> {
  const rows = await db.$primary.select(computerColumns).from(WorkerTable)
    .where(sharedIn(organizationId))
    .orderBy(asc(WorkerTable.shared_name), asc(WorkerTable.id))
  const ids = rows.map((row) => row.id)
  const [counts, teams] = await Promise.all([grantCounts(organizationId, ids), teamGrantCounts(organizationId, ids)])
  return rows.map((row) => view(row, counts.get(row.id) ?? 0, teams.get(row.id) ?? 0, options.includeSize))
}

export async function listGrantedSharedCloudComputers(organizationId: OrganizationId, memberId: MemberId) {
  const rows = await db.$primary
    .select({ id: WorkerTable.id, name: WorkerTable.shared_name, status: WorkerTable.status })
    .from(WorkerTable)
    .where(grantedSharedCloudWorkerCondition(organizationId, memberId))
    .orderBy(asc(WorkerTable.shared_name), asc(WorkerTable.id))
  return rows.map((row) => ({ id: row.id, name: row.name ?? "", status: row.status }))
}

async function grantsOf(organizationId: OrganizationId, computerId: WorkerId, memberId?: MemberId): Promise<SharedComputerGrant[]> {
  const rows = await db.$primary
    .select({
      memberId: CloudComputerGrantTable.member_id,
      sponsorMemberId: MemberTable.sponsorMemberId,
      userName: AuthUserTable.name,
      email: AuthUserTable.email,
      agentId: PersonalAgentTable.id,
      agentName: PersonalAgentTable.name,
      grantedAt: CloudComputerGrantTable.created_at,
      grantedByMemberId: CloudComputerGrantTable.created_by_member_id,
    })
    .from(CloudComputerGrantTable)
    .innerJoin(MemberTable, activeGrantee())
    .leftJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .leftJoin(PersonalAgentTable, and(eq(PersonalAgentTable.member_id, MemberTable.id), eq(PersonalAgentTable.organization_id, organizationId)))
    .where(and(
      eq(CloudComputerGrantTable.organization_id, organizationId),
      eq(CloudComputerGrantTable.worker_id, computerId),
      memberId ? eq(CloudComputerGrantTable.member_id, memberId) : undefined,
    ))
    .orderBy(asc(CloudComputerGrantTable.created_at), asc(CloudComputerGrantTable.id))
  return rows.map((row) => {
    const agent = row.sponsorMemberId !== null
    return {
      memberId: row.memberId,
      kind: agent ? "agent" : "member",
      name: agent ? row.agentName : row.userName,
      email: agent ? null : row.email,
      agentId: agent ? row.agentId : null,
      grantedAt: row.grantedAt.toISOString(),
      grantedByMemberId: row.grantedByMemberId,
    }
  })
}

async function resolveTarget(organizationId: OrganizationId, target: GrantTarget): Promise<{ ok: true; memberId: MemberId } | { ok: false; reason: TargetRefusal }> {
  const missing = "agentId" in target ? "agent_not_found" : "member_not_found"
  let memberId: MemberId
  if ("agentId" in target) {
    const [agent] = await db.$primary
      .select({ memberId: PersonalAgentTable.member_id, state: PersonalAgentTable.state })
      .from(PersonalAgentTable)
      .where(and(eq(PersonalAgentTable.id, target.agentId), eq(PersonalAgentTable.organization_id, organizationId)))
      .limit(1)
    if (!agent?.memberId || agent.state !== "active") return { ok: false, reason: missing }
    memberId = agent.memberId
  } else {
    memberId = target.memberId
  }
  const [member] = await db.$primary
    .select({ id: MemberTable.id, userId: MemberTable.userId, sponsorMemberId: MemberTable.sponsorMemberId })
    .from(MemberTable)
    .where(and(
      eq(MemberTable.organizationId, organizationId),
      eq(MemberTable.id, memberId),
      isNull(MemberTable.removedAt),
      eq(MemberTable.isSetupAgent, false),
    ))
    .limit(1)
  if (!member) return { ok: false, reason: missing }
  if (member.sponsorMemberId !== null) {
    const [agent] = await db.$primary
      .select({ id: PersonalAgentTable.id })
      .from(PersonalAgentTable)
      .where(and(
        eq(PersonalAgentTable.member_id, member.id),
        eq(PersonalAgentTable.organization_id, organizationId),
        eq(PersonalAgentTable.state, "active"),
      ))
      .limit(1)
    return agent ? { ok: true, memberId: member.id } : { ok: false, reason: missing }
  }
  if ("agentId" in target) return { ok: false, reason: missing }
  if (member.userId === null) return { ok: false, reason: "member_not_joined" }
  return { ok: true, memberId: member.id }
}

export async function grantSharedCloudComputer(input: {
  organizationId: OrganizationId
  computerId: WorkerId
  target: GrantTarget
  actorMemberId: MemberId
  includeSize: boolean
}): Promise<SharedComputerGrantOutcome> {
  const found = await findSharedComputer(input.organizationId, input.computerId)
  if (!found.ok) return found
  const target = await resolveTarget(input.organizationId, input.target)
  if (!target.ok) return target

  const [existing] = await grantsOf(input.organizationId, input.computerId, target.memberId)
  let result: "granted" | "exists" = existing ? "exists" : "granted"
  if (!existing) {
    try {
      await db.insert(CloudComputerGrantTable).values({
        id: createDenTypeId("cloudComputerGrant"),
        organization_id: input.organizationId,
        worker_id: input.computerId,
        member_id: target.memberId,
        created_by_member_id: input.actorMemberId,
      })
    } catch (error) {
      if (!duplicateEntry(error)) throw error
      result = "exists"
    }
  }
  const [grant] = existing ? [existing] : await grantsOf(input.organizationId, input.computerId, target.memberId)
  if (!grant) throw new Error("grant was not stored")
  return { ok: true, result, computer: await viewOne(input.organizationId, found.row, input.includeSize), grant }
}

export async function revokeSharedCloudComputer(input: {
  organizationId: OrganizationId
  computerId: WorkerId
  memberId: MemberId
  includeSize: boolean
}): Promise<SharedComputerRevokeOutcome> {
  const found = await findSharedComputer(input.organizationId, input.computerId)
  if (!found.ok) return found
  const where = and(
    eq(CloudComputerGrantTable.organization_id, input.organizationId),
    eq(CloudComputerGrantTable.worker_id, input.computerId),
    eq(CloudComputerGrantTable.member_id, input.memberId),
  )
  const [existing] = await db.$primary.select({ id: CloudComputerGrantTable.id }).from(CloudComputerGrantTable).where(where).limit(1)
  if (existing) await db.delete(CloudComputerGrantTable).where(where)
  return {
    ok: true,
    result: existing ? "revoked" : "not_granted",
    computer: await viewOne(input.organizationId, found.row, input.includeSize),
    memberId: input.memberId,
  }
}

export async function listSharedCloudComputerGrants(input: {
  organizationId: OrganizationId
  computerId: WorkerId
  includeSize: boolean
}): Promise<SharedComputerGrantsOutcome> {
  const found = await findSharedComputer(input.organizationId, input.computerId)
  if (!found.ok) return found
  const [grants, teams] = await Promise.all([grantsOf(input.organizationId, input.computerId), teamGrantsOf(input.organizationId, input.computerId)])
  return { ok: true, computer: view(found.row, grants.length, teams.length, input.includeSize), grants, teams }
}

async function teamGrantsOf(organizationId: OrganizationId, computerId: WorkerId, teamId?: TeamId): Promise<SharedComputerTeamGrant[]> {
  const rows = await db.$primary
    .select({
      teamId: CloudComputerTeamGrantTable.team_id,
      name: TeamTable.name,
      grantedAt: CloudComputerTeamGrantTable.created_at,
      grantedByMemberId: CloudComputerTeamGrantTable.created_by_member_id,
    })
    .from(CloudComputerTeamGrantTable)
    .innerJoin(TeamTable, grantedTeam())
    .where(and(
      eq(CloudComputerTeamGrantTable.organization_id, organizationId),
      eq(CloudComputerTeamGrantTable.worker_id, computerId),
      teamId ? eq(CloudComputerTeamGrantTable.team_id, teamId) : undefined,
    ))
    .orderBy(asc(TeamTable.name), asc(CloudComputerTeamGrantTable.id))
  const teamIds = rows.map((row) => row.teamId)
  const counted = teamIds.length === 0 ? [] : await db.$primary
    .select({ teamId: TeamMemberTable.teamId, members: count() })
    .from(TeamMemberTable)
    .innerJoin(MemberTable, and(
      eq(MemberTable.id, TeamMemberTable.orgMembershipId),
      eq(MemberTable.organizationId, organizationId),
      isNull(MemberTable.removedAt),
      eq(MemberTable.isSetupAgent, false),
    ))
    .where(inArray(TeamMemberTable.teamId, teamIds))
    .groupBy(TeamMemberTable.teamId)
  const members = new Map(counted.map((row) => [row.teamId, Number(row.members)]))
  return rows.map((row) => ({
    teamId: row.teamId,
    name: row.name,
    members: members.get(row.teamId) ?? 0,
    grantedAt: row.grantedAt.toISOString(),
    grantedByMemberId: row.grantedByMemberId,
  }))
}

export async function grantSharedCloudComputerToTeam(input: {
  organizationId: OrganizationId
  computerId: WorkerId
  teamId: TeamId
  actorMemberId: MemberId
  includeSize: boolean
}): Promise<SharedComputerTeamGrantOutcome> {
  const found = await findSharedComputer(input.organizationId, input.computerId)
  if (!found.ok) return found
  const [team] = await db.$primary.select({ id: TeamTable.id }).from(TeamTable)
    .where(and(eq(TeamTable.id, input.teamId), eq(TeamTable.organizationId, input.organizationId)))
    .limit(1)
  if (!team) return { ok: false, reason: "team_not_found" }

  const [existing] = await teamGrantsOf(input.organizationId, input.computerId, input.teamId)
  let result: "granted" | "exists" = existing ? "exists" : "granted"
  if (!existing) {
    try {
      await db.insert(CloudComputerTeamGrantTable).values({
        id: createDenTypeId("cloudComputerTeamGrant"),
        organization_id: input.organizationId,
        worker_id: input.computerId,
        team_id: input.teamId,
        created_by_member_id: input.actorMemberId,
      })
    } catch (error) {
      if (!duplicateEntry(error)) throw error
      result = "exists"
    }
  }
  const [grant] = existing ? [existing] : await teamGrantsOf(input.organizationId, input.computerId, input.teamId)
  if (!grant) throw new Error("team grant was not stored")
  return { ok: true, result, computer: await viewOne(input.organizationId, found.row, input.includeSize), grant }
}

export async function revokeSharedCloudComputerFromTeam(input: {
  organizationId: OrganizationId
  computerId: WorkerId
  teamId: TeamId
  includeSize: boolean
}): Promise<SharedComputerTeamRevokeOutcome> {
  const found = await findSharedComputer(input.organizationId, input.computerId)
  if (!found.ok) return found
  const where = and(
    eq(CloudComputerTeamGrantTable.organization_id, input.organizationId),
    eq(CloudComputerTeamGrantTable.worker_id, input.computerId),
    eq(CloudComputerTeamGrantTable.team_id, input.teamId),
  )
  const [existing] = await db.$primary.select({ id: CloudComputerTeamGrantTable.id }).from(CloudComputerTeamGrantTable).where(where).limit(1)
  if (existing) await db.delete(CloudComputerTeamGrantTable).where(where)
  return {
    ok: true,
    result: existing ? "revoked" : "not_granted",
    computer: await viewOne(input.organizationId, found.row, input.includeSize),
    teamId: input.teamId,
  }
}
