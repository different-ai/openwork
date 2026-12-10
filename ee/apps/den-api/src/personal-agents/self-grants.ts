import { isDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { OpenWorkOperation } from "./openwork-operation-policy.js"

export type SelfGrantAction = "agent.rename" | "routine.rename" | "routine.pause" | "routine.resume" | "routine.reschedule" | "routine.rewrite"
export type SelfGrant = { action: SelfGrantAction; on: "self" }
export const SAFE_SELF_GRANTS: readonly SelfGrant[] = [
  { action: "agent.rename", on: "self" },
  { action: "routine.rename", on: "self" },
  { action: "routine.pause", on: "self" },
]
export const ALL_SELF_GRANTS: readonly SelfGrant[] = [
  ...SAFE_SELF_GRANTS,
  { action: "routine.resume", on: "self" },
  { action: "routine.reschedule", on: "self" },
  { action: "routine.rewrite", on: "self" },
]

export const selfGrantExperiment: { grants: () => readonly SelfGrant[] } = {
  grants: () => {
    const setting = process.env.OPENWORK_AGENT_SELF_GRANTS
    if (!setting || setting === "0") return []
    if (setting === "1") return SAFE_SELF_GRANTS
    if (setting === "all") return ALL_SELF_GRANTS
    return setting.split(",").flatMap((name) => {
      const grant = ALL_SELF_GRANTS.find(({ action }) => action === name.trim())
      return grant ? [grant] : []
    })
  },
}

export type SelfGrantCandidate = { actions: SelfGrantAction[]; resource: string; routineId?: string }

function isPlainObject(body: unknown): body is Record<string, unknown> {
  if (body === null || typeof body !== "object") return false
  const prototype = Object.getPrototypeOf(body)
  return prototype === Object.prototype || prototype === null
}

function routineAction(key: string | symbol, body: Record<string, unknown>): SelfGrantAction | null {
  switch (key) {
    case "name": return "routine.rename"
    case "schedule": return "routine.reschedule"
    case "instructions": return "routine.rewrite"
    case "active": {
      const active = body.active
      return active === false ? "routine.pause" : active === true ? "routine.resume" : null
    }
    default: return null
  }
}

export function selfGrantCandidate(
  operation: Pick<OpenWorkOperation, "name" | "method" | "path">,
  toolInput: { path?: Record<string, unknown>; body?: unknown },
  agentId: string,
  grants: readonly SelfGrant[] = SAFE_SELF_GRANTS,
): SelfGrantCandidate | null {
  if (operation.method.toUpperCase() !== "PATCH" || String(toolInput.path?.id) !== agentId) return null
  const { body } = toolInput
  if (!isPlainObject(body)) return null
  const keys = Reflect.ownKeys(body)
  if (keys.length === 0) return null
  const covers = (action: SelfGrantAction) => grants.some((grant) => grant.action === action && grant.on === "self")
  const resource = `agent/${agentId}`
  if (operation.name === "updatePersonalAgent" && operation.path === "/v1/personal-agents/{id}") {
    return keys.length === 1 && keys[0] === "name" && covers("agent.rename")
      ? { actions: ["agent.rename"], resource }
      : null
  }
  const routineId = toolInput.path?.routineId
  if (operation.name !== "updatePersonalAgentRoutine" || operation.path !== "/v1/personal-agents/{id}/routines/{routineId}"
    || typeof routineId !== "string" || routineId.length === 0) return null
  const actions = new Set<SelfGrantAction>()
  for (const key of keys) {
    const action = routineAction(key, body)
    if (!action || !covers(action)) return null
    actions.add(action)
  }
  return { actions: [...actions], resource: `${resource}/routines/${routineId}`, routineId }
}

export async function routineBelongsToAgent(input: { organizationId: string; agentId: string; routineId: string }): Promise<boolean> {
  const { organizationId, agentId, routineId } = input
  if (!isDenTypeId("organization", organizationId) || !isDenTypeId("personalAgent", agentId) || !isDenTypeId("automation", routineId)) return false
  const [{ db }, { and, eq, ne }, { AutomationTable }] = await Promise.all([
    import("../db.js"), import("@openwork-ee/den-db/drizzle"), import("@openwork-ee/den-db/schema"),
  ])
  const [routine] = await db.$primary.select({ id: AutomationTable.id }).from(AutomationTable).where(and(
    eq(AutomationTable.id, normalizeDenTypeId("automation", routineId)),
    eq(AutomationTable.organization_id, normalizeDenTypeId("organization", organizationId)),
    eq(AutomationTable.agent_id, normalizeDenTypeId("personalAgent", agentId)),
    ne(AutomationTable.state, "archived"),
  )).limit(1)
  return Boolean(routine)
}

export async function verifiedSelfGrant(input: {
  operation: Pick<OpenWorkOperation, "name" | "method" | "path">
  toolInput: { path?: Record<string, unknown>; body?: unknown }
  organizationId: string
  agentId: string
  connection?: { id: string }
}): Promise<{ granted: SelfGrantCandidate } | { refusal: string } | null> {
  const grants = selfGrantExperiment.grants()
  if (grants.length === 0) return null
  const { operation, toolInput, organizationId, agentId, connection } = input
  const granted = selfGrantCandidate(operation, toolInput, agentId, grants)
  if (!granted) return null
  if (connection) {
    const { OPENWORK_CONNECTION_ID } = await import("./connector-access.js")
    if (connection.id !== OPENWORK_CONNECTION_ID) return null
  }
  if (granted.actions.every((action) => action === "agent.rename")) return { granted }
  const { routineId } = granted
  if (routineId && await routineBelongsToAgent({ organizationId, agentId, routineId })) return { granted }
  return { refusal: "That routine does not belong to this agent." }
}
