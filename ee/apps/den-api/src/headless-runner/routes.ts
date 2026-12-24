import * as crypto from "node:crypto"
import type { Context, Env, Hono } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { headlessModelAccessSchema } from "@openwork-ee/headless-protocol"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { sandboxRunnerDecisionSchema, sandboxRunnerUseSchema, type SandboxRunnerDecision } from "@openwork/types/den/sandbox-link"
import { attributeAuditRequest, auditServiceAttribution } from "../audit/request-capture.js"
import { runnerFile, runnerFolder } from "../drives/runner.js"
import { serveDrive } from "../routes/org/drive.js"
import { db } from "../db.js"
import { env } from "../env.js"
import { getOrganizationFeatures } from "../features.js"
import { tokenRoute } from "../middleware/index.js"
import { appLogger } from "../observability/logger.js"
import { jsonResponse } from "../openapi.js"
import { resolveSandboxLink } from "../sandbox-link/resolver.js"
import { authenticateSiteLoginCaller, listSiteLogins, parseSiteLoginOrigin, prepareSiteLoginSeal, releaseSiteLogins } from "../secrets/site-logins.js"
import { activeHeadlessResumeGrantMember, exchangeHeadlessResumeGrant, findHeadlessResumeGrant } from "./resume-grants.js"
import { HEADLESS_INDEX_MAX_UPDATES, HEADLESS_INDEX_ROUTE, headlessIndexRequestSchema, ingestHeadlessIndexUpdates } from "./session-index.js"

const logger = appLogger.child({ component: "headless_resume_token" })

type HeadlessRouteOptions = DescribeRouteOptions & { "x-mcp": false }
const describeHeadlessRoute = (options: HeadlessRouteOptions) => describeRoute(options)

const exchangeBodySchema = z.object({
  grant: z.string().min(1).max(256),
  sessionId: z.string().min(1).max(256),
  messageId: z.string().min(1).max(256),
  model: z.string().min(1).max(512).optional(),
  modelAccessRequired: z.boolean().optional(),
}).strict()

const exchangeResponseSchema = z.object({ mcpToken: z.string(), expiresAt: z.iso.datetime(), readOnly: z.boolean(), modelAccess: headlessModelAccessSchema.optional() })
const exchangeErrorSchema = z.object({
  error: z.enum([
    "not_found",
    "unauthorized",
    "invalid_request",
    "grant_invalid",
    "grant_expired",
    "grant_revoked",
    "grant_mismatch",
    "membership_inactive",
    "model_unavailable",
    "feature_disabled",
    "exchange_failed",
  ]),
})
const rateLimitedSchema = z.object({ error: z.literal("rate_limited"), retryAfterMs: z.number().int().positive() })

const indexResultSchema = z.object({
  sessionId: z.string(),
  version: z.number().int(),
  status: z.enum(["ok", "stale", "rejected"]),
  error: z.enum(["invalid_update", "capability_invalid", "capability_expired", "capability_mismatch", "index_disabled", "rate_limited", "session_conflict"]).optional(),
})
const indexResponseSchema = z.object({ results: z.array(indexResultSchema) })
const indexErrorSchema = z.object({ error: z.enum(["not_found", "unauthorized", "invalid_request", "index_failed"]) })

const siteLoginListBodySchema = z.object({ mcpToken: z.string().optional().default("") }).strict()
const siteLoginReleaseBodySchema = siteLoginListBodySchema.extend({
  sessionId: z.string().min(1).max(256),
  origin: z.string(),
  publicKey: z.string(),
})
const siteLoginMetadataSchema = z.object({ name: z.string(), username: z.string(), version: z.number().int() })
const siteLoginListResponseSchema = z.object({
  logins: z.array(siteLoginMetadataSchema.extend({ origin: z.string(), usable: z.boolean() })),
})
const siteLoginReleaseResponseSchema = z.object({
  sealed: z.string().nullable(),
  logins: z.array(siteLoginMetadataSchema.extend({ label: z.string() })),
  waiting: z.array(siteLoginMetadataSchema.pick({ name: true })),
})
const siteLoginErrorSchema = z.object({
  error: z.enum(["invalid_request", "unauthorized", "token_invalid", "read_only", "agent_unavailable", "not_found", "feature_disabled"]),
})
const siteLoginErrors = {
  400: jsonResponse("Invalid request.", siteLoginErrorSchema),
  401: jsonResponse("Missing or wrong callback token.", siteLoginErrorSchema),
  403: jsonResponse("The MCP credential is invalid, read only, or for an unavailable agent.", siteLoginErrorSchema),
  404: jsonResponse("Runner callbacks or organization secrets are disabled.", siteLoginErrorSchema),
}

async function siteLoginRequest(c: Context, mcpToken: string) {
  const auth = await authenticateSiteLoginCaller(c.req.raw, mcpToken)
  if (!auth.ok) return c.json({ error: auth.error }, auth.status)
  const audited = await attributeAuditRequest(c, {
    organizationId: auth.caller.organizationId,
    ...auditServiceAttribution("headless-runner", null, { memberId: auth.caller.actingMemberId }),
  })
  if (!audited.ok) return audited.response
  c.header("Cache-Control", "no-store")
  return auth.caller
}

function sameSecret(presented: string, expected: string) {
  const left = new Uint8Array(crypto.createHash("sha256").update(presented).digest())
  const right = new Uint8Array(crypto.createHash("sha256").update(expected).digest())
  return crypto.timingSafeEqual(left, right)
}

function bearer(header: string | undefined) {
  return header?.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : null
}

function callbackRefusal(header: string | undefined): { error: "not_found"; status: 404 } | { error: "unauthorized"; status: 401 } | null {
  const callbackToken = env.headlessRunnerCallbackToken
  if (!callbackToken) return { error: "not_found", status: 404 }
  const presented = bearer(header)
  if (presented === null || !sameSecret(presented, callbackToken)) return { error: "unauthorized", status: 401 }
  return null
}

export function registerHeadlessRunnerRoutes<T extends Env>(app: Hono<T>) {
  app.post("/v1/headless/drive/:id", describeHeadlessRoute({
    tags: ["Internal"], "x-mcp": false, operationId: "transferHeadlessDriveFile",
    security: [{ headlessRunnerCallbackToken: [] }],
    summary: "Transfer a saved file in a runner's managed folder",
    description: "Trusted runner only. Reads, saves or removes a session file under the assigned Workbot or agent package. Credentials never leave Den.",
    parameters: [
      { in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } },
      { in: "query", name: "operation", required: true, schema: { type: "string", enum: ["read", "write", "delete"] } },
      { in: "query", name: "key", required: true, schema: { type: "string" } },
    ],
    requestBody: { content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } },
    responses: {
      200: { description: "File contents.", content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } },
      204: { description: "Saved, removed or absent." },
      401: jsonResponse("Missing or wrong callback token.", indexErrorSchema),
      404: jsonResponse("Drive unavailable.", indexErrorSchema),
    },
  }), tokenRoute, async c => {
    const refused = callbackRefusal(c.req.header("authorization"))
    if (refused) return c.json({ error: refused.error }, refused.status)
    const id = z.uuid().safeParse(c.req.param("id"))
    const folder = id.success && await runnerFolder(id.data)
    if (!folder) return c.json({ error: "not_found" }, 404)
    const audited = await attributeAuditRequest(c, {
      organizationId: folder.organizationId,
      ...auditServiceAttribution("headless-runner", null, { memberId: folder.memberId }),
    })
    if (!audited.ok) return audited.response
    return serveDrive(c, () => runnerFile(folder, c.req.query("key") ?? "", c.req.query("operation") ?? "", c.req.raw.body, c.req.header("x-drive-name")))
  })

  app.get(
    "/v1/headless/workbot-differently/:organizationId",
    describeHeadlessRoute({
      tags: ["Internal"],
      "x-mcp": false,
      operationId: "getHeadlessWorkbotDifferentlyPolicy",
      security: [{ headlessRunnerCallbackToken: [] }],
      summary: "Check whether a pilot organization can create Workbot computers in Differently",
      responses: {
        200: jsonResponse("Current rollout policy.", z.object({ enabled: z.boolean(), portable: z.boolean() })),
        400: jsonResponse("Invalid organization.", indexErrorSchema),
        401: jsonResponse("Missing or wrong callback token.", indexErrorSchema),
        404: jsonResponse("Runner callbacks are not configured.", indexErrorSchema),
      },
    }),
    tokenRoute,
    async (c) => {
      const refused = callbackRefusal(c.req.header("authorization"))
      if (refused) return c.json({ error: refused.error }, refused.status)
      const organization = z.string().regex(/^org_[a-z0-9]+$/).max(64).safeParse(c.req.param("organizationId"))
      if (!organization.success) return c.json({ error: "invalid_request" as const }, 400)
      const audited = await attributeAuditRequest(c, {
        organizationId: organization.data,
        ...auditServiceAttribution("headless-runner", null),
      })
      if (!audited.ok) return audited.response
      c.header("Cache-Control", "no-store")
      const features = await getOrganizationFeatures(organization.data, { database: db.$primary })
      return c.json({ enabled: features.workbotDifferently, portable: features.workbotDifferently })
    },
  )
  app.get(
    "/v1/headless/sandbox-link/:organizationId",
    describeHeadlessRoute({
      tags: ["Internal"],
      "x-mcp": false,
      operationId: "getHeadlessSandboxLink",
      security: [{ headlessRunnerCallbackToken: [] }],
      summary: "Get the sandbox backend for an organization and runner use",
      responses: {
        200: jsonResponse("The backend decision and its link, when configured.", sandboxRunnerDecisionSchema),
        400: jsonResponse("Invalid organization or runner use.", indexErrorSchema),
        401: jsonResponse("Missing or wrong callback token.", indexErrorSchema),
        404: jsonResponse("Runner callbacks are not configured.", indexErrorSchema),
      },
    }),
    tokenRoute,
    async (c) => {
      c.header("Cache-Control", "no-store")
      const refused = callbackRefusal(c.req.header("authorization"))
      if (refused) return c.json({ error: refused.error }, refused.status)
      const organizationId = c.req.param("organizationId")
      const use = sandboxRunnerUseSchema.safeParse(c.req.query("use"))
      if (!isDenTypeId("organization", organizationId) || !use.success) return c.json({ error: "invalid_request" as const }, 400)
      const audited = await attributeAuditRequest(c, {
        organizationId,
        ...auditServiceAttribution("headless-runner", null),
      })
      if (!audited.ok) return audited.response
      const features = await getOrganizationFeatures(organizationId, { database: db.$primary })
      const { backend, source, reason, link } = await resolveSandboxLink(organizationId, use.data, { includeSecret: true, features })
      const workbot = use.data === "workbot_computer"
      const enabled = workbot ? features.workbotDifferently : features.sandboxLink
      const portable = workbot && features.workbotDifferently
      const decision: SandboxRunnerDecision = {
        use: use.data, backend, enabled, portable, source, reason, ...(link ? { link } : {}),
      }
      return c.json(decision)
    },
  )
  app.post(
    HEADLESS_INDEX_ROUTE,
    describeHeadlessRoute({
      tags: ["Internal"],
      "x-mcp": false,
      operationId: "reportHeadlessSessionIndex",
      security: [{ headlessRunnerCallbackToken: [] }],
      summary: "Report headless sessions' content-free totals and state to Den's session index",
      description: `For the headless runner only, with \`Authorization: Bearer $DEN_HEADLESS_RUNNER_CALLBACK_TOKEN\`. Body \`{ updates: [{ capability, sessionId, version, fields }] }\`, at most ${HEADLESS_INDEX_MAX_UPDATES}. Each update carries the index capability Den minted with the session's turn; the organization, member and kind come from it alone and \`sessionId\` must be its session. Idempotent on (sessionId, version): a version at or below the stored one is \`stale\` and changes nothing. One result per update, in order: \`ok\`, \`stale\`, or \`rejected\` with a code (\`rate_limited\` per session and organization: keep and retry it; \`index_disabled\` is no longer sent but older runners keep and retry it too). Rejections are audited. Answers 404 when DEN_HEADLESS_RUNNER_CALLBACK_TOKEN is not configured.`,
      responses: {
        200: jsonResponse("One result per update.", indexResponseSchema),
        400: jsonResponse("The body is not `{ updates: [...] }` with 1 to 50 updates.", indexErrorSchema),
        401: jsonResponse("Missing or wrong callback token.", indexErrorSchema),
        404: jsonResponse("Runner callbacks are not configured on this deployment.", indexErrorSchema),
        500: jsonResponse("The index could not be written; retry with backoff.", indexErrorSchema),
      },
    }),
    tokenRoute,
    async (c) => {
      const refused = callbackRefusal(c.req.header("authorization"))
      if (refused) return c.json({ error: refused.error }, refused.status)
      const body = headlessIndexRequestSchema.safeParse(await c.req.json().catch(() => null))
      if (!body.success) return c.json({ error: "invalid_request" as const }, 400)
      try {
        const requestId: unknown = c.get("requestId")
        const results = await ingestHeadlessIndexUpdates(body.data.updates, { requestId: typeof requestId === "string" ? requestId : null })
        return c.json({ results }, 200)
      } catch (error) {
        logger.error("headless session index ingest failed", { error_name: error instanceof Error ? error.name : typeof error })
        return c.json({ error: "index_failed" as const }, 500)
      }
    },
  )


  app.post(
    "/v1/headless/site-logins/list",
    describeHeadlessRoute({
      tags: ["Internal"],
      "x-mcp": false,
      operationId: "listHeadlessSiteLogins",
      security: [{ headlessRunnerCallbackToken: [] }],
      summary: "List the website logins available to a headless turn",
      description: "For the headless runner only. Body `{ mcpToken }`. Returns metadata and indicates which logins can be used without approval.",
      responses: { 200: jsonResponse("Available website login metadata.", siteLoginListResponseSchema), ...siteLoginErrors },
    }),
    tokenRoute,
    async (c) => {
      const refused = callbackRefusal(c.req.header("authorization"))
      if (refused) return c.json({ error: refused.error }, refused.status)
      const body = siteLoginListBodySchema.safeParse(await c.req.json().catch(() => null))
      if (!body.success) return c.json({ error: "invalid_request" }, 400)
      const caller = await siteLoginRequest(c, body.data.mcpToken)
      if (caller instanceof Response) return caller
      return c.json({ logins: await listSiteLogins(caller) })
    },
  )

  app.post(
    "/v1/headless/site-logins/release",
    describeHeadlessRoute({
      tags: ["Internal"],
      "x-mcp": false,
      operationId: "releaseHeadlessSiteLogins",
      security: [{ headlessRunnerCallbackToken: [] }],
      summary: "Seal a headless turn's allowed website logins to a browser guest",
      description: "For the headless runner only. Body `{ mcpToken, sessionId, origin, publicKey }`. The origin must be HTTPS without a port or path. The public key is 32 raw X25519 bytes encoded as unpadded base64url.",
      responses: { 200: jsonResponse("Sealed logins and names of logins waiting for approval.", siteLoginReleaseResponseSchema), ...siteLoginErrors },
    }),
    tokenRoute,
    async (c) => {
      const refused = callbackRefusal(c.req.header("authorization"))
      if (refused) return c.json({ error: refused.error }, refused.status)
      const body = siteLoginReleaseBodySchema.safeParse(await c.req.json().catch(() => null))
      if (!body.success) return c.json({ error: "invalid_request" }, 400)
      const seal = prepareSiteLoginSeal(body.data.publicKey)
      const target = parseSiteLoginOrigin(body.data.origin)
      if (!seal || !target) return c.json({ error: "invalid_request" }, 400)
      const caller = await siteLoginRequest(c, body.data.mcpToken)
      if (caller instanceof Response) return caller
      return c.json(await releaseSiteLogins(caller, { ...target, sessionId: body.data.sessionId, seal }))
    },
  )

  app.post(
    "/v1/headless/resume-token",
    describeHeadlessRoute({
      tags: ["Internal"],
      "x-mcp": false,
      operationId: "exchangeHeadlessResumeGrant",
      security: [{ headlessRunnerCallbackToken: [] }],
      summary: "Exchange a headless turn's resume grant for a fresh MCP token",
      description:
        "For the headless runner only, with `Authorization: Bearer $DEN_HEADLESS_RUNNER_CALLBACK_TOKEN`. Body `{ grant, sessionId, messageId }`. Exchanges the resume grant Den minted with a turn for a fresh member-scoped MCP token (at most an hour, same read-only setting) for that turn, its background tasks and their reports, while the member is still active. 403 answers are permanent for the grant. Answers 404 when DEN_HEADLESS_RUNNER_CALLBACK_TOKEN is not configured.",
      responses: {
        200: jsonResponse("A fresh MCP token for the turn.", exchangeResponseSchema),
        400: jsonResponse("The body is not `{ grant, sessionId, messageId }`.", exchangeErrorSchema),
        401: jsonResponse("Missing or wrong callback token.", exchangeErrorSchema),
        403: jsonResponse("The grant is unknown, expired, revoked, for another turn, its member left, or the feature is off.", exchangeErrorSchema),
        404: jsonResponse("Resume grants are not configured on this deployment.", exchangeErrorSchema),
        429: jsonResponse("Too many exchanges for this grant; retry after `retryAfterMs`.", rateLimitedSchema),
        500: jsonResponse("The exchange failed; retry with backoff.", exchangeErrorSchema),
      },
    }),
    tokenRoute,
    async (c) => {
      const callbackToken = env.headlessRunnerCallbackToken
      if (!callbackToken) return c.json({ error: "not_found" as const }, 404)
      const presented = bearer(c.req.header("authorization"))
      if (presented === null || !sameSecret(presented, callbackToken)) return c.json({ error: "unauthorized" as const }, 401)

      const body = exchangeBodySchema.safeParse(await c.req.json().catch(() => null))
      if (!body.success) return c.json({ error: "invalid_request" as const }, 400)
      const { grant, sessionId, messageId, model, modelAccessRequired } = body.data

      try {
        const row = await findHeadlessResumeGrant(grant)
        if (!row) return c.json({ error: "grant_invalid" as const }, 403)
        const memberId = await activeHeadlessResumeGrantMember(row)
        const audited = await attributeAuditRequest(c, {
          organizationId: row.organizationId,
          ...auditServiceAttribution("headless-runner", row.id, { memberId }),
        })
        if (!audited.ok) return audited.response

        const result = await exchangeHeadlessResumeGrant(row, { sessionId, messageId, memberId, model, modelAccessRequired })
        if (result.ok) {
          return c.json({ mcpToken: result.mcpToken, expiresAt: result.expiresAt.toISOString(), readOnly: result.readOnly, ...(result.modelAccess ? { modelAccess: result.modelAccess } : {}) }, 200)
        }
        if (result.status === 429) {
          c.header("retry-after", String(Math.ceil(result.retryAfterMs / 1000)))
          return c.json({ error: result.error, retryAfterMs: result.retryAfterMs }, 429)
        }
        return c.json({ error: result.error }, 403)
      } catch (error) {
        logger.error("headless resume grant exchange failed", { error_name: error instanceof Error ? error.name : typeof error })
        return c.json({ error: "exchange_failed" as const }, 500)
      }
    },
  )
}
