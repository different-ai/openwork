import { and, eq, isNotNull, isNull } from "@openwork-ee/den-db/drizzle"
import { MemberTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { extensionAssigned } from "@openwork/types/extensions"
import { pathOf, permits, workspaceState, type WorkspaceOperation, type WorkspaceResult } from "@openwork/types/extension-workspace"
import { organizationFeatureEnabled } from "../features.js"
import { resolvePermissionsForMember } from "../permissions/resolve.js"
import { InstallationError } from "./extension-registry.js"
import { conflict, conversationAccess, memberGrant, type Resource, type Tx } from "./workspace-access.js"
import { projection } from "./workspace-records.js"

export async function explainAccess(tx: Tx, room: Resource, input: Extract<WorkspaceOperation, { op: "explain" }>): Promise<WorkspaceResult> {
  const { organizationId, scope } = room
  const memberId = normalizeDenTypeId("member", input.target)
  const [member] = await tx.select({ userId: MemberTable.userId }).from(MemberTable)
    .where(and(eq(MemberTable.organizationId, organizationId), eq(MemberTable.id, memberId),
      isNotNull(MemberTable.joinedAt), isNull(MemberTable.removedAt), eq(MemberTable.isSetupAgent, false)))
    .limit(1).for("share")
  if (!member?.userId) throw new InstallationError(400, "member_unavailable")
  const state = workspaceState.parse(room.space.state)
  const selected = (row: { id: string }) => !input.recordId || row.id === input.recordId
  const total = state.rows.filter(selected).length
  if (input.recordId && !total) conflict()
  const empty = { total, read: 0, update: 0, remove: 0, ask: false, assistant: 0, assistantPeople: false, teams: [] }
  if (!extensionAssigned(room.audience, memberId)) return { kind: "access", report: { ...empty, source: "unassigned" } }
  const enabled = await organizationFeatureEnabled(organizationId, "openworkModules", { userId: member.userId, database: tx, lock: "share" })
  const grants = room.required.length ? await resolvePermissionsForMember({ organizationId, memberId, database: tx }) : undefined
  if (!enabled || room.required.some(key => !grants?.has(key))) return { kind: "access", report: { ...empty, source: "unavailable" } }
  const { source, teams, rules, role } = await memberGrant(tx, scope, memberId, false, await room.canViewTeams())
  if (!rules.length) return { kind: "access", report: { ...empty, source, teams } }
  const rows = projection(state, rules).rows.filter(selected)
  const changes = (action: "update" | "delete") => room.allowed("workspace.write")
    ? rows.filter(row => permits(rules, pathOf(row), action)).length : 0
  const { ask } = conversationAccess(room, rules)
  const assistantPeople = ask && !input.recordId && permits(rules, ["people"], "read") &&
    (!state.agentRules || permits(state.agentRules, ["people"], "read"))
  return { kind: "access", report: {
    source, role, teams, total, read: rows.length, update: changes("update"), remove: changes("delete"), ask,
    assistant: ask ? projection(state, rules, true).rows.filter(selected).length : 0,
    assistantPeople,
  } }
}
