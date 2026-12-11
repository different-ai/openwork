import { and, asc, eq, gt, inArray, isNull, or, type SQL } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, MemberTable, PersonalAgentTable, RecordPermissionTable, TeamTable, type RecordPermissionRecordKind, type RecordPermissionSubjectKind } from "@openwork-ee/den-db/schema"
import { createDenTypeId, isDenTypeId, normalizeDenTypeId, type DenTypeId, type DenTypeIdName } from "@openwork-ee/utils/typeid"
import { grantRecordPermissionSchema, type GrantRecordPermission, type RecordPermission, type RecordPermissionWho, type RecordReference } from "@openwork/types/den/record-permissions"
import { db } from "../db.js"
import { personalAgentPeople, personOrUnknown, type PersonalAgentTransaction } from "../personal-agents/access.js"
import { recordKindEntry, recordKindEntryForStorage, storageRecordKind, wirePart } from "./registry.js"
import { RecordPermissionError, type RecordKindEntry, type RecordPermissionCaller } from "./types.js"

type StoredPermission = typeof RecordPermissionTable.$inferSelect
type PermissionRow = StoredPermission & { access: RecordPermission["access"] }
type PermissionWithKind = { row: PermissionRow; entry: RecordKindEntry }
type Caller = RecordPermissionCaller & { organizationId: DenTypeId<"organization">; memberId: DenTypeId<"member"> }
type ResolvedRecord = { entry: RecordKindEntry; recordKind: RecordPermissionRecordKind; recordId: string; canGrant: boolean }
type AuditResource = { type: string; id: string }

const WHO_ID_KIND = { member: "member", team: "team", agent: "personalAgent" } as const
const LATEST_EXPIRY = new Date("2038-01-01T00:00:00.000Z")

function normalizedId<T extends DenTypeIdName>(kind: T, id: unknown): DenTypeId<T> | null {
  return isDenTypeId(kind, id) ? normalizeDenTypeId(kind, id) : null
}

function normalizedCaller(caller: RecordPermissionCaller): Caller | null {
  const organizationId = normalizedId("organization", caller.organizationId)
  const memberId = normalizedId("member", caller.memberId)
  return organizationId && memberId ? { ...caller, organizationId, memberId } : null
}

async function resolveRecord(caller: Caller | null, record: RecordReference): Promise<ResolvedRecord> {
  const entry = recordKindEntry(record.kind)
  const recordKind = entry && storageRecordKind(entry, record.part)
  if (!entry || !recordKind) throw new RecordPermissionError("record_permission_record_unsupported")
  const access = caller && await entry.access(caller, record.id)
  if (!access?.canList) throw new RecordPermissionError("record_not_found")
  return { entry, recordKind, recordId: access.recordId, canGrant: access.canGrant }
}

async function resolvePermission(caller: Caller | null, rawPermissionId: string): Promise<ResolvedRecord & { permissionId: PermissionRow["id"] }> {
  const permissionId = normalizedId("recordPermission", rawPermissionId)
  if (!caller || !permissionId) throw new RecordPermissionError("record_permission_not_found")
  const [row] = await db.$primary.select().from(RecordPermissionTable).where(and(
    eq(RecordPermissionTable.organizationId, caller.organizationId), eq(RecordPermissionTable.id, permissionId),
    eq(RecordPermissionTable.access, "write"),
  )).limit(1)
  const entry = row && recordKindEntryForStorage(row.recordKind)
  const access = entry && await entry.access(caller, row.recordId)
  if (!entry || !access?.canList) throw new RecordPermissionError("record_permission_not_found")
  return { entry, recordKind: row.recordKind, recordId: access.recordId, canGrant: access.canGrant, permissionId }
}

function requireGrantAccess({ entry, canGrant }: ResolvedRecord): void {
  if (!canGrant) throw new RecordPermissionError("record_permission_forbidden", entry.grantRefusal)
}

export async function authorizeRecordPermissionChange(input: { caller: RecordPermissionCaller } & ({ record: { kind: string; id: string; part?: string } } | { permissionId: string })): Promise<{ resource: { type: string; id: string } }> {
  const caller = normalizedCaller(input.caller)
  const record = "record" in input ? await resolveRecord(caller, input.record) : await resolvePermission(caller, input.permissionId)
  requireGrantAccess(record)
  return { resource: { type: record.entry.auditResourceType, id: record.recordId } }
}

function recordKinds(entry: RecordKindEntry): RecordPermissionRecordKind[] {
  return [entry.whole, ...Object.values(entry.parts)]
}

function recordScope(organizationId: Caller["organizationId"], recordId: string, kinds: RecordPermissionRecordKind[]) {
  return and(eq(RecordPermissionTable.organizationId, organizationId), eq(RecordPermissionTable.recordId, recordId), inArray(RecordPermissionTable.recordKind, kinds))
}

function activePermission(now: Date) {
  return and(
    eq(RecordPermissionTable.access, "write"),
    isNull(RecordPermissionTable.removedAt),
    or(isNull(RecordPermissionTable.expiresAt), gt(RecordPermissionTable.expiresAt, now)),
    or(eq(RecordPermissionTable.once, false), isNull(RecordPermissionTable.usedAt)),
  )
}

function isActive(row: StoredPermission, now: Date): row is PermissionRow {
  return row.access === "write" && row.removedAt === null
    && (row.expiresAt === null || (row.expiresAt instanceof Date && row.expiresAt > now))
    && (row.once === false || (row.once === true && row.usedAt === null))
}

async function activePermissionRows(filter: SQL | undefined, now: Date, tx?: PersonalAgentTransaction): Promise<PermissionRow[]> {
  const rows = await (tx ?? db.$primary).select().from(RecordPermissionTable).where(and(filter, activePermission(now)))
    .orderBy(asc(RecordPermissionTable.recordKind), asc(RecordPermissionTable.access), asc(RecordPermissionTable.createdAt), asc(RecordPermissionTable.id))
  return rows.filter((row) => isActive(row, now))
}

function subjectIds<T extends DenTypeIdName>(permissions: PermissionWithKind[], kind: RecordPermissionSubjectKind, idKind: T): DenTypeId<T>[] {
  return [...new Set(permissions.flatMap(({ row }) => {
    const id = row.subjectKind === kind ? normalizedId(idKind, row.subjectId) : null
    return id ? [id] : []
  }))]
}

async function permissionViewMapper(organizationId: Caller["organizationId"], permissions: PermissionWithKind[]): Promise<(permission: PermissionWithKind) => RecordPermission> {
  const agentIds = subjectIds(permissions, "agent", WHO_ID_KIND.agent)
  const memberIds = subjectIds(permissions, "member", WHO_ID_KIND.member)
  const teamIds = subjectIds(permissions, "team", WHO_ID_KIND.team)
  const records = new Map<RecordKindEntry, Set<string>>()
  for (const { row, entry } of permissions) {
    const ids = records.get(entry) ?? new Set<string>()
    ids.add(row.recordId)
    records.set(entry, ids)
  }
  const [agents, members, teams, creators, recordNames] = await Promise.all([
    agentIds.length ? db.$primary.select({ id: PersonalAgentTable.id, name: PersonalAgentTable.name }).from(PersonalAgentTable)
      .where(and(eq(PersonalAgentTable.organization_id, organizationId), inArray(PersonalAgentTable.id, agentIds))) : [],
    memberIds.length ? db.$primary.select({ id: MemberTable.id, name: AuthUserTable.name }).from(MemberTable)
      .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
      .where(and(eq(MemberTable.organizationId, organizationId), inArray(MemberTable.id, memberIds), isNull(MemberTable.removedAt))) : [],
    teamIds.length ? db.$primary.select({ id: TeamTable.id, name: TeamTable.name }).from(TeamTable)
      .where(and(eq(TeamTable.organizationId, organizationId), inArray(TeamTable.id, teamIds))) : [],
    personalAgentPeople(organizationId, permissions.flatMap(({ row }) => row.createdByOrgMembershipId ? [row.createdByOrgMembershipId] : [])),
    Promise.all([...records].map(async ([entry, ids]) => [entry, await entry.names(organizationId, [...ids])] as const)),
  ])
  const names = new Map<string, string>([...agents, ...members, ...teams].map(({ id, name }) => [id, name]))
  const namesByEntry = new Map(recordNames)
  return ({ row, entry }) => ({
    id: row.id,
    record: { kind: entry.kind, id: row.recordId, part: wirePart(entry, row.recordKind), name: namesByEntry.get(entry)?.get(row.recordId) ?? "Unknown" },
    who: { kind: row.subjectKind, id: row.subjectId, name: names.get(row.subjectId) ?? "Unknown" },
    access: row.access, asksFirst: row.asksFirst, once: row.once, source: row.source,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdBy: row.createdByOrgMembershipId ? personOrUnknown(creators, row.createdByOrgMembershipId) : null,
    createdAt: row.createdAt.toISOString(),
  })
}

async function listByWho(caller: Caller | null, who: RecordPermissionWho, now: Date): Promise<{ permissions: RecordPermission[]; resources: AuditResource[] }> {
  if (who.kind === "member" || who.kind === "team") {
    throw new RecordPermissionError("record_permission_who_unsupported", "Not supported yet. Permissions for people and teams are not stored or enforced yet.")
  }
  const whoId = normalizedId(WHO_ID_KIND[who.kind], who.id)
  if (!whoId) throw new RecordPermissionError("record_permission_who_unsupported", "Use an id that matches the kind of who.")
  if (!caller) return { permissions: [], resources: [] }
  const rows = await activePermissionRows(and(
    eq(RecordPermissionTable.organizationId, caller.organizationId),
    eq(RecordPermissionTable.subjectKind, who.kind), eq(RecordPermissionTable.subjectId, whoId),
  ), now)
  const records = new Map<string, AuditResource | null>()
  const visible: PermissionWithKind[] = []
  for (const row of rows) {
    const entry = recordKindEntryForStorage(row.recordKind)
    if (!entry) continue
    const key = `${entry.kind}:${row.recordId}`
    if (!records.has(key)) {
      const access = await entry.access(caller, row.recordId)
      records.set(key, access?.canList ? { type: entry.auditResourceType, id: access.recordId } : null)
    }
    if (records.get(key)) visible.push({ row, entry })
  }
  return {
    permissions: visible.map(await permissionViewMapper(caller.organizationId, visible)),
    resources: [...records.values()].filter((resource) => resource !== null),
  }
}

export async function listRecordPermissions(input: { caller: RecordPermissionCaller } & ({ record: RecordReference } | { who: RecordPermissionWho })): Promise<{ permissions: RecordPermission[]; resources: { type: string; id: string }[] }> {
  const caller = normalizedCaller(input.caller)
  const now = new Date()
  if ("who" in input) return listByWho(caller, input.who, now)
  if (!caller) throw new RecordPermissionError("record_not_found")
  const { entry, recordKind, recordId } = await resolveRecord(caller, input.record)
  const kinds = input.record.part === undefined ? recordKinds(entry) : [recordKind]
  const rows = await activePermissionRows(recordScope(caller.organizationId, recordId, kinds), now)
  const visible = rows.map((row) => ({ row, entry }))
  return {
    permissions: visible.map(await permissionViewMapper(caller.organizationId, visible)),
    resources: [{ type: entry.auditResourceType, id: recordId }],
  }
}

function actorFor(caller: Caller, recordId: string) {
  return { organizationId: caller.organizationId, recordId, actorMemberId: caller.memberId }
}

function removePermissions(tx: PersonalAgentTransaction, caller: Caller, recordId: string, kinds: RecordPermissionRecordKind[], now: Date, filter?: SQL) {
  return tx.update(RecordPermissionTable).set({ removedAt: now, removedByOrgMembershipId: caller.memberId })
    .where(and(recordScope(caller.organizationId, recordId, kinds), isNull(RecordPermissionTable.removedAt), filter))
}

function affectedRows(result: unknown): number {
  if (Array.isArray(result)) return affectedRows(result[0])
  if (typeof result !== "object" || result === null) return 0
  if ("rowsAffected" in result && typeof result.rowsAffected === "number") return result.rowsAffected
  if ("affectedRows" in result && typeof result.affectedRows === "number") return result.affectedRows
  return 0
}

function newPermission(caller: Caller, recordId: string, who: RecordPermissionWho, input: Pick<PermissionRow, "recordKind" | "access" | "source" | "asksFirst" | "once" | "expiresAt">, now: Date): PermissionRow {
  return {
    ...input,
    id: createDenTypeId("recordPermission"), organizationId: caller.organizationId,
    recordId, subjectKind: who.kind, subjectId: who.id,
    createdByOrgMembershipId: caller.memberId, createdAt: now,
    usedAt: null, removedAt: null, removedByOrgMembershipId: null,
  }
}

export async function grantRecordPermission(input: { caller: RecordPermissionCaller; grant: GrantRecordPermission; now: Date }): Promise<RecordPermission> {
  const caller = normalizedCaller(input.caller)
  if (!caller) throw new RecordPermissionError("record_not_found")
  const resolved = await resolveRecord(caller, input.grant.record)
  requireGrantAccess(resolved)
  const { entry, recordKind, recordId } = resolved
  const actor = actorFor(caller, recordId)
  const { now } = input
  const row = await db.transaction(async (tx) => {
    await entry.lockForChange(tx, actor)
    const parsed = grantRecordPermissionSchema.safeParse(input.grant)
    if (!parsed.success) throw new RecordPermissionError("record_permission_invalid")
    const { who, access, asksFirst = false, once = false } = parsed.data
    const whoId = normalizedId(WHO_ID_KIND[who.kind], who.id)
    if (!whoId || !entry.enforces({ who: { kind: who.kind, id: whoId }, recordId })) {
      throw new RecordPermissionError("record_permission_who_unsupported", entry.whoRefusal)
    }
    if (entry.readOnly.includes(recordKind)) {
      throw new RecordPermissionError("record_permission_record_unsupported", entry.readOnlyRefusal)
    }
    const expiresAt = parsed.data.expiresAt === undefined ? null : new Date(parsed.data.expiresAt)
    if ((expiresAt && (once || !(expiresAt > now) || expiresAt >= LATEST_EXPIRY)) || (asksFirst && once)) {
      throw new RecordPermissionError("record_permission_invalid")
    }
    const row = newPermission(caller, recordId, { kind: who.kind, id: whoId }, { recordKind, access, asksFirst, once, expiresAt, source: "person" }, now)
    await removePermissions(tx, caller, recordId, [recordKind], now, and(
      eq(RecordPermissionTable.access, access),
      eq(RecordPermissionTable.subjectKind, row.subjectKind), eq(RecordPermissionTable.subjectId, whoId),
    ))
    await tx.insert(RecordPermissionTable).values(row)
    await entry.recordEvent(tx, {
      ...actor, action: "permission.granted",
      detail: { record: recordKind, access, who: row.subjectKind, asksFirst, once, until: expiresAt?.toISOString() ?? null },
    })
    return row
  })
  const permission = { row, entry }
  return (await permissionViewMapper(caller.organizationId, [permission]))(permission)
}

export async function revokeRecordPermission(input: { caller: RecordPermissionCaller; permissionId: string; now: Date }): Promise<RecordPermission> {
  const caller = normalizedCaller(input.caller)
  if (!caller) throw new RecordPermissionError("record_permission_not_found")
  const resolved = await resolvePermission(caller, input.permissionId)
  requireGrantAccess(resolved)
  const { entry, recordKind, recordId, permissionId } = resolved
  const actor = actorFor(caller, recordId)
  const { now } = input
  const row = await db.transaction(async (tx) => {
    await entry.lockForChange(tx, actor)
    const filter = and(eq(RecordPermissionTable.id, permissionId), activePermission(now))
    const [row] = await tx.select().from(RecordPermissionTable)
      .where(and(recordScope(caller.organizationId, recordId, [recordKind]), filter)).limit(1).for("update")
    if (!row || !isActive(row, now)) throw new RecordPermissionError("record_permission_not_found")
    const update = await removePermissions(tx, caller, recordId, [recordKind], now, filter)
    if (affectedRows(update) !== 1) throw new RecordPermissionError("record_permission_not_found")
    await entry.recordEvent(tx, {
      ...actor, action: "permission.revoked", detail: { record: row.recordKind, access: row.access, who: row.subjectKind },
    })
    return row
  })
  const permission = { row, entry }
  return (await permissionViewMapper(caller.organizationId, [permission]))(permission)
}

export async function resetRecordPermissions(input: { caller: RecordPermissionCaller; record: { kind: string; id: string }; now: Date }): Promise<RecordPermission[]> {
  const caller = normalizedCaller(input.caller)
  if (!caller) throw new RecordPermissionError("record_not_found")
  const resolved = await resolveRecord(caller, input.record)
  requireGrantAccess(resolved)
  const { entry, recordId } = resolved
  const starter = entry.starter
  if (!starter) throw new RecordPermissionError("record_permission_record_unsupported")
  const { kind, id } = starter.who(recordId)
  const whoId = normalizedId(WHO_ID_KIND[kind], id)
  if (!whoId) throw new RecordPermissionError("record_permission_record_unsupported")
  const who = { kind, id: whoId }
  if (!entry.enforces({ who, recordId })) throw new RecordPermissionError("record_permission_record_unsupported")
  const actor = actorFor(caller, recordId)
  const { now } = input
  const kinds = recordKinds(entry)
  const rows = await db.transaction(async (tx) => {
    await entry.lockForChange(tx, actor)
    const update = await removePermissions(tx, caller, recordId, kinds, now)
    const starterRows = starter.rows.map((row) => newPermission(caller, recordId, who, { ...row, source: "starter", once: false, expiresAt: null }, now))
    if (starterRows.length) await tx.insert(RecordPermissionTable).values(starterRows)
    await entry.recordEvent(tx, {
      ...actor, action: "permission.reset", detail: { removed: affectedRows(update), starter: starterRows.length },
    })
    return activePermissionRows(recordScope(caller.organizationId, recordId, kinds), now, tx)
  })
  const visible = rows.map((row) => ({ row, entry }))
  return visible.map(await permissionViewMapper(caller.organizationId, visible))
}
