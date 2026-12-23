import { createHash, randomUUID } from "node:crypto"
import { and, desc, eq, gte, or, sql } from "@openwork-ee/den-db/drizzle"
import { ConnectorAccessRequestTable as requests } from "@openwork-ee/den-db/schema"
import { connectorAccessRequestListSchema, connectorAccessRequestResponseSchema, type ConnectorAccessRequest } from "@openwork/types/den/connector-access-requests"
import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { addAuditRequestResource, appendAuditChanges, auditChangeCapture, type AuditChangeEventInput } from "../../audit/request-capture.js"
import { ALL_EXTERNAL_MCP_PRESETS } from "../../capability-sources/external-mcp-presets.js"
import { db } from "../../db.js"
import { keysetAfter, keysetCursorQuerySchema, keysetPage } from "../../list-pagination.js"
import { requireFeature } from "../../features.js"
import { jsonValidator, orgMemberRoute, paramValidator, queryValidator, requireOrgPermission } from "../../middleware/index.js"
import { requireUserSessionMiddleware } from "../../middleware/current-user.js"
import { forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import { orgAccessFailureStatus, permissionFailureHeaders, requirePermission, type OrgRouteVariables } from "./shared.js"

const basePath = "/v1/mcp-connections/access-requests"
const resourceType = "connector_access_request"
const recentApprovalMs = 30 * 24 * 60 * 60 * 1000
const presetNames = new Map([
  ...ALL_EXTERNAL_MCP_PRESETS.map((preset): [string, string] => [preset.presetId, preset.displayName]),
  ["google-workspace", "Google Workspace"],
  ["microsoft-365", "Microsoft 365"],
])
const input = z.strictObject({
  presetId: z.string().max(128).refine((id) => id === "custom" || presetNames.has(id), "Choose a known connector preset or custom."),
  name: z.string().trim().min(1).max(160).refine((name) => !/[\p{Cc}\p{Bidi_Control}]/u.test(name), "Use a connector name without control characters."),
})
const listQuery = z.object({
  scope: z.literal("admin").optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: keysetCursorQuerySchema.optional(),
})
const params = z.object({ id: z.uuidv4() })
const conflictResponse = z.object({ error: z.literal("request_already_decided") })
const errors = {
  400: jsonResponse("Invalid request.", invalidRequestSchema),
  401: jsonResponse("Sign in required.", unauthorizedSchema),
  403: jsonResponse("A signed-in person with the required access is needed.", forbiddenSchema),
  404: jsonResponse("The request, organization, or feature is unavailable.", notFoundSchema),
}
const noStore: MiddlewareHandler = async (c, next) => {
  c.header("Cache-Control", "no-store")
  await next()
}
const gate = requireFeature("onboardingImprovement")
const adminPermissions = ["connections.manage", "connections.view"] as const

type RequestRow = typeof requests.$inferSelect

function serialize(row: RequestRow): ConnectorAccessRequest {
  const { id, presetId, name, requesterName, requesterMemberId, status, createdAt } = row
  return { id, presetId, name, requesterName, requesterMemberId, status, createdAt: createdAt.toISOString() }
}

function changeEvent(action: "create" | "approve" | "decline", organizationId: string, row: RequestRow): AuditChangeEventInput {
  return {
    action: `mcp_connection.access_request.${action}.record`,
    resources: [
      { type: resourceType, id: row.id, relationship: "target" },
      { type: "organization", id: organizationId, relationship: "parent" },
    ],
    changes: { before: action === "create" ? null : { status: "pending" }, after: { status: row.status }, changedFields: ["status"] },
  }
}

export function registerConnectorAccessRequestRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(basePath, describeRoute({
    tags: ["Capability Sources"], "x-mcp": false, operationId: "listConnectorAccessRequests",
    summary: "List connector access requests",
    description: "Lists the signed-in member's requests. Use scope=admin for pending requests and requests approved in the last 30 days (requires both connector management and view permissions).",
    responses: { 200: jsonResponse("Connector access requests.", connectorAccessRequestListSchema), ...errors },
  }), noStore, orgMemberRoute(), requireUserSessionMiddleware, gate, queryValidator(listQuery), async (c) => {
    const org = c.get("organizationContext")
    if (!org) return c.json({ error: "organization_not_found" }, 404)
    const { scope, cursor, limit = 100 } = c.req.valid("query")
    const admin = scope === "admin"
    if (admin) {
      for (const key of adminPermissions) {
        const permission = await requirePermission(c, key)
        if (!permission.ok) return c.json(permission.response, orgAccessFailureStatus(permission.response), permissionFailureHeaders(permission.response))
      }
    }
    const rows = await db.$primary.select().from(requests).where(and(
      eq(requests.organizationId, org.organization.id),
      admin ? or(
        eq(requests.status, "pending"),
        and(eq(requests.status, "approved"), gte(requests.decidedAt, new Date(Date.now() - recentApprovalMs))),
      ) : eq(requests.requesterMemberId, org.currentMember.id),
      cursor ? keysetAfter({ at: requests.createdAt, id: requests.id }, cursor) : undefined,
    )).orderBy(desc(requests.createdAt), desc(requests.id)).limit(limit + 1)
    const page = keysetPage(rows, limit, row => ({ at: row.createdAt, id: row.id }))
    return c.json({ items: page.items.map(serialize), nextCursor: page.nextCursor })
  })

  app.post(basePath, describeRoute({
    tags: ["Capability Sources"], "x-mcp": false, operationId: "createConnectorAccessRequest",
    summary: "Request connector access",
    description: "Adds a request to the organization's admin queue, or returns the member's existing request for that connector.",
    responses: { 200: jsonResponse("The request and current status.", connectorAccessRequestResponseSchema), ...errors },
  }), noStore, orgMemberRoute(), requireUserSessionMiddleware, gate, jsonValidator(input), async (c) => {
    const org = c.get("organizationContext")
    if (!org) return c.json({ error: "organization_not_found" }, 404)
    const { presetId, name } = c.req.valid("json")
    const displayName = presetNames.get(presetId) ?? name
    const key = presetId === "custom" ? `custom:${name.normalize("NFKC").replace(/\s+/gu, " ").toLowerCase()}` : presetId
    const requestKey = createHash("sha256").update(key).digest("hex")
    const id = randomUUID()
    const capture = auditChangeCapture(c)
    const organizationId = org.organization.id
    const requesterMemberId = org.currentMember.id
    const requesterName = c.get("user")?.name?.trim().slice(0, 255) || "Member"
    const item = await db.transaction(async (tx) => {
      await tx.insert(requests).values({ id, organizationId, requesterMemberId, requesterName, presetId, name: displayName, requestKey })
        .onDuplicateKeyUpdate({ set: { id: sql`${requests.id}` } })
      const [row] = await tx.select().from(requests).where(and(
        eq(requests.organizationId, organizationId), eq(requests.requesterMemberId, requesterMemberId), eq(requests.requestKey, requestKey),
      )).limit(1)
      if (!row) throw new Error("Connector access request was not stored.")
      if (row.id === id) await appendAuditChanges(tx, capture, [changeEvent("create", organizationId, row)])
      return serialize(row)
    })
    addAuditRequestResource(c, { type: resourceType, id: item.id, relationship: "target" })
    return c.json({ item })
  })

  for (const [action, status] of [["approve", "approved"], ["decline", "declined"]] as const) {
    app.post(`${basePath}/:id/${action}`, describeRoute({
      tags: ["Capability Sources"], "x-mcp": false, operationId: `${action}ConnectorAccessRequest`,
      summary: action === "approve" ? "Approve a connector access request" : "Decline a connector access request",
      description: "Records a decision only. Does not create a connection or change anyone's connector permissions.",
      responses: { 200: jsonResponse("The decided request.", connectorAccessRequestResponseSchema), 409: jsonResponse("A different decision was already recorded.", conflictResponse), ...errors },
    }), noStore, orgMemberRoute(), requireUserSessionMiddleware, gate,
    requireOrgPermission("connections.manage"), requireOrgPermission("connections.view"), paramValidator(params), async (c) => {
      const org = c.get("organizationContext")
      if (!org) return c.json({ error: "organization_not_found" }, 404)
      const organizationId = org.organization.id
      const { id } = c.req.valid("param")
      const capture = auditChangeCapture(c)
      const result = await db.transaction(async (tx) => {
        const target = and(eq(requests.organizationId, organizationId), eq(requests.id, id))
        const [row] = await tx.select().from(requests).where(target).limit(1).for("update")
        if (!row) return { kind: "missing" } as const
        if (row.status === status) return { kind: "ok", item: serialize(row) } as const
        if (row.status !== "pending") return { kind: "conflict" } as const
        await tx.update(requests).set({ status, decidedAt: new Date(), decidedByMemberId: org.currentMember.id }).where(target)
        const decided = { ...row, status }
        await appendAuditChanges(tx, capture, [changeEvent(action, organizationId, decided)])
        return { kind: "ok", item: serialize(decided) } as const
      })
      if (result.kind === "missing") return c.json({ error: "not_found" }, 404)
      if (result.kind === "conflict") return c.json({ error: "request_already_decided" }, 409)
      return c.json({ item: result.item })
    })
  }
}
