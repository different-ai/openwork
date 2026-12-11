import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import {
  grantRecordPermissionSchema,
  listRecordPermissionsQuerySchema,
  parseRecordReference,
  parseWhoReference,
  recordPermissionListSchema,
  recordPermissionResponseSchema,
  resetRecordPermissionsSchema,
  type RecordReference,
} from "@openwork/types/den/record-permissions"
import { addAuditRequestResource } from "../../audit/request-capture.js"
import { requireFeature } from "../../features.js"
import { jsonValidator, orgMemberRoute, paramValidator, queryValidator, type OrganizationContextVariables } from "../../middleware/index.js"
import { forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema, ssoRequiredSchema, unauthorizedSchema } from "../../openapi.js"
import { ensureFreshPrivilegedSession, type PrivilegedSessionContext } from "../../privileged-session.js"
import {
  authorizeRecordPermissionChange,
  grantRecordPermission,
  listRecordPermissions,
  resetRecordPermissions,
  revokeRecordPermission,
} from "../../record-permissions/service.js"
import { RecordPermissionError, type RecordPermissionCaller, type RecordPermissionErrorCode } from "../../record-permissions/types.js"
import type { AuthContextVariables } from "../../session.js"
import { orgAccessFailureStatus } from "../org/shared.js"
import { personalAgentCaller } from "../personal-agents/sharing.js"

type RouteVariables = Partial<OrganizationContextVariables> & Partial<AuthContextVariables>
type ChangeTarget = { record: RecordReference } | { permissionId: string }
const permissionParams = z.object({ permissionId: z.string().min(1).max(160) })
const mcpRefusal = { error: "record_permission_forbidden", message: "An agent cannot change permissions. It can ask its owner with a change request." }
const about = "A permission row says who has read or write access to which record. For now, the only supported records are an agent's own name, brief, routines, memory, and history, and only that agent can hold the permission. A write row can let the agent's run skip asking a person before changing that record. A Block or Ask tool rule still wins, and a connector that is off stays off. Only the agent's owner can change these rows. Other combinations are refused because they are not supported yet."
const accessForbidden = jsonResponse("The caller cannot use this organization.", z.union([forbiddenSchema, ssoRequiredSchema]))
const writeForbidden = jsonResponse("Only the owner can change these rows after a recent sign-in. Agents cannot change them.", z.union([
  forbiddenSchema,
  ssoRequiredSchema,
  z.object({ error: z.literal("record_permission_forbidden"), message: z.string() }),
]))
const responses = {
  400: jsonResponse("The request is invalid or the permission is not supported.", z.union([
    invalidRequestSchema,
    z.object({ error: z.enum(["invalid_request", "record_permission_record_unsupported", "record_permission_who_unsupported", "record_permission_invalid"]), message: z.string() }),
  ])),
  401: jsonResponse("Sign in first.", unauthorizedSchema),
  404: jsonResponse("The record or permission was not found, or the feature is off.", notFoundSchema),
}
const failures = {
  record_not_found: { status: 404, message: "That record does not exist, or you cannot see it." },
  record_permission_not_found: { status: 404, message: "That permission does not exist, or was already removed." },
  record_permission_forbidden: { status: 403, message: "You cannot change permissions on this record." },
  record_permission_record_unsupported: { status: 400, message: "Not supported yet. Permissions on this kind of record are not stored or enforced yet." },
  record_permission_who_unsupported: { status: 400, message: "Not supported yet. This permission cannot be given to that person, team, or agent." },
  record_permission_invalid: { status: 400, message: "Choose once or an end date in the future, not both. A read permission cannot ask first or be once." },
} satisfies Record<RecordPermissionErrorCode, { status: 400 | 403 | 404; message: string }>

function describe(options: DescribeRouteOptions & { "x-mcp"?: true }) {
  return describeRoute({ "x-mcp": false, tags: ["Record permissions"], ...options })
}

function failure(error: unknown) {
  if (!(error instanceof RecordPermissionError)) throw error
  const { status, message } = failures[error.code]
  return { status, body: { error: error.code, message: error.explanation ?? message } }
}

const refuseMcpChange: MiddlewareHandler<{ Variables: RouteVariables }> = async (c, next) => {
  if (c.get("session")?.id === "mcp_internal") return c.json(mcpRefusal, 403)
  await next()
}

async function changeRecordPermissions<T extends object>(
  c: PrivilegedSessionContext,
  caller: RecordPermissionCaller,
  target: ChangeTarget,
  audit: (resource: { type: string; id: string }) => void,
  change: (input: { caller: RecordPermissionCaller; now: Date }) => Promise<T>,
) {
  try {
    const { resource } = await authorizeRecordPermissionChange({ caller, ...target })
    audit(resource)
    const fresh = ensureFreshPrivilegedSession(c)
    if (!fresh.ok) return { body: fresh.response, status: orgAccessFailureStatus(fresh.response) } as const
    return { body: await change({ caller, now: new Date() }), status: 200 } as const
  } catch (error) {
    return failure(error)
  }
}

export function registerRecordPermissionRoutes<T extends { Variables: RouteVariables }>(app: Hono<T>): void {
  const gate = requireFeature("personalAgents")

  app.get("/v1/record-permissions",
    describe({ operationId: "listRecordPermissions", "x-mcp": true, summary: "List record permissions", description: `Lists the rows on one record or the rows one agent holds, limited to records you can see. Pass record (for example, agent:<id>/routines) or for (for example, agent:<id>). ${about}`,
      responses: { ...responses, 200: jsonResponse("The current record permissions.", recordPermissionListSchema), 403: accessForbidden } }),
    orgMemberRoute(), gate, queryValidator(listRecordPermissionsQuerySchema), async (c) => {
      const { record, for: forWho } = c.req.valid("query")
      if ((record === undefined) === (forWho === undefined)) {
        return c.json({ error: "invalid_request", message: "Pass record or for, not both." }, 400)
      }
      const parsedRecord = record === undefined ? null : parseRecordReference(record)
      const who = forWho === undefined ? null : parseWhoReference(forWho)
      const target = parsedRecord ? { record: parsedRecord } : who ? { who } : null
      if (!target) {
        const message = record === undefined ? "Pass for as agent:<id>." : "Pass record as agent:<id> or agent:<id>/routines."
        return c.json({ error: "invalid_request", message }, 400)
      }
      try {
        const { permissions, resources } = await listRecordPermissions({ caller: personalAgentCaller(c), ...target })
        for (const resource of resources) addAuditRequestResource(c, resource)
        return c.json({ permissions }, 200)
      } catch (error) {
        const refused = failure(error)
        return c.json(refused.body, refused.status)
      }
    })

  app.post("/v1/record-permissions",
    describe({ operationId: "grantRecordPermission", summary: "Grant a record permission", description: `Adds or replaces a permission for the specified agent, access, and record. ${about}`,
      responses: { ...responses, 200: jsonResponse("The granted permission.", recordPermissionResponseSchema), 403: writeForbidden } }),
    orgMemberRoute(), gate, jsonValidator(grantRecordPermissionSchema), refuseMcpChange, async (c) => {
      const grant = c.req.valid("json")
      const result = await changeRecordPermissions(c, personalAgentCaller(c), { record: grant.record },
        (resource) => addAuditRequestResource(c, resource),
        async (input) => ({ permission: await grantRecordPermission({ ...input, grant }) }))
      return c.json(result.body, result.status)
    })

  app.delete("/v1/record-permissions/:permissionId",
    describe({ operationId: "revokeRecordPermission", summary: "Revoke a record permission", description: `Removes one permission by its id. ${about}`,
      responses: { ...responses, 200: jsonResponse("The removed permission.", recordPermissionResponseSchema), 403: writeForbidden } }),
    orgMemberRoute(), gate, paramValidator(permissionParams), refuseMcpChange, async (c) => {
      const { permissionId } = c.req.valid("param")
      const result = await changeRecordPermissions(c, personalAgentCaller(c), { permissionId },
        (resource) => addAuditRequestResource(c, resource),
        async (input) => ({ permission: await revokeRecordPermission({ ...input, permissionId }) }))
      return c.json(result.body, result.status)
    })

  app.post("/v1/record-permissions/reset",
    describe({ operationId: "resetRecordPermissions", summary: "Restore starter record permissions", description: `Replaces the permissions on the specified record and all its parts with the starter permissions. ${about}`,
      responses: { ...responses, 200: jsonResponse("The restored starter permissions.", recordPermissionListSchema), 403: writeForbidden } }),
    orgMemberRoute(), gate, jsonValidator(resetRecordPermissionsSchema), refuseMcpChange, async (c) => {
      const { record } = c.req.valid("json")
      const result = await changeRecordPermissions(c, personalAgentCaller(c), { record },
        (resource) => addAuditRequestResource(c, resource),
        async (input) => ({ permissions: await resetRecordPermissions({ ...input, record }) }))
      return c.json(result.body, result.status)
    })
}
