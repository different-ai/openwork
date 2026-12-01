import { createHash } from "node:crypto"
import { and, asc, count, eq, inArray, isNull, sql } from "@openwork-ee/den-db/drizzle"
import {
  AuthUserTable,
  ManagedOpencodeConfigAssignmentTable,
  ManagedOpencodeConfigDeliveryTable,
  ManagedOpencodeConfigTable,
  MemberTable,
  TeamMemberTable,
  TeamTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import {
  MANAGED_OPENCODE_CONFIG_MAX_PER_ORGANIZATION,
  MANAGED_OPENCODE_CONFIG_REPLACED_ACTIONS,
  checkManagedOpencodeConfig,
  type ManagedOpencodeConfigAssignment,
  type ManagedOpencodeConfigDocument,
  type ManagedOpencodeConfigIssue,
  type ManagedOpencodeConfigMemberStatus,
  type ManagedOpencodeConfigRecord,
} from "@openwork/types/den/managed-opencode-config"
import { db } from "./db.js"

type OrganizationId = DenTypeId<"organization">
type TeamId = DenTypeId<"team">
type MemberId = DenTypeId<"member">
type ConfigId = DenTypeId<"managedOpencodeConfig">
type Database = typeof db | typeof db.$primary | Parameters<Parameters<typeof db["transaction"]>[0]>[0]
type ConfigRow = typeof ManagedOpencodeConfigTable.$inferSelect

const EVERYONE = "everyone"
const DELIVERY_REFRESH_MS = 10 * 60 * 1000

export type ManagedOpencodeConfigTarget = { everyone: true } | { teamId: TeamId } | { memberId: MemberId }

export type ManagedOpencodeConfigPublishOutcome =
  | { ok: true; result: "created" | "updated" | "unchanged"; config: ManagedOpencodeConfigRecord }
  | { ok: false; reason: "invalid"; issues: ManagedOpencodeConfigIssue[] }
  | { ok: false; reason: "too_many" }

export type ManagedOpencodeConfigAssignOutcome =
  | { ok: true; result: "assigned" | "replaced" | "updated" | "exists"; assignment: ManagedOpencodeConfigAssignment; replaced: string | null }
  | { ok: false; reason: "config_not_found" | "team_not_found" | "member_not_found" | "member_not_joined" }

export type ManagedOpencodeConfigUnassignOutcome =
  | { ok: true; result: "unassigned" | "not_assigned"; config: string | null; configId: ConfigId | null }

export type ManagedOpencodeConfigRemoveOutcome =
  | { ok: true; result: "removed" | "not_found"; configId: ConfigId | null }
  | { ok: false; reason: "still_assigned"; assignments: number }

export type ResolvedManagedOpencodeConfig = {
  id: ConfigId
  name: string
  hash: string
  version: number
  source: string
  config: ManagedOpencodeConfigDocument
  locked: boolean
}

function contentHash(canonical: string): string {
  return createHash("sha256").update(canonical).digest("hex")
}

function isDuplicate(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ER_DUP_ENTRY"
}

async function assignmentCounts(organizationId: OrganizationId): Promise<Map<ConfigId, number>> {
  const rows = await db.$primary
    .select({ configId: ManagedOpencodeConfigAssignmentTable.config_id, total: count(ManagedOpencodeConfigAssignmentTable.id) })
    .from(ManagedOpencodeConfigAssignmentTable)
    .where(eq(ManagedOpencodeConfigAssignmentTable.organization_id, organizationId))
    .groupBy(ManagedOpencodeConfigAssignmentTable.config_id)
  return new Map(rows.map((row) => [row.configId, Number(row.total)]))
}

async function memberLabels(organizationId: OrganizationId, memberIds: MemberId[]): Promise<Map<MemberId, { name: string; email: string }>> {
  if (memberIds.length === 0) return new Map()
  const rows = await db.$primary
    .select({ id: MemberTable.id, name: AuthUserTable.name, email: AuthUserTable.email })
    .from(MemberTable)
    .leftJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(eq(MemberTable.organizationId, organizationId), inArray(MemberTable.id, memberIds)))
  return new Map(rows.map((row) => [row.id, { name: row.name ?? "", email: row.email ?? "" }]))
}

function record(row: ConfigRow, assignments: number, updatedBy: string | null): ManagedOpencodeConfigRecord {
  const checked = checkManagedOpencodeConfig(row.content)
  return {
    id: row.id,
    name: row.name,
    hash: row.content_hash,
    sizeBytes: row.size_bytes,
    version: row.version,
    summary: checked.ok
      ? checked.summary
      : { keys: [], permissionRules: 0, policyRules: 0, providers: [], plugins: 0, mcpServers: [], runsCode: false, redirectsModels: false },
    updatedAt: row.updated_at.toISOString(),
    updatedBy,
    assignments,
  }
}

async function findConfig(database: Database, organizationId: OrganizationId, name: string): Promise<ConfigRow | null> {
  const [row] = await database
    .select()
    .from(ManagedOpencodeConfigTable)
    .where(and(eq(ManagedOpencodeConfigTable.organization_id, organizationId), eq(ManagedOpencodeConfigTable.name, name)))
    .limit(1)
  return row ?? null
}

async function describe(organizationId: OrganizationId, row: ConfigRow): Promise<ManagedOpencodeConfigRecord> {
  const [counts, labels] = await Promise.all([
    assignmentCounts(organizationId),
    memberLabels(organizationId, [row.updated_by_member_id]),
  ])
  return record(row, counts.get(row.id) ?? 0, labels.get(row.updated_by_member_id)?.email || null)
}

export function checkManagedOpencodeConfigDocument(document: unknown) {
  const checked = checkManagedOpencodeConfig(document)
  return checked.ok ? { ...checked, hash: contentHash(checked.canonical) } : checked
}

export async function publishManagedOpencodeConfig(input: {
  organizationId: OrganizationId
  name: string
  document: unknown
  actorMemberId: MemberId
}): Promise<ManagedOpencodeConfigPublishOutcome> {
  const checked = checkManagedOpencodeConfig(input.document)
  if (!checked.ok) return { ok: false, reason: "invalid", issues: checked.issues }
  const hash = contentHash(checked.canonical)
  const write = () => db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(ManagedOpencodeConfigTable)
      .where(and(eq(ManagedOpencodeConfigTable.organization_id, input.organizationId), eq(ManagedOpencodeConfigTable.name, input.name)))
      .limit(1)
      .for("update")
    if (existing) {
      if (existing.content_hash === hash) return { result: "unchanged" as const, id: existing.id }
      await tx
        .update(ManagedOpencodeConfigTable)
        .set({
          content: checked.config,
          content_hash: hash,
          size_bytes: checked.sizeBytes,
          version: existing.version + 1,
          updated_by_member_id: input.actorMemberId,
        })
        .where(eq(ManagedOpencodeConfigTable.id, existing.id))
      return { result: "updated" as const, id: existing.id }
    }
    const [total] = await tx
      .select({ total: count(ManagedOpencodeConfigTable.id) })
      .from(ManagedOpencodeConfigTable)
      .where(eq(ManagedOpencodeConfigTable.organization_id, input.organizationId))
    if (Number(total?.total ?? 0) >= MANAGED_OPENCODE_CONFIG_MAX_PER_ORGANIZATION) return { result: "too_many" as const, id: null }
    const id = createDenTypeId("managedOpencodeConfig")
    await tx.insert(ManagedOpencodeConfigTable).values({
      id,
      organization_id: input.organizationId,
      name: input.name,
      content: checked.config,
      content_hash: hash,
      size_bytes: checked.sizeBytes,
      version: 1,
      created_by_member_id: input.actorMemberId,
      updated_by_member_id: input.actorMemberId,
    })
    return { result: "created" as const, id }
  })
  let written: Awaited<ReturnType<typeof write>>
  try {
    written = await write()
  } catch (error) {
    if (!isDuplicate(error)) throw error
    written = await write()
  }
  if (written.result === "too_many") return { ok: false, reason: "too_many" }
  const row = await findConfig(db.$primary, input.organizationId, input.name)
  if (!row) throw new Error("managed OpenCode config missing after publish")
  return { ok: true, result: written.result, config: await describe(input.organizationId, row) }
}

async function assignmentsOf(organizationId: OrganizationId): Promise<Array<ManagedOpencodeConfigAssignment & { configId: ConfigId }>> {
  const rows = await db.$primary
    .select({
      configId: ManagedOpencodeConfigAssignmentTable.config_id,
      config: ManagedOpencodeConfigTable.name,
      scopeKey: ManagedOpencodeConfigAssignmentTable.scope_key,
      teamId: ManagedOpencodeConfigAssignmentTable.team_id,
      memberId: ManagedOpencodeConfigAssignmentTable.member_id,
      teamName: TeamTable.name,
      assignedAt: ManagedOpencodeConfigAssignmentTable.created_at,
      locked: ManagedOpencodeConfigAssignmentTable.locked,
    })
    .from(ManagedOpencodeConfigAssignmentTable)
    .innerJoin(ManagedOpencodeConfigTable, and(
      eq(ManagedOpencodeConfigTable.id, ManagedOpencodeConfigAssignmentTable.config_id),
      eq(ManagedOpencodeConfigTable.organization_id, organizationId),
    ))
    .leftJoin(TeamTable, and(eq(TeamTable.id, ManagedOpencodeConfigAssignmentTable.team_id), eq(TeamTable.organizationId, organizationId)))
    .where(eq(ManagedOpencodeConfigAssignmentTable.organization_id, organizationId))
    .orderBy(asc(ManagedOpencodeConfigAssignmentTable.created_at), asc(ManagedOpencodeConfigAssignmentTable.id))
  const labels = await memberLabels(organizationId, rows.flatMap((row) => row.memberId ? [row.memberId] : []))
  return rows.flatMap((row): Array<ManagedOpencodeConfigAssignment & { configId: ConfigId }> => {
    if (row.scopeKey === EVERYONE) {
      return [{ configId: row.configId, scope: "everyone" as const, teamId: null, memberId: null, label: "Everyone", config: row.config, assignedAt: row.assignedAt.toISOString(), locked: row.locked }]
    }
    if (row.teamId) {
      if (row.teamName === null) return []
      return [{ configId: row.configId, scope: "team" as const, teamId: row.teamId, memberId: null, label: row.teamName, config: row.config, assignedAt: row.assignedAt.toISOString(), locked: row.locked }]
    }
    if (!row.memberId) return []
    const member = labels.get(row.memberId)
    return [{ configId: row.configId, scope: "member" as const, teamId: null, memberId: row.memberId, label: member?.email || member?.name || row.memberId, config: row.config, assignedAt: row.assignedAt.toISOString(), locked: row.locked }]
  })
}

export async function listManagedOpencodeConfigs(organizationId: OrganizationId): Promise<{
  configs: ManagedOpencodeConfigRecord[]
  assignments: ManagedOpencodeConfigAssignment[]
}> {
  const rows = await db.$primary
    .select()
    .from(ManagedOpencodeConfigTable)
    .where(eq(ManagedOpencodeConfigTable.organization_id, organizationId))
    .orderBy(asc(ManagedOpencodeConfigTable.name))
  const [assignments, labels] = await Promise.all([
    assignmentsOf(organizationId),
    memberLabels(organizationId, rows.map((row) => row.updated_by_member_id)),
  ])
  return {
    configs: rows.map((row) => record(
      row,
      assignments.filter((entry) => entry.configId === row.id).length,
      labels.get(row.updated_by_member_id)?.email || null,
    )),
    assignments: assignments.map(({ configId: _configId, ...assignment }) => assignment),
  }
}

export async function readManagedOpencodeConfig(organizationId: OrganizationId, name: string): Promise<{
  config: ManagedOpencodeConfigRecord
  content: ManagedOpencodeConfigDocument
  assignments: ManagedOpencodeConfigAssignment[]
} | null> {
  const row = await findConfig(db.$primary, organizationId, name)
  if (!row) return null
  const assignments = (await assignmentsOf(organizationId)).filter((entry) => entry.configId === row.id)
  const labels = await memberLabels(organizationId, [row.updated_by_member_id])
  return {
    config: record(row, assignments.length, labels.get(row.updated_by_member_id)?.email || null),
    content: row.content,
    assignments: assignments.map(({ configId: _configId, ...assignment }) => assignment),
  }
}

export async function removeManagedOpencodeConfig(organizationId: OrganizationId, name: string): Promise<ManagedOpencodeConfigRemoveOutcome> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: ManagedOpencodeConfigTable.id })
      .from(ManagedOpencodeConfigTable)
      .where(and(eq(ManagedOpencodeConfigTable.organization_id, organizationId), eq(ManagedOpencodeConfigTable.name, name)))
      .limit(1)
      .for("update")
    if (!row) return { ok: true, result: "not_found", configId: null }
    const [assigned] = await tx
      .select({ total: count(ManagedOpencodeConfigAssignmentTable.id) })
      .from(ManagedOpencodeConfigAssignmentTable)
      .where(eq(ManagedOpencodeConfigAssignmentTable.config_id, row.id))
    const assignments = Number(assigned?.total ?? 0)
    if (assignments > 0) return { ok: false, reason: "still_assigned", assignments }
    await tx.delete(ManagedOpencodeConfigDeliveryTable).where(eq(ManagedOpencodeConfigDeliveryTable.config_id, row.id))
    await tx.delete(ManagedOpencodeConfigTable).where(eq(ManagedOpencodeConfigTable.id, row.id))
    return { ok: true, result: "removed", configId: row.id }
  })
}

type ResolvedTarget = { scopeKey: string; teamId: TeamId | null; memberId: MemberId | null; label: string; scope: "everyone" | "team" | "member" }

async function resolveTarget(
  organizationId: OrganizationId,
  target: ManagedOpencodeConfigTarget,
): Promise<{ ok: true; target: ResolvedTarget } | { ok: false; reason: "team_not_found" | "member_not_found" | "member_not_joined" }> {
  if ("everyone" in target) return { ok: true, target: { scopeKey: EVERYONE, teamId: null, memberId: null, label: "Everyone", scope: "everyone" } }
  if ("teamId" in target) {
    const [team] = await db.$primary
      .select({ id: TeamTable.id, name: TeamTable.name })
      .from(TeamTable)
      .where(and(eq(TeamTable.organizationId, organizationId), eq(TeamTable.id, target.teamId)))
      .limit(1)
    if (!team) return { ok: false, reason: "team_not_found" }
    return { ok: true, target: { scopeKey: team.id, teamId: team.id, memberId: null, label: team.name, scope: "team" } }
  }
  const [member] = await db.$primary
    .select({ id: MemberTable.id, userId: MemberTable.userId, name: AuthUserTable.name, email: AuthUserTable.email })
    .from(MemberTable)
    .leftJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(
      eq(MemberTable.organizationId, organizationId),
      eq(MemberTable.id, target.memberId),
      isNull(MemberTable.removedAt),
      isNull(MemberTable.sponsorMemberId),
      eq(MemberTable.isSetupAgent, false),
    ))
    .limit(1)
  if (!member) return { ok: false, reason: "member_not_found" }
  if (member.userId === null) return { ok: false, reason: "member_not_joined" }
  return { ok: true, target: { scopeKey: member.id, teamId: null, memberId: member.id, label: member.email || member.name || member.id, scope: "member" } }
}

export async function assignManagedOpencodeConfig(input: {
  organizationId: OrganizationId
  name: string
  target: ManagedOpencodeConfigTarget
  actorMemberId: MemberId
  lock?: boolean
}): Promise<ManagedOpencodeConfigAssignOutcome> {
  const config = await findConfig(db.$primary, input.organizationId, input.name)
  if (!config) return { ok: false, reason: "config_not_found" }
  const resolved = await resolveTarget(input.organizationId, input.target)
  if (!resolved.ok) return resolved
  const target = resolved.target
  const write = () => db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: ManagedOpencodeConfigAssignmentTable.id, configId: ManagedOpencodeConfigAssignmentTable.config_id, createdAt: ManagedOpencodeConfigAssignmentTable.created_at, locked: ManagedOpencodeConfigAssignmentTable.locked })
      .from(ManagedOpencodeConfigAssignmentTable)
      .where(and(
        eq(ManagedOpencodeConfigAssignmentTable.organization_id, input.organizationId),
        eq(ManagedOpencodeConfigAssignmentTable.scope_key, target.scopeKey),
      ))
      .limit(1)
      .for("update")
    const locked = input.lock ?? existing?.locked ?? false
    if (existing?.configId === config.id && existing.locked === locked) return { result: "exists" as const, replaced: null, assignedAt: existing.createdAt, locked }
    if (existing?.configId === config.id) {
      await tx.update(ManagedOpencodeConfigAssignmentTable).set({ locked }).where(eq(ManagedOpencodeConfigAssignmentTable.id, existing.id))
      return { result: "updated" as const, replaced: null, assignedAt: existing.createdAt, locked }
    }
    const now = new Date()
    if (existing) {
      const [previous] = await tx
        .select({ name: ManagedOpencodeConfigTable.name })
        .from(ManagedOpencodeConfigTable)
        .where(eq(ManagedOpencodeConfigTable.id, existing.configId))
        .limit(1)
      await tx
        .update(ManagedOpencodeConfigAssignmentTable)
        .set({ config_id: config.id, created_by_member_id: input.actorMemberId, created_at: now, locked })
        .where(eq(ManagedOpencodeConfigAssignmentTable.id, existing.id))
      return { result: "replaced" as const, replaced: previous?.name ?? null, assignedAt: now, locked }
    }
    await tx.insert(ManagedOpencodeConfigAssignmentTable).values({
      id: createDenTypeId("managedOpencodeConfigAssignment"),
      organization_id: input.organizationId,
      config_id: config.id,
      scope_key: target.scopeKey,
      team_id: target.teamId,
      member_id: target.memberId,
      created_by_member_id: input.actorMemberId,
      created_at: now,
      locked,
    })
    return { result: "assigned" as const, replaced: null, assignedAt: now, locked }
  })
  let written: Awaited<ReturnType<typeof write>>
  try {
    written = await write()
  } catch (error) {
    if (!isDuplicate(error)) throw error
    written = await write()
  }
  return {
    ok: true,
    result: written.result,
    replaced: written.replaced,
    assignment: {
      scope: target.scope,
      teamId: target.teamId,
      memberId: target.memberId,
      label: target.label,
      config: config.name,
      assignedAt: written.assignedAt.toISOString(),
      locked: written.locked,
    },
  }
}

export async function unassignManagedOpencodeConfig(input: {
  organizationId: OrganizationId
  target: ManagedOpencodeConfigTarget
}): Promise<ManagedOpencodeConfigUnassignOutcome> {
  let scopeKey: string
  if ("everyone" in input.target) scopeKey = EVERYONE
  else if ("teamId" in input.target) scopeKey = input.target.teamId
  else scopeKey = input.target.memberId
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: ManagedOpencodeConfigAssignmentTable.id, configId: ManagedOpencodeConfigAssignmentTable.config_id, name: ManagedOpencodeConfigTable.name })
      .from(ManagedOpencodeConfigAssignmentTable)
      .innerJoin(ManagedOpencodeConfigTable, eq(ManagedOpencodeConfigTable.id, ManagedOpencodeConfigAssignmentTable.config_id))
      .where(and(
        eq(ManagedOpencodeConfigAssignmentTable.organization_id, input.organizationId),
        eq(ManagedOpencodeConfigAssignmentTable.scope_key, scopeKey),
      ))
      .limit(1)
      .for("update")
    if (!existing) return { ok: true, result: "not_assigned", config: null, configId: null }
    await tx.delete(ManagedOpencodeConfigAssignmentTable).where(eq(ManagedOpencodeConfigAssignmentTable.id, existing.id))
    return { ok: true, result: "unassigned", config: existing.name, configId: existing.configId }
  })
}

type AssignmentRow = { configId: ConfigId; scopeKey: string; teamId: TeamId | null; memberId: MemberId | null; locked: boolean }

function pickAssignment(
  assignments: readonly AssignmentRow[],
  memberId: MemberId,
  teams: readonly { id: TeamId; name: string }[],
): { configId: ConfigId; source: string; locked: boolean } | null {
  const own = assignments.find((entry) => entry.memberId === memberId)
  if (own) return { configId: own.configId, source: "You", locked: own.locked }
  const ordered = [...teams].sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
  for (const team of ordered) {
    const assigned = assignments.find((entry) => entry.teamId === team.id)
    if (assigned) return { configId: assigned.configId, source: team.name, locked: assigned.locked }
  }
  const everyone = assignments.find((entry) => entry.scopeKey === EVERYONE)
  return everyone ? { configId: everyone.configId, source: "Everyone", locked: everyone.locked } : null
}

async function assignmentRows(organizationId: OrganizationId): Promise<AssignmentRow[]> {
  return db
    .select({
      configId: ManagedOpencodeConfigAssignmentTable.config_id,
      scopeKey: ManagedOpencodeConfigAssignmentTable.scope_key,
      teamId: ManagedOpencodeConfigAssignmentTable.team_id,
      memberId: ManagedOpencodeConfigAssignmentTable.member_id,
      locked: ManagedOpencodeConfigAssignmentTable.locked,
    })
    .from(ManagedOpencodeConfigAssignmentTable)
    .where(eq(ManagedOpencodeConfigAssignmentTable.organization_id, organizationId))
}

export async function resolveManagedOpencodeConfigForMember(input: {
  organizationId: OrganizationId
  memberId: MemberId
  teams: readonly { id: TeamId; name: string }[]
}): Promise<ResolvedManagedOpencodeConfig | null> {
  const assignments = await assignmentRows(input.organizationId)
  if (assignments.length === 0) return null
  const picked = pickAssignment(assignments, input.memberId, input.teams)
  if (!picked) return null
  const [row] = await db
    .select()
    .from(ManagedOpencodeConfigTable)
    .where(and(eq(ManagedOpencodeConfigTable.organization_id, input.organizationId), eq(ManagedOpencodeConfigTable.id, picked.configId)))
    .limit(1)
  if (!row) return null
  const checked = checkManagedOpencodeConfig(row.content)
  if (!checked.ok) return null
  return { id: row.id, name: row.name, hash: row.content_hash, version: row.version, source: picked.source, config: checked.config, locked: picked.locked }
}

export function withoutManagedOpencodeConfigActions<T extends { action: string }>(rules: readonly T[]): T[] {
  const replaced: readonly string[] = MANAGED_OPENCODE_CONFIG_REPLACED_ACTIONS
  return rules.filter((rule) => !replaced.includes(rule.action))
}

export async function recordManagedOpencodeConfigDelivery(input: {
  organizationId: OrganizationId
  memberId: MemberId
  config: ResolvedManagedOpencodeConfig
  appliedHash: string | null
  restored?: boolean
  now?: Date
}): Promise<void> {
  const now = input.now ?? new Date()
  const applied = input.appliedHash === input.config.hash
  const restored = input.restored === true && input.config.locked
  const [existing] = await db.$primary
    .select()
    .from(ManagedOpencodeConfigDeliveryTable)
    .where(and(
      eq(ManagedOpencodeConfigDeliveryTable.organization_id, input.organizationId),
      eq(ManagedOpencodeConfigDeliveryTable.member_id, input.memberId),
    ))
    .limit(1)
  if (!existing) {
    try {
      await db.insert(ManagedOpencodeConfigDeliveryTable).values({
        id: createDenTypeId("managedOpencodeConfigDelivery"),
        organization_id: input.organizationId,
        member_id: input.memberId,
        config_id: input.config.id,
        delivered_hash: input.config.hash,
        delivered_version: input.config.version,
        delivered_at: now,
        applied_hash: applied ? input.config.hash : null,
        applied_at: applied ? now : null,
        restored_at: restored ? now : null,
        restored_count: restored ? 1 : 0,
      })
    } catch (error) {
      if (!isDuplicate(error)) throw error
    }
    return
  }
  const sameDelivery = existing.config_id === input.config.id && existing.delivered_hash === input.config.hash
  const sameApplied = applied ? existing.applied_hash === input.config.hash : true
  const fresh = now.getTime() - existing.delivered_at.getTime() < DELIVERY_REFRESH_MS
  if (sameDelivery && sameApplied && fresh && !restored) return
  await db
    .update(ManagedOpencodeConfigDeliveryTable)
    .set({
      config_id: input.config.id,
      delivered_hash: input.config.hash,
      delivered_version: input.config.version,
      delivered_at: now,
      ...(applied
        ? { applied_hash: input.config.hash, applied_at: existing.applied_hash === input.config.hash ? existing.applied_at ?? now : now }
        : sameDelivery ? {} : { applied_hash: null, applied_at: null }),
      ...(restored ? { restored_at: now, restored_count: sql`${ManagedOpencodeConfigDeliveryTable.restored_count} + 1` } : {}),
    })
    .where(eq(ManagedOpencodeConfigDeliveryTable.id, existing.id))
}

export async function managedOpencodeConfigStatus(organizationId: OrganizationId, name?: string): Promise<ManagedOpencodeConfigMemberStatus[]> {
  const [assignments, configs] = await Promise.all([
    assignmentRows(organizationId),
    db.$primary.select({
      id: ManagedOpencodeConfigTable.id,
      name: ManagedOpencodeConfigTable.name,
      hash: ManagedOpencodeConfigTable.content_hash,
      version: ManagedOpencodeConfigTable.version,
    }).from(ManagedOpencodeConfigTable).where(eq(ManagedOpencodeConfigTable.organization_id, organizationId)),
  ])
  if (assignments.length === 0) return []
  const byId = new Map(configs.map((config) => [config.id, config]))
  const [members, memberships, deliveries] = await Promise.all([
    db.$primary
      .select({ id: MemberTable.id, name: AuthUserTable.name, email: AuthUserTable.email })
      .from(MemberTable)
      .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
      .where(and(
        eq(MemberTable.organizationId, organizationId),
        isNull(MemberTable.removedAt),
        isNull(MemberTable.sponsorMemberId),
        eq(MemberTable.isSetupAgent, false),
      ))
      .orderBy(asc(AuthUserTable.email), asc(MemberTable.id)),
    db.$primary
      .select({ memberId: TeamMemberTable.orgMembershipId, teamId: TeamTable.id, teamName: TeamTable.name })
      .from(TeamMemberTable)
      .innerJoin(TeamTable, eq(TeamTable.id, TeamMemberTable.teamId))
      .where(eq(TeamTable.organizationId, organizationId)),
    db.$primary
      .select()
      .from(ManagedOpencodeConfigDeliveryTable)
      .where(eq(ManagedOpencodeConfigDeliveryTable.organization_id, organizationId)),
  ])
  const teamsByMember = new Map<MemberId, { id: TeamId; name: string }[]>()
  for (const membership of memberships) {
    if (!membership.memberId) continue
    const list = teamsByMember.get(membership.memberId) ?? []
    list.push({ id: membership.teamId, name: membership.teamName })
    teamsByMember.set(membership.memberId, list)
  }
  const deliveryByMember = new Map(deliveries.map((delivery) => [delivery.member_id, delivery]))
  return members.flatMap((member) => {
    const picked = pickAssignment(assignments, member.id, teamsByMember.get(member.id) ?? [])
    const config = picked ? byId.get(picked.configId) : undefined
    if (!picked || !config) return []
    if (name !== undefined && config.name !== name) return []
    const delivery = deliveryByMember.get(member.id)
    const current = delivery?.config_id === config.id ? delivery : undefined
    const state: ManagedOpencodeConfigMemberStatus["state"] = !delivery
      ? "waiting"
      : current?.applied_hash === config.hash
        ? "applied"
        : current?.delivered_hash === config.hash
          ? "delivered"
          : "outdated"
    return [{
      memberId: member.id,
      name: member.name ?? "",
      email: member.email ?? "",
      config: config.name,
      via: picked.source === "You" ? "Member" : picked.source,
      state,
      version: config.version,
      deliveredVersion: current?.delivered_version ?? null,
      deliveredAt: delivery ? delivery.delivered_at.toISOString() : null,
      appliedAt: current?.applied_hash === config.hash && current.applied_at ? current.applied_at.toISOString() : null,
      locked: picked.locked,
      changedLocallyAt: delivery?.restored_at ? delivery.restored_at.toISOString() : null,
      localChanges: delivery?.restored_count ?? 0,
    }]
  })
}

export async function deleteMemberManagedOpencodeConfig(database: Database, organizationId: OrganizationId, memberId: MemberId): Promise<void> {
  await database.delete(ManagedOpencodeConfigAssignmentTable).where(and(
    eq(ManagedOpencodeConfigAssignmentTable.organization_id, organizationId),
    eq(ManagedOpencodeConfigAssignmentTable.member_id, memberId),
  ))
  await database.delete(ManagedOpencodeConfigDeliveryTable).where(and(
    eq(ManagedOpencodeConfigDeliveryTable.organization_id, organizationId),
    eq(ManagedOpencodeConfigDeliveryTable.member_id, memberId),
  ))
}

export async function deleteTeamManagedOpencodeConfig(database: Database, organizationId: OrganizationId, teamId: TeamId): Promise<void> {
  await database.delete(ManagedOpencodeConfigAssignmentTable).where(and(
    eq(ManagedOpencodeConfigAssignmentTable.organization_id, organizationId),
    eq(ManagedOpencodeConfigAssignmentTable.team_id, teamId),
  ))
}

export async function deleteOrganizationManagedOpencodeConfigs(database: Database, organizationId: OrganizationId): Promise<void> {
  await database.delete(ManagedOpencodeConfigDeliveryTable).where(eq(ManagedOpencodeConfigDeliveryTable.organization_id, organizationId))
  await database.delete(ManagedOpencodeConfigAssignmentTable).where(eq(ManagedOpencodeConfigAssignmentTable.organization_id, organizationId))
  await database.delete(ManagedOpencodeConfigTable).where(eq(ManagedOpencodeConfigTable.organization_id, organizationId))
}
