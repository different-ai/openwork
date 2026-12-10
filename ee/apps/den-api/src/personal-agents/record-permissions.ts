import { and, asc, eq, gt, inArray, isNull, ne, or, type SQL } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, AutomationTable, MemberTable, PersonalAgentTable, RecordPermissionTable, TeamTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, isDenTypeId, normalizeDenTypeId, type DenTypeId, type DenTypeIdName } from "@openwork-ee/utils/typeid"
import {
  grantPersonalAgentRecordPermissionSchema,
  type GrantPersonalAgentRecordPermission,
  type PersonalAgentRecordPermission,
  type RecordPermissionAccess,
  type RecordPermissionRecordKind,
  type RecordPermissionSubjectKind,
} from "@openwork/types/den/personal-agents"
import type { PersonalAgentTransaction } from "./access.js"
import type { OpenWorkOperation } from "./openwork-operation-policy.js"

export const RECORD_PERMISSION_ROUTINE_REFUSAL = "That routine does not belong to this agent."
export const NEW_AGENT: unique symbol = Symbol("new agent")

export type StarterRecordPermission = { who: typeof NEW_AGENT; access: RecordPermissionAccess; record: { kind: RecordPermissionRecordKind; of: typeof NEW_AGENT }; asksFirst: boolean }

function starter(recordKind: RecordPermissionRecordKind, access: RecordPermissionAccess, asksFirst = false): StarterRecordPermission {
  return { who: NEW_AGENT, access, record: { kind: recordKind, of: NEW_AGENT }, asksFirst }
}

export const STARTER_RECORD_PERMISSIONS: readonly StarterRecordPermission[] = [
  starter("agent", "read"),
  starter("agent", "write"),
  starter("agent_brief", "read"),
  starter("agent_brief", "write", true),
  starter("agent_routines", "read"),
  starter("agent_routines", "write", true),
  starter("agent_memory", "read"),
  starter("agent_memory", "write"),
  starter("agent_history", "read"),
]

export type RecordPermissionTarget = { records: RecordPermissionRecordKind[]; routineId?: string }

function isPlainObject(body: unknown): body is Record<string, unknown> {
  if (body === null || typeof body !== "object") return false
  const prototype = Object.getPrototypeOf(body)
  return prototype === Object.prototype || prototype === null
}

export function recordPermissionTarget(
  operation: Pick<OpenWorkOperation, "name" | "method" | "path">,
  toolInput: { path?: Record<string, unknown>; body?: unknown },
  agentId: string,
): RecordPermissionTarget | null {
  if (String(toolInput.path?.id) !== agentId) return null
  const method = operation.method.toUpperCase()
  if (operation.name === "rememberForPersonalAgent" && method === "POST" && operation.path === "/v1/personal-agents/{id}/memory/notes") {
    return { records: ["agent_memory"] }
  }
  if (method !== "PATCH" || !isPlainObject(toolInput.body)) return null
  const keys = Reflect.ownKeys(toolInput.body)
  if (keys.length === 0) return null
  if (operation.name === "updatePersonalAgent" && operation.path === "/v1/personal-agents/{id}") {
    if (keys.some((key) => key !== "name" && key !== "brief")) return null
    const records: RecordPermissionRecordKind[] = []
    if (keys.includes("name")) records.push("agent")
    if (keys.includes("brief")) records.push("agent_brief")
    return { records }
  }
  if (operation.name === "updatePersonalAgentRoutine" && operation.path === "/v1/personal-agents/{id}/routines/{routineId}") {
    const routineId = toolInput.path?.routineId
    if (typeof routineId !== "string" || routineId.length === 0) return null
    if (keys.some((key) => key !== "name" && key !== "instructions" && key !== "schedule" && key !== "active")) return null
    return { records: ["agent_routines"], routineId }
  }
  return null
}

export class RecordPermissionError extends Error {
  constructor(code: "personal_agent_not_found" | "personal_agent_forbidden" | "record_permission_subject_unsupported" | "record_permission_not_found" | "record_permission_invalid") {
    super(code)
  }
}

type PermissionRow = typeof RecordPermissionTable.$inferSelect
type Agent = { organizationId: string; agentId: string }
type Actor = Agent & { actorMemberId: string }
type PermissionScope = { organizationId: DenTypeId<"organization">; agentId: DenTypeId<"personalAgent"> }
type PermissionActor = PermissionScope & { actorMemberId: DenTypeId<"member"> }

function normalizedId<T extends DenTypeIdName>(kind: T, id: unknown): DenTypeId<T> | null {
  return isDenTypeId(kind, id) ? normalizeDenTypeId(kind, id) : null
}

function permissionScope(input: Agent): PermissionScope | null {
  const organizationId = normalizedId("organization", input.organizationId)
  const agentId = normalizedId("personalAgent", input.agentId)
  return organizationId && agentId ? { organizationId, agentId } : null
}

function activePermission(scope: PermissionScope, now: Date) {
  return and(
    eq(RecordPermissionTable.organizationId, scope.organizationId),
    eq(RecordPermissionTable.recordId, scope.agentId),
    isNull(RecordPermissionTable.removedAt),
    or(isNull(RecordPermissionTable.expiresAt), gt(RecordPermissionTable.expiresAt, now)),
    or(eq(RecordPermissionTable.once, false), isNull(RecordPermissionTable.usedAt)),
  )
}

function isActive(row: PermissionRow, now: Date): boolean {
  return row.removedAt === null
    && (row.expiresAt === null || (row.expiresAt instanceof Date && row.expiresAt > now))
    && (row.once === false || (row.once === true && row.usedAt === null))
}

function newPermission(actor: PermissionActor, input: Pick<PermissionRow, "recordKind" | "access" | "source" | "asksFirst" | "once" | "expiresAt">, now: Date): PermissionRow {
  return {
    ...input,
    id: createDenTypeId("recordPermission"), organizationId: actor.organizationId,
    recordId: actor.agentId, subjectKind: "agent", subjectId: actor.agentId,
    createdByOrgMembershipId: actor.actorMemberId, createdAt: now,
    usedAt: null, removedAt: null, removedByOrgMembershipId: null,
  }
}

export async function insertStarterRecordPermissions(tx: PersonalAgentTransaction, input: Agent & { createdByMemberId: string; now: Date }): Promise<void> {
  const scope = permissionScope(input)
  if (!scope) throw new RecordPermissionError("personal_agent_not_found")
  const actorMemberId = normalizedId("member", input.createdByMemberId)
  if (!actorMemberId) throw new RecordPermissionError("personal_agent_forbidden")
  const rows = STARTER_RECORD_PERMISSIONS.map(({ record, access, asksFirst }) => newPermission({ ...scope, actorMemberId }, {
    recordKind: record.kind, access, asksFirst, source: "starter", once: false, expiresAt: null,
  }, input.now))
  await tx.insert(RecordPermissionTable).values(rows)
}

async function routineBelongsToAgent(tx: PersonalAgentTransaction, scope: PermissionScope, inputId: string): Promise<boolean> {
  const routineId = normalizedId("automation", inputId)
  if (!routineId) return false
  const [routine] = await tx.select({ id: AutomationTable.id }).from(AutomationTable).where(and(
    eq(AutomationTable.id, routineId),
    eq(AutomationTable.organization_id, scope.organizationId),
    eq(AutomationTable.agent_id, scope.agentId),
    ne(AutomationTable.state, "archived"),
  )).limit(1)
  return routine?.id === routineId
}

function affectedRows(result: unknown): number {
  if (Array.isArray(result)) return affectedRows(result[0])
  if (typeof result !== "object" || result === null) return 0
  if ("rowsAffected" in result && typeof result.rowsAffected === "number") return result.rowsAffected
  if ("affectedRows" in result && typeof result.affectedRows === "number") return result.affectedRows
  return 0
}

function allowsTarget(rows: PermissionRow[], scope: PermissionScope, records: RecordPermissionRecordKind[], now: Date): boolean {
  return records.every((record) => rows.some((row) => row.recordKind === record)) && rows.every((row) =>
    row.organizationId === scope.organizationId && row.recordId === scope.agentId
    && row.subjectKind === "agent" && row.subjectId === scope.agentId && row.access === "write"
    && records.includes(row.recordKind) && isDenTypeId("recordPermission", row.id)
    && isActive(row, now) && row.asksFirst === false,
  )
}

export type RecordPermissionDecision =
  | { kind: "none" }
  | { kind: "allow"; permissionIds: string[]; records: RecordPermissionRecordKind[] }
  | { kind: "refuse"; message: string }

export async function recordPermissionDecision(input: Agent & {
  operation: Pick<OpenWorkOperation, "name" | "method" | "path">
  toolInput: { path?: Record<string, unknown>; body?: unknown }
  actingMemberId: string
}): Promise<RecordPermissionDecision> {
  try {
    const target = recordPermissionTarget(input.operation, input.toolInput, input.agentId)
    if (!target) return { kind: "none" }
    const scope = permissionScope(input)
    const actorMemberId = normalizedId("member", input.actingMemberId)
    if (!scope || !actorMemberId) return { kind: "none" }
    const { db } = await import("../db.js")
    return await db.transaction(async (tx): Promise<RecordPermissionDecision> => {
      const [agent] = await tx.select({ id: PersonalAgentTable.id }).from(PersonalAgentTable).where(and(
        eq(PersonalAgentTable.organization_id, scope.organizationId), eq(PersonalAgentTable.id, scope.agentId),
      )).limit(1).for("share")
      if (!agent) return { kind: "none" }
      const now = new Date()
      const rows = await tx.select().from(RecordPermissionTable).where(and(
        activePermission(scope, now),
        eq(RecordPermissionTable.subjectKind, "agent"),
        eq(RecordPermissionTable.subjectId, scope.agentId),
        eq(RecordPermissionTable.access, "write"),
        inArray(RecordPermissionTable.recordKind, target.records),
      )).orderBy(asc(RecordPermissionTable.recordKind), asc(RecordPermissionTable.id))
      if (!allowsTarget(rows, scope, target.records, now)) return { kind: "none" }
      if (target.routineId && !(await routineBelongsToAgent(tx, scope, target.routineId))) {
        return { kind: "refuse", message: RECORD_PERMISSION_ROUTINE_REFUSAL }
      }
      const { recordPersonalAgentEvent } = await import("./events.js")
      const permissionIds = rows.map((row) => normalizeDenTypeId("recordPermission", row.id))
      for (const row of rows.filter((row) => row.once)) {
        const update = await tx.update(RecordPermissionTable).set({ usedAt: now }).where(and(
          eq(RecordPermissionTable.id, normalizeDenTypeId("recordPermission", row.id)),
          isNull(RecordPermissionTable.usedAt), isNull(RecordPermissionTable.removedAt),
        ))
        if (affectedRows(update) !== 1) throw new Error("record_permission_not_consumed")
      }
      await recordPersonalAgentEvent({
        ...scope, actorMemberId, action: "permission.used",
        detail: { operation: input.operation.name, records: target.records.join(","), permissions: permissionIds.join(",").slice(0, 240) },
      }, tx)
      return { kind: "allow", permissionIds, records: target.records }
    })
  } catch {
    return { kind: "none" }
  }
}

async function withPermissionOwner<T>(input: Actor, apply: (tx: PersonalAgentTransaction, actor: PermissionActor) => Promise<T>): Promise<T> {
  const { db } = await import("../db.js")
  return db.transaction(async (tx) => {
    const scope = permissionScope(input)
    if (!scope) throw new RecordPermissionError("personal_agent_not_found")
    const [agent] = await tx.select({ state: PersonalAgentTable.state, ownerId: PersonalAgentTable.owner_member_id })
      .from(PersonalAgentTable).where(and(
        eq(PersonalAgentTable.organization_id, scope.organizationId), eq(PersonalAgentTable.id, scope.agentId),
      )).limit(1).for("update")
    if (!agent || agent.state !== "active") throw new RecordPermissionError("personal_agent_not_found")
    const actorMemberId = normalizedId("member", input.actorMemberId)
    if (!actorMemberId || agent.ownerId !== actorMemberId) throw new RecordPermissionError("personal_agent_forbidden")
    return apply(tx, { ...scope, actorMemberId })
  })
}

function subjectIds<T extends DenTypeIdName>(rows: PermissionRow[], kind: RecordPermissionSubjectKind, idKind: T): DenTypeId<T>[] {
  return [...new Set(rows.flatMap((row) => {
    const id = row.subjectKind === kind ? normalizedId(idKind, row.subjectId) : null
    return id ? [id] : []
  }))]
}

async function permissionViewMapper(organizationId: PermissionScope["organizationId"], rows: PermissionRow[]): Promise<(row: PermissionRow) => PersonalAgentRecordPermission> {
  const [{ db }, { personalAgentPeople, personOrUnknown }] = await Promise.all([import("../db.js"), import("./access.js")])
  const agentIds = subjectIds(rows, "agent", "personalAgent")
  const memberIds = subjectIds(rows, "member", "member")
  const teamIds = subjectIds(rows, "team", "team")
  const [agents, members, teams, creators] = await Promise.all([
    agentIds.length ? db.$primary.select({ id: PersonalAgentTable.id, name: PersonalAgentTable.name }).from(PersonalAgentTable)
      .where(and(eq(PersonalAgentTable.organization_id, organizationId), inArray(PersonalAgentTable.id, agentIds))) : [],
    memberIds.length ? db.$primary.select({ id: MemberTable.id, name: AuthUserTable.name }).from(MemberTable)
      .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
      .where(and(eq(MemberTable.organizationId, organizationId), inArray(MemberTable.id, memberIds), isNull(MemberTable.removedAt))) : [],
    teamIds.length ? db.$primary.select({ id: TeamTable.id, name: TeamTable.name }).from(TeamTable)
      .where(and(eq(TeamTable.organizationId, organizationId), inArray(TeamTable.id, teamIds))) : [],
    personalAgentPeople(organizationId, rows.flatMap((row) => row.createdByOrgMembershipId ? [row.createdByOrgMembershipId] : [])),
  ])
  const names = new Map<string, string>([...agents, ...members, ...teams].map(({ id, name }) => [id, name]))
  return (row) => ({
    id: row.id, agentId: row.recordId, recordKind: row.recordKind,
    subject: { kind: row.subjectKind, id: row.subjectId, name: names.get(row.subjectId) ?? "Unknown" },
    access: row.access, asksFirst: row.asksFirst, once: row.once, source: row.source,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdBy: row.createdByOrgMembershipId ? personOrUnknown(creators, row.createdByOrgMembershipId) : null,
    createdAt: row.createdAt.toISOString(),
  })
}

async function activePermissionRows(scope: PermissionScope, now: Date, tx?: PersonalAgentTransaction): Promise<PermissionRow[]> {
  const reader = tx ?? (await import("../db.js")).db.$primary
  const rows = await reader.select().from(RecordPermissionTable).where(activePermission(scope, now))
    .orderBy(asc(RecordPermissionTable.recordKind), asc(RecordPermissionTable.access), asc(RecordPermissionTable.createdAt), asc(RecordPermissionTable.id))
  return rows.filter((row) => isActive(row, now))
}

export async function listRecordPermissions(input: Agent): Promise<PersonalAgentRecordPermission[]> {
  const scope = permissionScope(input)
  if (!scope) return []
  const rows = await activePermissionRows(scope, new Date())
  return rows.map(await permissionViewMapper(scope.organizationId, rows))
}

function removePermissions(tx: PersonalAgentTransaction, actor: PermissionActor, now: Date, filter?: SQL) {
  return tx.update(RecordPermissionTable).set({ removedAt: now, removedByOrgMembershipId: actor.actorMemberId })
    .where(and(activePermission(actor, now), filter))
}

const LATEST_EXPIRY = new Date("2038-01-01T00:00:00.000Z")

function personPermission(actor: PermissionActor, grant: GrantPersonalAgentRecordPermission, now: Date): PermissionRow {
  if (grant?.subject?.kind !== "agent" || normalizedId("personalAgent", grant.subject.id) !== actor.agentId) {
    throw new RecordPermissionError("record_permission_subject_unsupported")
  }
  const parsed = grantPersonalAgentRecordPermissionSchema.safeParse(grant)
  if (!parsed.success) throw new RecordPermissionError("record_permission_invalid")
  const { recordKind, access, asksFirst = false, once = false } = parsed.data
  const expiresAt = parsed.data.expiresAt === undefined ? null : new Date(parsed.data.expiresAt)
  if ((expiresAt && (once || !(expiresAt > now) || expiresAt >= LATEST_EXPIRY)) || (asksFirst && once) || (access === "read" && (asksFirst || once))) {
    throw new RecordPermissionError("record_permission_invalid")
  }
  return newPermission(actor, { recordKind, access, asksFirst, once, expiresAt, source: "person" }, now)
}

export async function grantRecordPermission(input: Actor & { grant: GrantPersonalAgentRecordPermission; now: Date }): Promise<PersonalAgentRecordPermission> {
  const { recordPersonalAgentEvent } = await import("./events.js")
  const row = await withPermissionOwner(input, async (tx, actor) => {
    const row = personPermission(actor, input.grant, input.now)
    await removePermissions(tx, actor, input.now, and(
      eq(RecordPermissionTable.recordKind, row.recordKind), eq(RecordPermissionTable.access, row.access),
      eq(RecordPermissionTable.subjectKind, row.subjectKind), eq(RecordPermissionTable.subjectId, actor.agentId),
    ))
    await tx.insert(RecordPermissionTable).values(row)
    await recordPersonalAgentEvent({
      ...actor, action: "permission.granted",
      detail: { record: row.recordKind, access: row.access, who: "agent", asksFirst: row.asksFirst, once: row.once, until: row.expiresAt?.toISOString() ?? null },
    }, tx)
    return row
  })
  return (await permissionViewMapper(row.organizationId, [row]))(row)
}

export async function revokeRecordPermission(input: Actor & { permissionId: string; now: Date }): Promise<PersonalAgentRecordPermission> {
  const { recordPersonalAgentEvent } = await import("./events.js")
  const row = await withPermissionOwner(input, async (tx, actor) => {
    const permissionId = normalizedId("recordPermission", input.permissionId)
    if (!permissionId) throw new RecordPermissionError("record_permission_not_found")
    const filter = eq(RecordPermissionTable.id, permissionId)
    const [row] = await tx.select().from(RecordPermissionTable)
      .where(and(activePermission(actor, input.now), filter)).limit(1).for("update")
    if (!row || !isActive(row, input.now)) throw new RecordPermissionError("record_permission_not_found")
    const update = await removePermissions(tx, actor, input.now, filter)
    if (affectedRows(update) !== 1) throw new RecordPermissionError("record_permission_not_found")
    await recordPersonalAgentEvent({
      ...actor, action: "permission.revoked", detail: { record: row.recordKind, access: row.access, who: row.subjectKind },
    }, tx)
    return row
  })
  return (await permissionViewMapper(row.organizationId, [row]))(row)
}

export async function resetRecordPermissions(input: Actor & { now: Date }): Promise<PersonalAgentRecordPermission[]> {
  const { recordPersonalAgentEvent } = await import("./events.js")
  const { organizationId, rows } = await withPermissionOwner(input, async (tx, actor) => {
    const update = await removePermissions(tx, actor, input.now)
    await insertStarterRecordPermissions(tx, { ...actor, createdByMemberId: actor.actorMemberId, now: input.now })
    await recordPersonalAgentEvent({
      ...actor, action: "permission.reset", detail: { removed: affectedRows(update), starter: STARTER_RECORD_PERMISSIONS.length },
    }, tx)
    return { organizationId: actor.organizationId, rows: await activePermissionRows(actor, input.now, tx) }
  })
  return rows.map(await permissionViewMapper(organizationId, rows))
}
