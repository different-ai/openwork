import { and, asc, eq, gt, inArray, isNull, ne, or } from "@openwork-ee/den-db/drizzle"
import { AutomationTable, PersonalAgentTable, RecordPermissionTable, type RecordPermissionRecordKind } from "@openwork-ee/den-db/schema"
import { createDenTypeId, isDenTypeId, normalizeDenTypeId, type DenTypeId, type DenTypeIdName } from "@openwork-ee/utils/typeid"
import type { RecordPermissionAccess } from "@openwork/types/den/record-permissions"
import { RecordPermissionError, type RecordKindEntry } from "../record-permissions/types.js"
import type { PersonalAgentTransaction } from "./access.js"
import type { OpenWorkOperation } from "./openwork-operation-policy.js"

export const RECORD_PERMISSION_ROUTINE_REFUSAL = "That routine does not belong to this agent."
export const NEW_AGENT: unique symbol = Symbol("new agent")

export type StarterRecordPermission = { who: typeof NEW_AGENT; access: RecordPermissionAccess; record: { kind: RecordPermissionRecordKind; of: typeof NEW_AGENT }; asksFirst: boolean }

function starter(recordKind: RecordPermissionRecordKind, access: RecordPermissionAccess, asksFirst = false): StarterRecordPermission {
  return { who: NEW_AGENT, access, record: { kind: recordKind, of: NEW_AGENT }, asksFirst }
}

export const STARTER_RECORD_PERMISSIONS: readonly StarterRecordPermission[] = [
  starter("agent", "write"),
  starter("agent_brief", "write", true),
  starter("agent_routines", "write", true),
  starter("agent_memory", "write"),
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

type PermissionRow = typeof RecordPermissionTable.$inferSelect
type Agent = { organizationId: string; agentId: string }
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

function activeWrites(scope: PermissionScope, now: Date, records: RecordPermissionRecordKind[]) {
  return and(activePermission(scope, now), eq(RecordPermissionTable.subjectKind, "agent"),
    eq(RecordPermissionTable.subjectId, scope.agentId), eq(RecordPermissionTable.access, "write"),
    inArray(RecordPermissionTable.recordKind, records))
}

export async function recordsRequiringApproval(input: Agent, records: RecordPermissionRecordKind[], tx?: PersonalAgentTransaction) {
  const scope = permissionScope(input)
  if (!scope) throw new RecordPermissionError("record_not_found")
  const database = tx ?? (await import("../db.js")).db.$primary
  const rows = await database.select({ kind: RecordPermissionTable.recordKind }).from(RecordPermissionTable)
    .where(and(activeWrites(scope, new Date(), records), eq(RecordPermissionTable.asksFirst, true)))
  return new Set(rows.map(({ kind }) => kind))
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
  if (!scope) throw new RecordPermissionError("record_not_found")
  const actorMemberId = normalizedId("member", input.createdByMemberId)
  if (!actorMemberId) throw new RecordPermissionError("record_permission_forbidden")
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
  | { kind: "ask" }
  | { kind: "allow"; permissionIds: string[]; records: RecordPermissionRecordKind[] }
  | { kind: "refuse"; message: string }

export async function recordPermissionDecision(input: Agent & {
  operation: Pick<OpenWorkOperation, "name" | "method" | "path">
  toolInput: { path?: Record<string, unknown>; body?: unknown }
  actingMemberId: string
  toolAlreadyAllows: boolean
}): Promise<RecordPermissionDecision> {
  try {
    const exact = recordPermissionTarget(input.operation, input.toolInput, input.agentId)
    const body = input.toolInput.body
    const target = exact ?? (input.operation.name === "updatePersonalAgent" && isPlainObject(body)
      ? recordPermissionTarget(input.operation, { ...input.toolInput, body: Object.fromEntries(
        Object.entries(body).filter(([key]) => key === "name" || key === "brief"),
      ) }, input.agentId) : null)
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
      const rows = await tx.select().from(RecordPermissionTable).where(activeWrites(scope, now, target.records))
        .orderBy(asc(RecordPermissionTable.recordKind), asc(RecordPermissionTable.id))
      if (rows.some((row) => row.asksFirst)) return { kind: "ask" }
      if (input.toolAlreadyAllows || !exact || !allowsTarget(rows, scope, target.records, now)) return { kind: "none" }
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
    return { kind: "ask" }
  }
}

const GRANT_REFUSAL = "Only the owner can change what this agent may do to its own records."

export const agentRecordKind: RecordKindEntry = {
  kind: "agent",
  whole: "agent",
  parts: { brief: "agent_brief", routines: "agent_routines", memory: "agent_memory", history: "agent_history" },
  readOnly: ["agent_history"],
  auditResourceType: "personal_agent",
  grantRefusal: GRANT_REFUSAL,
  whoRefusal: "Not supported yet. For now a permission on an agent's records can only be given to that agent itself.",
  readOnlyRefusal: "Not supported yet. An agent's history can only be read.",
  async access(caller, recordId) {
    const { personalAgentAccess } = await import("./access.js")
    const agent = await personalAgentAccess(caller, recordId)
    return agent ? { recordId: agent.agentId, canList: true, canGrant: agent.role === "owner" } : null
  },
  async lockForChange(tx, input) {
    const scope = permissionScope({ organizationId: input.organizationId, agentId: input.recordId })
    if (!scope) throw new RecordPermissionError("record_not_found")
    const [agent] = await tx.select({ state: PersonalAgentTable.state, ownerId: PersonalAgentTable.owner_member_id })
      .from(PersonalAgentTable).where(and(
        eq(PersonalAgentTable.organization_id, scope.organizationId), eq(PersonalAgentTable.id, scope.agentId),
      )).limit(1).for("update")
    if (!agent || agent.state !== "active") throw new RecordPermissionError("record_not_found")
    const actorMemberId = normalizedId("member", input.actorMemberId)
    if (!actorMemberId || agent.ownerId !== actorMemberId) throw new RecordPermissionError("record_permission_forbidden", GRANT_REFUSAL)
  },
  enforces: ({ who, recordId }) => who.kind === "agent" && normalizedId("personalAgent", who.id) === recordId,
  starter: {
    who: (recordId) => ({ kind: "agent", id: recordId }),
    rows: STARTER_RECORD_PERMISSIONS.map(({ record, access, asksFirst }) => ({ recordKind: record.kind, access, asksFirst })),
  },
  async names(organizationId, recordIds) {
    const orgId = normalizedId("organization", organizationId)
    const ids = recordIds.flatMap((id) => {
      const agentId = normalizedId("personalAgent", id)
      return agentId ? [agentId] : []
    })
    if (!orgId || ids.length === 0) return new Map()
    const { db } = await import("../db.js")
    const agents = await db.$primary.select({ id: PersonalAgentTable.id, name: PersonalAgentTable.name }).from(PersonalAgentTable)
      .where(and(eq(PersonalAgentTable.organization_id, orgId), inArray(PersonalAgentTable.id, ids)))
    return new Map(agents.map(({ id, name }) => [id, name]))
  },
  async recordEvent(tx, { organizationId, recordId, actorMemberId, action, detail }) {
    const { recordPersonalAgentEvent } = await import("./events.js")
    await recordPersonalAgentEvent({ organizationId, agentId: recordId, actorMemberId, action, detail }, tx)
  },
}
