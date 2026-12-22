import { AuditLogError, appendAuditEvent, setAuditCaptureState, type AuditContext, type AuditEventInput } from "@openwork-ee/den-db/audit-log"
import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { MemberTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { auditCaptureUpdateSchema, auditEventsResponseSchema, type AuditCaptureUpdate, auditEventTypesResponseSchema, auditOperationOutcomeSchema, auditOperationsResponseSchema, auditOriginSchema, auditUsageResponseSchema } from "@openwork/types/den/audit"
import type { Context, Hono } from "hono"
import type { RequestIdVariables } from "hono/request-id"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { initializeAuditPolicyInTx, readAuditAvailability, readEffectiveAuditPolicy, recheckAuditEntitlement } from "../../audit/capture.js"
import { supportedAuditEventTypes } from "../../audit/coverage.js"
import { AuditReadError } from "../../audit/cursors.js"
import { auditCsv, auditNdjson } from "../../audit/exports.js"
import { withAuditRetry } from "../../audit/retry.js"
import { auditExportQuerySchema, auditOperationsQuerySchema, auditPageQuerySchema, listAuditEvents, listAuditExportEvents, listAuditOperations, readAuditUsage } from "../../audit/queries.js"
import { db } from "../../db.js"
import { env } from "../../env.js"
import { jsonValidator, orgPermissionRoute } from "../../middleware/index.js"
import { appLogger } from "../../observability/logger.js"
import { resolvePermissionsForMember } from "../../permissions/resolve.js"
import { denTypeIdSchema, enterprisePlanRequiredSchema, forbiddenSchema, invalidRequestSchema, jsonResponse, ssoRequiredSchema, unauthorizedSchema } from "../../openapi.js"
import { permissionDeniedResponse, permissionFailureHeaders, type OrgRouteVariables } from "./shared.js"

type Variables = OrgRouteVariables & RequestIdVariables
type AuditRouteDescription = DescribeRouteOptions & { "x-mcp": false }
type AuditRouteContext = Pick<Context, "req" | "header" | "json"> & {
  get: <K extends "organizationContext" | "apiKey" | "requestId">(key: K) => Variables[K]
}
const describeAuditRoute = (options: AuditRouteDescription) => describeRoute({ security: [{ denApiKey: [] }, { bearerAuth: [] }], ...options })
const coverage = "Organization administrator access to currently captured, retained audit history only; this is not coverage of every cloud action. Requires deployment visibility. Legacy arbitrary payloads are preserved separately and are not backfilled or returned. One operation may contain multiple child events. Visibility is independent of capture entitlement. No duration, charge or continuous-drain guarantee is made."
const pagination = "Default limit 50, maximum 100. Cursors are signed, organization/filter/mode scoped and expire 24 hours after the first page (not renewed). Repeat the same filters; limit may change. snapshotAt freezes the page set: events recorded after it are excluded, including later children of an existing operation. Events are ordered by their time-ordered IDs; there is no per-organization sequence. Exports leave out the last few seconds so in-flight writes cannot land behind a page already read. Start a new snapshot to see newer events. This is not a lossless-drain or retention protection guarantee."
const filterDescription = "Time filters are inclusive operation-start bounds (ISO date or offset date-time; date-only means UTC midnight). actorId is the initiating user ID; outcome is the current OPERATION outcome, not an event outcome. action matches an exact stable action of any child event within the snapshot. searchId is an exact case-sensitive ID match (1..255 characters, no controls), not free-text search: operation ID OR any canonical retained child event ID, child envelope requestId or child resource reference ID, scoped to this organization and operation within the snapshot. Legacy payloads are not searched. All other filters are AND combined with searchId. Resource filters match stored references within the snapshot, without live-resource joins; resourceType requires resourceId. Operation outcome/count/byte projections remain current rather than historical as-of-snapshot values."
const errors = {
  400: jsonResponse("Malformed query, cursor, mismatched filters, operation scope or export format.", z.object({ error: z.enum(["audit_invalid_query", "audit_invalid_cursor"]) })),
  401: jsonResponse("Authentication required.", unauthorizedSchema),
  402: jsonResponse("Audit logs requires an Enterprise plan or explicit self-hosted installation entitlement.", enterprisePlanRequiredSchema),
  403: jsonResponse("Organization administrator permission and visibility required.", z.object({ error: z.enum(["forbidden", "audit_visibility_disabled"]), message: z.string().optional() })),
  404: jsonResponse("Organization or retained operation not found, including foreign-tenant targets.", z.object({ error: z.enum(["organization_not_found", "audit_operation_not_found"]) })),
  410: jsonResponse("Cursor expired.", z.object({ error: z.enum(["audit_cursor_expired"]) })),
  503: jsonResponse("Audit storage or required access capture unavailable; no audit content is released.", z.object({ error: z.enum(["audit_unavailable", "audit_storage_inconsistent"]) })),
}
const filterParameters: NonNullable<DescribeRouteOptions["parameters"]> = [
  ...([["from", "lower"], ["to", "upper"]] as const).map(([name, bound]) => ({
    in: "query", name,
    schema: { anyOf: [{ type: "string", format: "date" }, { type: "string", format: "date-time", maxLength: 40 }] },
    description: `Inclusive ${bound} bound on the operation's first-recorded time; unbounded when omitted. Use \`YYYY-MM-DD\` (UTC midnight) or \`YYYY-MM-DDTHH:MM:SS[.fraction]\` followed by \`Z\` or \`±HH:MM\`, e.g. \`2026-11-01T00:00:00+08:00\`. Seconds and a time zone are required for date-times; numeric offsets must include a colon. \`from\` must not be later than \`to\`.`,
  } satisfies NonNullable<DescribeRouteOptions["parameters"]>[number])),
  { in: "query", name: "actorId", schema: { type: "string", pattern: "^usr_[0-7][0-9a-hjkmnp-tv-z]{25}$" }, description: "Initiating user ID, not a delegated event actor or membership ID." },
  { in: "query", name: "action", schema: { type: "string", minLength: 1, maxLength: 128, pattern: "^[a-z][a-z0-9_.-]*$" }, description: "Exact stable action of any child event within the snapshot. See `GET /v1/audit/event-types` for supported actions." },
  { in: "query", name: "outcome", schema: { type: "string", enum: auditOperationOutcomeSchema.options }, description: "Current operation outcome; not an individual event outcome." },
  { in: "query", name: "origin", schema: { type: "string", enum: auditOriginSchema.options }, description: "Stored operation origin." },
  { in: "query", name: "searchId", schema: { type: "string", minLength: 1, maxLength: 255, pattern: "^[^\\u0000-\\u001f\\u007f-\\u009f]+$" }, description: "Exact case-sensitive operation, child event, child request or stored child resource reference ID within the snapshot; OR across ID kinds, AND with other filters. Not free-text or legacy payload search." },
  { in: "query", name: "resourceId", schema: { type: "string", minLength: 1, maxLength: 255, pattern: "^[^\\u0000-\\u001f\\u007f]+$" }, description: "Exact case-sensitive stored reference ID from any child within the snapshot. No live-resource lookup." },
  { in: "query", name: "resourceType", schema: { type: "string", minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9_.-]*$" }, description: "Type of the same stored reference matched by resourceId. Requires resourceId." },
]
const pageParameters: NonNullable<DescribeRouteOptions["parameters"]> = [
  { in: "query", name: "limit", schema: { type: "integer", minimum: 1, maximum: 100, default: 50 }, description: "Maximum rows in this page." },
  { in: "query", name: "cursor", schema: { type: "string", maxLength: 4096 }, description: "Opaque nextCursor from the prior page of the same query and mode." },
]
function queryInput(c: AuditRouteContext) {
  const entries = Object.entries(c.req.queries())
  if (entries.some(([, values]) => values.length !== 1)) throw new AuditReadError("audit_invalid_query")
  return Object.fromEntries(entries.map(([name, values]) => [name, values[0]]))
}
function parseQuery<T>(schema: z.ZodType<T>, c: AuditRouteContext): T {
  const parsed = schema.safeParse(queryInput(c))
  if (!parsed.success) throw new AuditReadError("audit_invalid_query")
  return parsed.data
}

const AUDIT_ENTERPRISE_REQUIRED_BODY = {
  error: "enterprise_plan_required",
  feature: "auditLogs",
  plan: "enterprise",
  message: "Audit logs requires an Enterprise plan or explicit self-hosted installation entitlement.",
} as const

async function serveAudit(c: AuditRouteContext, action: "event_types" | "operations" | "events" | "usage" | "export", read: (organizationId: string) => Promise<Response>, operationId?: string) {
  c.header("Cache-Control", "no-store")
  if (!("auditVisibilityEnabled" in env && env.auditVisibilityEnabled === true)) return c.json({ error: "audit_visibility_disabled" }, 403)
  const organization = c.get("organizationContext")
  if (!organization) return c.json({ error: "organization_not_found" }, 404)
  try {
    const availability = await readAuditAvailability(db, organization.organization.id)
    if (!availability.entitlement.enabled) return c.json(AUDIT_ENTERPRISE_REQUIRED_BODY, 402)
    if (operationId !== undefined && !denTypeIdSchema("auditOperation").safeParse(operationId).success) throw new AuditReadError("audit_invalid_query")
    const credentialId = c.get("apiKey")?.id
    const context: AuditContext = {
      organizationId: organization.organization.id,
      actor: { type: "user", id: organization.currentMember.userId, memberId: organization.currentMember.id, ...(credentialId ? { credentialId } : {}) },
      principalKey: `user:${organization.currentMember.userId}:member:${organization.currentMember.id}:key:${credentialId ?? "session"}`,
      kind: "audit.access", scope: operationId ?? `audit.${action}`, origin: "api", originTrust: "authenticated", requestId: c.get("requestId") ?? createDenTypeId("request"),
    }
    const retry = { idempotent: true, requestId: context.requestId ?? null, organizationId: context.organizationId }
    const capture = await withAuditRetry(() => db.transaction(async (tx) => {
      await readAuditAvailability(tx, context.organizationId)
      const policy = await readEffectiveAuditPolicy(tx, context.organizationId, env.auditCaptureEnabled)
      const category = policy?.categories.includes("access") ? "access" : policy?.categories.includes("read") ? "read" : null
      if (!policy || !category) return null
      const event: AuditEventInput = { action: `audit.${action}.requested`, category, outcome: "unknown", resources: [{ type: operationId ? "audit_operation" : "audit_collection", id: operationId ?? `audit.${action}`, relationship: "target" }] }
      const intent = await appendAuditEvent(tx, { context, policy, event: { ...event, idempotencyKey: `${context.requestId}:requested` } })
      if (!intent) throw new Error("audit_access_not_recorded")
      return { policy, event, intent }
    }), { ...retry, label: `audit.${action}.requested` })
    const response = await read(organization.organization.id)
    await withAuditRetry(() => db.transaction(async (tx) => {
      await readAuditAvailability(tx, context.organizationId)
      if (!capture) return
      await recheckAuditEntitlement(tx, context.organizationId)
      const served = await appendAuditEvent(tx, { context, policy: capture.policy, event: { ...capture.event, action: `audit.${action}.served`, outcome: "succeeded", idempotencyKey: `${context.requestId}:served` } })
      if (served?.operationId !== capture.intent.operationId) throw new Error("audit_access_operation_changed")
    }), { ...retry, label: `audit.${action}.served` })
    return response
  } catch (error) {
    if (error instanceof AuditReadError) return c.json({ error: error.code }, error.status)
    const cause = error instanceof Error && typeof error.cause === "object" && error.cause !== null ? error.cause : null
    appLogger.error("audit read failed", {
      action,
      organization_id: organization.organization.id,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      cause_code: cause && "code" in cause && typeof cause.code === "string" ? cause.code : null,
      cause_errno: cause && "errno" in cause && typeof cause.errno === "number" ? cause.errno : null,
    })
    return c.json({ error: "audit_unavailable" }, 503)
  }
}

export async function setOrganizationAuditCapture(params: {
  organizationId: DenTypeId<"organization">
  member: { id: DenTypeId<"member">; userId: DenTypeId<"user"> }
  credentialId: string | undefined
  requestId: string
  input: AuditCaptureUpdate
}): Promise<"forbidden" | "enterprise_plan_required" | "audit_capture_unavailable" | null> {
  const { input, credentialId } = params
  return db.transaction(async (tx) => {
    const { entitlement } = await readAuditAvailability(tx, params.organizationId)
    const [member] = await tx.select().from(MemberTable).where(and(eq(MemberTable.id, params.member.id), eq(MemberTable.organizationId, params.organizationId), eq(MemberTable.userId, params.member.userId), isNull(MemberTable.removedAt))).limit(1)
    if (!member) return "forbidden"
    const permissions = await resolvePermissionsForMember({ organizationId: params.organizationId, memberId: member.id, database: tx })
    if (!permissions.has("audit.manage")) return "forbidden"
    if (!entitlement.enabled) return "enterprise_plan_required"
    if (input.captureOn && !env.auditCaptureEnabled) return "audit_capture_unavailable"
    const initialization = await initializeAuditPolicyInTx(tx, params.organizationId, env.auditCaptureEnabled)
    if (input.expectedRevision === 0 && initialization.policy && !initialization.initialized) throw new AuditLogError("audit_policy_changed")
    if (initialization.initialized && input.expectedRevision !== 0) throw new AuditLogError("audit_policy_changed")
    await setAuditCaptureState(tx, { ...input, expectedRevision: initialization.initialized && input.expectedRevision === 0 ? 1 : input.expectedRevision, context: {
      organizationId: params.organizationId, actor: { type: "user", id: member.userId, memberId: member.id, ...(credentialId ? { credentialId } : {}) },
      principalKey: `user:${member.userId}:member:${member.id}:key:${credentialId ?? "session"}`,
      kind: "audit.policy", scope: params.organizationId, origin: "api", originTrust: "authenticated", requestId: params.requestId,
    } })
    return null
  })
}

export function registerOrgAuditRoutes<T extends { Variables: Variables }>(app: Hono<T>) {
  app.patch("/v1/audit/settings", describeAuditRoute({
    operationId: "updateAuditCapture", tags: ["Organizations"], "x-mcp": false, summary: "Set organization audit capture",
    description: "Fresh organization administrator authorization and visibility required. Only captureOn and expectedRevision are accepted. Enabling requires Enterprise or explicit installation entitlement and capture rollout availability. A missing policy is initialized with server-owned temporary defaults; expectedRevision=0 is accepted only by the initializing request. Explicit OFF initializes and disables atomically, never publishing intermediate ON. Disabling remains available after entitlement loss. Revision conflicts require refresh; matching no-ops do not record duplicate events. Changes and immutable lifecycle evidence commit atomically. Existing capacity configuration and retained history are unchanged.",
    responses: { ...errors,
      200: jsonResponse("Latest audit policy, entitlement and retained usage.", auditUsageResponseSchema),
      400: jsonResponse("Only captureOn and a nonnegative safe expectedRevision are accepted.", invalidRequestSchema),
      402: jsonResponse("Enabling capture requires audit availability.", enterprisePlanRequiredSchema),
      403: jsonResponse("Administrator permission, fresh authentication and visibility required.", z.union([forbiddenSchema, z.object({ error: z.enum(["audit_visibility_disabled"]) })])),
      409: jsonResponse("Refresh a changed policy or wait for capture rollout.", z.object({ error: z.enum(["audit_policy_changed", "audit_policy_not_configured", "audit_capture_unavailable"]) })),
    },
  } satisfies AuditRouteDescription), orgPermissionRoute("audit.manage"), jsonValidator(auditCaptureUpdateSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    if (!env.auditVisibilityEnabled) return c.json({ error: "audit_visibility_disabled" }, 403)
    const organization = c.get("organizationContext")
    const input = c.req.valid("json")
    try {
      const rejection = await setOrganizationAuditCapture({
        organizationId: organization.organization.id,
        member: { id: organization.currentMember.id, userId: organization.currentMember.userId },
        credentialId: c.get("apiKey")?.id,
        requestId: c.get("requestId") ?? createDenTypeId("request"),
        input,
      })
      if (rejection === "forbidden") {
        const denied = permissionDeniedResponse("audit.manage")
        return c.json(denied, 403, permissionFailureHeaders(denied))
      }
      if (rejection === "enterprise_plan_required") return c.json(AUDIT_ENTERPRISE_REQUIRED_BODY, 402)
      if (rejection === "audit_capture_unavailable") return c.json({ error: rejection }, 409)
      return c.json(await readAuditUsage({ database: db, organizationId: organization.organization.id }, env.auditCaptureEnabled))
    } catch (error) {
      if (error instanceof AuditReadError) return c.json({ error: error.code }, error.status)
      if (error instanceof AuditLogError && (error.code === "audit_policy_changed" || error.code === "audit_policy_not_configured")) return c.json({ error: error.code }, 409)
      return c.json({ error: "audit_unavailable" }, 503)
    }
  })

  app.get("/v1/audit/event-types", describeAuditRoute({
    operationId: "getAuditEventTypes", tags: ["Organizations"], "x-mcp": false, summary: "List supported audit event types",
    description: "Organization administrator, the auditLogs feature on for the organization (read fresh) and audit visibility required. Returns the static supported semantic action catalog from the executable provider, audit-read, capture-settings, default-policy and pilot-policy coverage registries, including hidden child actions and this endpoint's access events. Unique deterministic lexicographic order. This fixed bounded catalog needs no pagination or observed full-history DISTINCT scan. It is independent of loaded rows, time/filter selection and capture category enablement, including empty history; support does not imply this organization has events of every type or that every cloud action is captured. Legacy event types are excluded. Access capture uses the same content-free requested/served policy as other audit reads.",
    responses: { ...errors, 200: jsonResponse("The full static supported action catalog, not observed tenant event counts.", auditEventTypesResponseSchema) },
  } satisfies AuditRouteDescription), orgPermissionRoute("audit.view"), (c) => serveAudit(c, "event_types", async () => {
    parseQuery(z.object({}).strict(), c)
    return c.json(auditEventTypesResponseSchema.parse({ eventTypes: supportedAuditEventTypes() }))
  }))

  app.get("/v1/audit/operations", describeAuditRoute({
    operationId: "getAuditOperations", tags: ["Organizations"], "x-mcp": false, summary: "List retained audit operations",
    description: `${coverage} ${pagination} ${filterDescription} Newest operations first, ordered by server first-recorded time then ID. Summary action and resources describe the FIRST event only (at most 256 stored references), not all affected resources. Expand events for complete evidence; X-Audit-Resource-Scope is first_event.`,
    parameters: [...pageParameters, ...filterParameters],
    responses: { ...errors, 200: { ...jsonResponse("One bounded summary per operation.", auditOperationsResponseSchema), headers: { "X-Audit-Resource-Scope": { schema: { type: "string", enum: ["first_event"] }, description: "Summary references are from the first event only, not an exhaustive operation inventory." } } } },
  } satisfies AuditRouteDescription), orgPermissionRoute("audit.view"), (c) => serveAudit(c, "operations", async (organizationId) => {
    const query = parseQuery(auditOperationsQuerySchema, c)
    const result = await listAuditOperations({ database: db, organizationId, secret: env.betterAuthSecret }, query)
    c.header("X-Audit-Resource-Scope", "first_event")
    return c.json(result)
  }))

  app.get("/v1/audit/operations/:operationId/events", describeAuditRoute({
    operationId: "getAuditOperationEvents", tags: ["Organizations"], "x-mcp": false, summary: "List retained operation events",
    description: `${coverage} ${pagination} Events are in ascending event ID (recording time) order and carry complete versioned envelopes. Missing or foreign retained operations return the same 404.`,
    parameters: [...pageParameters, { in: "path", name: "operationId", required: true, schema: { type: "string", pattern: "^aop_[0-7][0-9a-hjkmnp-tv-z]{25}$" } }],
    responses: { ...errors, 200: jsonResponse("A bounded ascending page of event envelopes.", auditEventsResponseSchema) },
  } satisfies AuditRouteDescription), orgPermissionRoute("audit.view"), (c) => {
    const operationId = c.req.param("operationId")
    return serveAudit(c, "events", async (organizationId) => c.json(await listAuditEvents({ database: db, organizationId, secret: env.betterAuthSecret }, parseQuery(auditPageQuerySchema, c), operationId)), operationId)
  })

  app.get("/v1/audit/usage", describeAuditRoute({
    operationId: "getAuditUsage", tags: ["Organizations"], "x-mcp": false, summary: "Read audit retention usage",
    description: `${coverage} Reads the stored policy and tenant totals, plus the oldest retained operation. Totals are recomputed by a scheduled usage refresh, not on every write; measuredAt is when they were last computed. Capture requires audit entitlement, organization captureOn and the deployment capture flag. A ready organization without a policy is lazily initialized ON, including on this GET, with one system lifecycle event. Temporary defaults: 6,000,000 retained OPERATIONS (not child events), 300-second grouping window, change/security/execution/access/request/lifecycle categories, cloud/delete_oldest for Enterprise or operator/keep_all for explicit self-hosted entitlement. Existing OFF and custom policies are preserved. These are provisional declarations, not enforced caps: no billing, cleanup or deletion is activated. Drains are not configured. Logical bytes are not physical database size; access capture may itself add one operation.`,
    responses: { ...errors, 200: jsonResponse("Current stored audit policy and the last computed usage totals, without a history scan.", auditUsageResponseSchema) },
  } satisfies AuditRouteDescription), orgPermissionRoute("audit.view"), (c) => serveAudit(c, "usage", async (organizationId) => {
    parseQuery(z.object({}).strict(), c)
    return c.json(await readAuditUsage({ database: db, organizationId }, "auditCaptureEnabled" in env && env.auditCaptureEnabled === true))
  }))

  app.get("/v1/audit/export", describeAuditRoute({
    operationId: "getAuditExport", tags: ["Organizations"], "x-mcp": false, summary: "Export one audit snapshot page",
    description: `Requires View audit history (\`audit.view\`) and deployment audit visibility. For scripts, send an organization API key in \`x-api-key\` without a Bearer prefix; its owner must be a current member with that permission.

Exports retained, structured events only; not every cloud action is recorded. Omitted filters impose no restriction; supplied filters combine with AND.

Read \`X-Audit-Next-Cursor\` from the response headers, not the body. Pass it as \`cursor\`; stop when a successful response omits the header, even if the page is full.

[Download audit history with the API](https://openworklabs.com/docs/cloud/export-audit-logs) · [Audit export rules](https://openworklabs.com/docs/cloud/audit-export-api) · [How export snapshots and cursors work](https://openworklabs.com/docs/cloud/audit-logs#how-export-snapshots-and-cursors-work).`,
    parameters: [
      { ...pageParameters[0], description: "Maximum child events per page, excluding the CSV column header. Send decimal digits only, with no leading zero, sign, spaces or decimal point." },
      { in: "query", name: "cursor", schema: { type: "string", minLength: 1, maxLength: 4096 }, description: "Omit for the first page. For later pages, URL-encode the entire opaque X-Audit-Next-Cursor response header value." },
      ...filterParameters,
      { in: "query", name: "format", schema: { type: "string", enum: ["ndjson", "csv"], default: "ndjson" }, description: "Attachment format." },
    ],
    responses: {
      200: {
        description: "One attachment page of retained, structured child events from matching operations, ordered by ascending event ID. `Content-Type` is `application/x-ndjson; charset=utf-8` for NDJSON or `text/csv; charset=utf-8` for CSV.",
        content: {
          "application/x-ndjson": { schema: { type: "string", description: "One complete audit event envelope per line, or an empty body when no events match." } },
          "text/csv": { schema: { type: "string", description: "Summary fields only, without before or after values. References and changed-field names are JSON cells. Each page starts with a header row, even if no events match. Rows end with CRLF. Every cell is quoted. Formula-leading =, +, -, @, tab, CR or LF (including after leading whitespace or control characters) trigger an apostrophe prefix. Backslashes are doubled; control characters and Unicode line and paragraph separators use literal Unicode escapes." } },
        },
        headers: {
          "X-Audit-Next-Cursor": { description: "Present only when more eligible events remain. Use its entire value as the next request's cursor query parameter.", schema: { type: "string" } },
          "X-Audit-Snapshot-At": { required: true, description: "UTC cutoff, set to server time minus five seconds on the first page and unchanged on later pages. Events recorded after it are excluded.", schema: { type: "string", format: "date-time" } },
          "Content-Disposition": { required: true, description: 'Attachment with a filename of the form `audit-<snapshot Unix time in milliseconds>.<format>`; the same on every page of a snapshot.', schema: { type: "string", example: 'attachment; filename="audit-1793462400000.ndjson"' } },
        },
      },
      400: jsonResponse("`audit_invalid_query`: invalid parameters. All parameters are optional; unknown, repeated or empty parameters are rejected. `audit_invalid_cursor`: the cursor is invalid or does not match the organization, format or filters.", z.object({ error: z.enum(["audit_invalid_query", "audit_invalid_cursor"]) })),
      401: jsonResponse("`unauthorized`: authentication failed or Den throttled the API key (401, not 429).", unauthorizedSchema),
      402: errors[402],
      403: jsonResponse("`forbidden`: access denied or missing `audit.view`. `audit_visibility_disabled`: deployment audit visibility (`DEN_AUDIT_VISIBILITY_ENABLED`, on by default) is off. `sso_required`: organization SSO is required for the session; does not apply to API keys.", z.union([
        z.object({ error: z.literal("forbidden"), message: z.string(), code: z.literal("requires_admin").optional(), retryable: z.literal(false).optional(), action_url: z.string().optional(), requiredPermission: z.literal("audit.view").optional() }),
        z.object({ error: z.literal("audit_visibility_disabled") }),
        ssoRequiredSchema,
      ])),
      404: jsonResponse("`organization_not_found`: no organization context could be resolved for the authenticated user.", z.object({ error: z.literal("organization_not_found") })),
      410: errors[410],
      503: jsonResponse("`audit_unavailable`: audit storage or required access recording failed. `audit_storage_inconsistent`: retained audit data failed integrity checks. No export data is returned.", z.object({ error: z.enum(["audit_unavailable", "audit_storage_inconsistent"]) })),
    },
  } satisfies AuditRouteDescription), orgPermissionRoute("audit.view"), (c) => serveAudit(c, "export", async (organizationId) => {
    const query = parseQuery(auditExportQuerySchema, c)
    const result = await listAuditExportEvents({ database: db, organizationId, secret: env.betterAuthSecret }, query)
    const content = query.format === "csv" ? auditCsv(result.events) : auditNdjson(result.events)
    const headers = new Headers({ "Content-Type": query.format === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson; charset=utf-8", "Content-Disposition": `attachment; filename="audit-${Date.parse(result.snapshotAt)}.${query.format}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Audit-Snapshot-At": result.snapshotAt })
    if (result.nextCursor) headers.set("X-Audit-Next-Cursor", result.nextCursor)
    return new Response(content, { headers })
  }))
}
