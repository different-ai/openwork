import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import {
  grantPersonalAgentRecordPermissionSchema,
  personalAgentRecordPermissionListSchema,
  personalAgentRecordPermissionResponseSchema,
} from "@openwork/types/den/personal-agents"
import { addAuditRequestResource } from "../../audit/request-capture.js"
import { jsonValidator, orgMemberRoute, paramValidator, type OrganizationContextVariables } from "../../middleware/index.js"
import { forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema, ssoRequiredSchema } from "../../openapi.js"
import { personalAgentAccess } from "../../personal-agents/access.js"
import { grantRecordPermission, listRecordPermissions, RecordPermissionError, resetRecordPermissions, revokeRecordPermission } from "../../personal-agents/record-permissions.js"
import { ensureFreshPrivilegedSession, type PrivilegedSessionContext } from "../../privileged-session.js"
import type { AuthContextVariables } from "../../session.js"
import { orgAccessFailureStatus } from "../org/shared.js"
import { personalAgentCaller, personalAgentForbidden } from "./sharing.js"

type RouteVariables = Partial<OrganizationContextVariables> & Partial<Pick<AuthContextVariables, "session">>
type RecordPermissionActor = { organizationId: string; agentId: string; actorMemberId: string; now: Date }
const idSchema = z.string().min(1).max(160)
const agentParams = z.object({ id: idSchema })
const permissionParams = agentParams.extend({ permissionId: idSchema })
const notFound = { error: "personal_agent_not_found" }
const ownerOnly = personalAgentForbidden("Only the owner can change what this agent may do to its own records.")
const noMcp = personalAgentForbidden("An agent cannot change its own permissions. It can ask its owner with a change request.")
const about = "A permission row can only let the agent skip asking before changing its own name, brief, routines or memory. Block and Ask tool rules still win, and a connector that is off stays off. Only the agent's owner can change these rows."
const aboutWrites = `${about} A manager's change is refused rather than sent to the owner as a request.`
const responses = {
  400: jsonResponse("Invalid request.", invalidRequestSchema),
  404: jsonResponse("Agent not found, or the feature is off.", notFoundSchema),
}
const writeForbidden = jsonResponse("Only the owner can change these rows after a recent sign-in. Agents cannot change them.", z.union([
  forbiddenSchema,
  ssoRequiredSchema,
  z.object({ error: z.literal("personal_agent_forbidden"), message: z.string() }),
]))
const grantInvalid = jsonResponse("The request is invalid or the permission is not supported.", z.union([
  invalidRequestSchema,
  z.object({ error: z.enum(["record_permission_subject_unsupported", "record_permission_invalid"]), message: z.string() }),
]))

const describe = (options: DescribeRouteOptions & { "x-mcp"?: true }) => describeRoute({ "x-mcp": false, tags: ["Agents"], ...options })

function failure(error: unknown) {
  if (error instanceof RecordPermissionError) {
    switch (error.message) {
      case "personal_agent_not_found": return { status: 404, body: notFound } as const
      case "personal_agent_forbidden": return { status: 403, body: ownerOnly } as const
      case "record_permission_not_found": return { status: 404, body: { error: error.message, message: "That permission is not on this agent, or was already removed." } } as const
      case "record_permission_subject_unsupported": return { status: 400, body: { error: error.message, message: "For now a permission on an agent's records can only be given to that agent itself." } } as const
      case "record_permission_invalid": return { status: 400, body: { error: error.message, message: "Choose once or an end date in the future, not both. A read permission cannot ask first or be once." } } as const
    }
  }
  return null
}

async function changeRecordPermissions<T extends object>(
  c: PrivilegedSessionContext,
  caller: ReturnType<typeof personalAgentCaller>,
  id: string,
  audit: (id: string) => void,
  change: (actor: RecordPermissionActor) => Promise<T>,
) {
  const access = await personalAgentAccess(caller, id)
  if (!access) return { status: 404, body: notFound } as const
  audit(access.agentId)
  if (c.get("session")?.id === "mcp_internal") return { status: 403, body: noMcp } as const
  if (access.role !== "owner") return { status: 403, body: ownerOnly } as const
  const fresh = ensureFreshPrivilegedSession(c)
  if (!fresh.ok) return { status: orgAccessFailureStatus(fresh.response), body: fresh.response } as const
  try {
    const body = await change({ organizationId: access.organizationId, agentId: access.agentId, actorMemberId: caller.memberId, now: new Date() })
    return { status: 200, body } as const
  } catch (error) {
    const refused = failure(error)
    if (!refused) throw error
    return refused
  }
}

export function registerPersonalAgentRecordPermissionRoutes<T extends { Variables: RouteVariables }>(app: Hono<T>, gate: MiddlewareHandler): void {
  app.get("/v1/personal-agents/:id/record-permissions",
    describe({ operationId: "listPersonalAgentRecordPermissions", "x-mcp": true, summary: "List an agent's record permissions", description: `Anyone who can use this agent can see its current record permissions. ${about}`,
      responses: { ...responses, 200: jsonResponse("The agent's current record permissions.", personalAgentRecordPermissionListSchema), 403: jsonResponse("The caller cannot use this organization.", z.union([forbiddenSchema, ssoRequiredSchema])) } }),
    orgMemberRoute(), gate, paramValidator(agentParams), async (c) => {
      const access = await personalAgentAccess(personalAgentCaller(c), c.req.valid("param").id)
      if (!access) return c.json(notFound, 404)
      addAuditRequestResource(c, { type: "personal_agent", id: access.agentId })
      const permissions = await listRecordPermissions({ organizationId: access.organizationId, agentId: access.agentId })
      return c.json({ permissions })
    })

  app.post("/v1/personal-agents/:id/record-permissions",
    describe({ operationId: "grantPersonalAgentRecordPermission", summary: "Grant an agent a permission on its own record", description: `Adds or replaces a permission for this agent on one of its own records. ${aboutWrites}`,
      responses: { ...responses, 200: jsonResponse("The granted permission.", personalAgentRecordPermissionResponseSchema), 400: grantInvalid, 403: writeForbidden } }),
    orgMemberRoute(), gate, paramValidator(agentParams), jsonValidator(grantPersonalAgentRecordPermissionSchema), async (c) => {
      const grant = c.req.valid("json")
      const result = await changeRecordPermissions(c, personalAgentCaller(c), c.req.valid("param").id,
        (id) => addAuditRequestResource(c, { type: "personal_agent", id }),
        async (actor) => ({ permission: await grantRecordPermission({ ...actor, grant }) }))
      return c.json(result.body, result.status)
    })

  app.delete("/v1/personal-agents/:id/record-permissions/:permissionId",
    describe({ operationId: "revokePersonalAgentRecordPermission", summary: "Revoke an agent's record permission", description: `Removes one permission from this agent. ${aboutWrites}`,
      responses: { ...responses, 200: jsonResponse("The removed permission.", personalAgentRecordPermissionResponseSchema), 403: writeForbidden, 404: jsonResponse("Agent or permission not found, or the feature is off.", notFoundSchema) } }),
    orgMemberRoute(), gate, paramValidator(permissionParams), async (c) => {
      const { id, permissionId } = c.req.valid("param")
      const result = await changeRecordPermissions(c, personalAgentCaller(c), id,
        (agentId) => addAuditRequestResource(c, { type: "personal_agent", id: agentId }),
        async (actor) => ({ permission: await revokeRecordPermission({ ...actor, permissionId }) }))
      return c.json(result.body, result.status)
    })

  app.post("/v1/personal-agents/:id/record-permissions/reset",
    describe({ operationId: "resetPersonalAgentRecordPermissions", summary: "Restore an agent's starter record permissions", description: `Replaces this agent's record permissions with the starter permissions. ${aboutWrites}`,
      responses: { ...responses, 200: jsonResponse("The restored starter permissions.", personalAgentRecordPermissionListSchema), 403: writeForbidden } }),
    orgMemberRoute(), gate, paramValidator(agentParams), async (c) => {
      const result = await changeRecordPermissions(c, personalAgentCaller(c), c.req.valid("param").id,
        (id) => addAuditRequestResource(c, { type: "personal_agent", id }),
        async (actor) => ({ permissions: await resetRecordPermissions(actor) }))
      return c.json(result.body, result.status)
    })
}
