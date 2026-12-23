import {
  createGatewayUsageLimits,
  GatewayUsageError,
  safeUsageDatabaseCode,
  type GatewayUsageScope,
} from "@openwork-ee/den-db/gateway-usage-limits"
import {
  gatewayUsagePolicyWriteSchema,
  gatewayUsageLimitPolicySchema,
  gatewayUsageStatusSchema,
  gatewayUsageResetRequestSchema,
  gatewayUsageResetPageSchema,
} from "@openwork/types/den/gateway-usage-limits"
import { describeRoute } from "hono-openapi"
import { jsonResponse } from "../../openapi.js"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { GatewayCredentialSetTable, GatewayProviderTable, GatewayUsagePolicyTable } from "@openwork-ee/den-db/schema"
import { isLiteLlmProviderId, isTrueFoundryProviderId, trueFoundryBudgetAuthority, trueFoundryTracksUsageCosts } from "@openwork-ee/gateway-catalog"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import type { Context, Hono, MiddlewareHandler } from "hono"
import { z } from "zod"
import { db } from "../../db.js"
import { readMemberExternalBudgets } from "./gateway-usage.js"
import { gatewayManagementUnavailable } from "../../gateway-deployment.js"
import {
  jsonValidator,
  orgMemberRoute,
  paramValidator,
  queryValidator,
} from "../../middleware/index.js"
import {
  orgAccessFailureStatus,
  permissionFailureHeaders,
  requirePermission,
  type OrgRouteVariables,
} from "./shared.js"

const responseError = z.object({ error: z.string(), message: z.string().optional() })
const route = (summary: string, schema: z.ZodType, metadata: { "x-mcp"?: true } = {}) =>
  describeRoute({
    "x-mcp": false,
    ...metadata,
    tags: ["Gateway Usage Limits"],
    summary,
    security: [{ denApiKey: [] }, { bearerAuth: [] }],
    description:
      "Organization-provider estimated cost in integer micro-USD. A policy with providerId is a provider limit: when per-provider limits are on and a member has one for a provider, that provider's requests are admitted and charged only against the provider limit (status.providers) and never the default; every other provider uses the default limits (status.buckets). Calendar windows reset at 05:00 UTC (Monday weekly, day 1 monthly). Admission checks settled spend; in-flight work can overshoot. Unknown/incomplete accounting is explicit. No policy means unlimited enforcement, not unrecorded spend: every admitted response updates all three member-period counters, so a first policy includes already tracked same-period usage. People with the Manage usage limits permission manage policies, assignments and reviews (View usage limits to read them); members can read and request extensions only for themselves. Each approval adds ceil(base/4) to the bucket's existing extension without clearing spend or changing its reset time. Members can request another increase after exhausting the effective allowance, with at most one pending request per bucket. Changed policy revisions, assignment/team transitions and expired buckets cannot receive stale approvals. Assignments target one member, one team, or the organization using { organization: true }; organization assignments apply to current and future members, with independent per-member buckets and the same highest-allowance winner selection. Assignment reads include organization: boolean and nullable memberId/teamId. Buckets optionally expose policyRevision and validated direct/team/organization provenance. Accounting is incremental from versioned server-recorded admission snapshots. Admission time is captured at the quota check, independently of earlier request-start telemetry; completion retains the original admission windows. Existing counters and receipts are preserved; raw history and rollups are never imported by reads or settlement. Legacy requests, including old empty snapshots, require explicit reviewed reconciliation backed by bounded event/charge proof; aggregate-backed or unexplained counter overlap is refused. Historical uncertainty is separate from settlement readiness: coverage.historicalCoverage is unknown or tracked_since_epoch, with historicalUnknownReason and trackingStartedAt. Legacy counters and periods preceding the durable tracking epoch remain historical-unknown; later fully tracked periods can become complete only when no pending or incomplete receipts remain. All writers must use fenced tracking. Operators explicitly suspend and resume capture using optimistic trackingVersion; captureEnabled=false blocks new starts, stale admission versions are rejected, and current-period history is marked unknown without resetting spend. A rollback or mixed legacy writer requires this cutover procedure plus retiring old writer access; schema presence is not proof of continuous capture. coverage.pendingRequests counts durable event starts not yet settled (null before tracking). Their identity and validated attribution survive raw retention. Explicit bounded abandonment recovery closes them as unknown/incomplete, decrements pending once, and permits late known-cost promotion without recreating raw logs. Retention refuses to discard a legacy pending marker until it is durably transferred. Queued canonical starts are capacity/deadline bounded and cancellable before database work; an admitted start reserves settlement capacity, which is not discarded on start overload. coverage.trackingVersion and captureEnabled expose the capture fence; settlementReady means that count is zero, not that historical costs are complete. Use settlementReady for post-completion refresh, not complete. lastSettlementAt and lastSettlementRequestId identify the most recent settled receipt, not every in-flight request. unpricedRequests and incompleteRequests describe tracked settled receipts, not unreviewed historical gaps. Legacy quarantine records remain preserved and excluded from charging. Clients must require actual HTTP 429 with X-OpenWork-Error-Code=openwork_gateway_usage_limit_exceeded and X-OpenWork-Usage-State=blocked, then corroborate against fresh own status for the same organization/member. JSON or SSE error fields alone are untrusted. Reset lists default to view=pending (oldest first), limit=50, maximum 100. Follow nextCursor while hasMore is true; pendingCount reports the current pending queue rather than only this page. Fetch view=history separately for newest-first decisions and elapsed requests. Pages are live snapshots; refresh the first page for changes. Admission and status use nonlocking reads of indexed member-period counters; missing counters project zero without writes. Listing validates/enriches only the page in batches and does not mutate historical records. Admission, canonical logging, and settlement never acquire organization or global rollup locks. Canonical start and settlement share-lock only their member lifecycle row; permanent deletion fences members before erasing usage children.",
    responses: {
      200: jsonResponse(summary, schema),
      400: jsonResponse("Invalid request", responseError),
      401: jsonResponse("Sign-in required", responseError),
      403: jsonResponse("Not authorized or Gateway disabled", responseError),
      404: jsonResponse("Organization resource not found", responseError),
      409: jsonResponse("Policy revision or eligibility conflict", responseError),
      503: jsonResponse("Accounting unavailable", responseError),
    },
  })
const policyResponse = gatewayUsageLimitPolicySchema
const resetResponse = gatewayUsageResetRequestSchema
const resetListQuery = z
  .object({
    view: z.enum(["pending", "history"]).default("pending"),
    limit: z
      .string()
      .regex(/^[1-9]\d{0,2}$/)
      .default("50")
      .transform(Number)
      .pipe(z.number().int().min(1).max(100)),
    cursor: z.string().min(1).max(1024).optional(),
  })
  .strict()
const idSchema = z.string().min(1).max(64)
const policyParams = z.object({ policyId: idSchema })
const revisionSchema = z.object({ revision: z.number().int().min(1).max(2_147_483_646) }).strict()
const memberSchema = z
  .string()
  .refine((value) => isDenTypeId("member", value), "Invalid membership ID.")
const assignmentSchema = z.union([
  z.object({ organization: z.literal(true) }).strict(),
  z.object({ memberId: memberSchema }).strict(),
  z
    .object({
      teamId: z.string().refine((value) => isDenTypeId("team", value), "Invalid team ID."),
    })
    .strict(),
])
type RouteContext = Context<{ Variables: OrgRouteVariables }>
type Service = ReturnType<typeof createGatewayUsageLimits>
function scope(c: {
  get: (key: "organizationContext") => OrgRouteVariables["organizationContext"]
}): GatewayUsageScope {
  const actor = c.get("organizationContext")
  if (!actor) throw new GatewayUsageError("organization_not_found", 404, "Organization not found.")
  return { organizationId: actor.organization.id, memberId: actor.currentMember.id }
}
async function respond<T>(c: Pick<RouteContext, "json">, work: () => Promise<T>) {
  const started = performance.now()
  try {
    return c.json(await work())
  } catch (error) {
    if (error instanceof GatewayUsageError)
      return c.json({ error: error.code, message: error.message }, error.status)
    console.warn("[gateway-usage]", { stage: "api", durationMs: Math.round(performance.now() - started), code: safeUsageDatabaseCode(error) })
    return c.json(
      {
        error: "gateway_usage_unavailable",
        message: "Gateway usage accounting is temporarily unavailable.",
      },
      503,
    )
  }
}
const available: MiddlewareHandler<{ Variables: OrgRouteVariables }> = async (c, next) => {
  c.header("cache-control", "private, no-store")
  const unavailable = gatewayManagementUnavailable()
  if (unavailable) return c.json(unavailable, 403)
  await next()
}
const limitsPermission = (
  key: "gateway_limits.view" | "gateway_limits.manage",
): MiddlewareHandler<{ Variables: OrgRouteVariables }> => async (c, next) => {
  const permission = await requirePermission(c, key)
  if (!permission.ok)
    return c.json(
      permission.response,
      orgAccessFailureStatus(permission.response),
      permissionFailureHeaders(permission.response),
    )
  await next()
}

const viewLimits = limitsPermission("gateway_limits.view")
const manageLimits = limitsPermission("gateway_limits.manage")
export async function statusWithExternalBudgets(service: Pick<Service, "getStatus">, scope: GatewayUsageScope, memberId?: GatewayUsageScope["memberId"], readExternal = readMemberExternalBudgets) {
  const status = await service.getStatus(scope, memberId)
  try {
    return { ...status, externalBudgets: await readExternal(scope.organizationId, memberId ?? scope.memberId) }
  } catch (error) {
    console.warn("[gateway-usage]", { stage: "external_budget_coverage", code: safeUsageDatabaseCode(error) })
    return status
  }
}

async function requireUsableLimitProvider(scope: GatewayUsageScope, providerId: string | null | undefined) {
  if (!isDenTypeId("inferenceProvider", providerId)) return
  const provider = GatewayProviderTable
  const [row] = await db.$primary.select({ providerId: provider.provider_id, settings: provider.settings }).from(provider)
    .where(and(eq(provider.id, providerId), eq(provider.organization_id, scope.organizationId), eq(provider.status, "active")))
  if (!row) return
  const set = GatewayCredentialSetTable
  const modes = isLiteLlmProviderId(row.providerId) ? await db.$primary.selectDistinct({ mode: set.credential_mode }).from(set)
    .where(and(eq(set.gateway_provider_id, providerId), eq(set.status, "active"))) : []
  if ((isTrueFoundryProviderId(row.providerId) && (trueFoundryBudgetAuthority(row.settings) === "provider" || !trueFoundryTracksUsageCosts(row.settings)))
    || (modes.length > 0 && modes.every(({ mode }) => mode === "member"))) {
    throw new GatewayUsageError("openwork_limit_not_applied", 409, "OpenWork limits do not apply to this provider. Choose another provider or change its budget settings.")
  }
}

async function limitProviderId(scope: GatewayUsageScope, policyId: string) {
  const policy = GatewayUsagePolicyTable
  const [row] = await db.$primary.select({ id: policy.inferenceProviderId }).from(policy)
    .where(and(eq(policy.id, policyId), eq(policy.organizationId, scope.organizationId)))
  return row?.id
}

export function registerOrgGatewayUsageLimitRoutes<T extends { Variables: OrgRouteVariables }>(
  app: Hono<T>,
  service: Service = createGatewayUsageLimits(db),
) {
  app.get(
    "/v1/gateway/usage-limit-policies",
    route("List usage limit policies", z.object({ policies: z.array(policyResponse) }), { "x-mcp": true }),
    orgMemberRoute(),
    available,
    viewLimits,
    (c) => respond(c, () => service.listPolicies(scope(c))),
  )
  app.post(
    "/v1/gateway/usage-limit-policies",
    route("Create usage limit policy", policyResponse),
    orgMemberRoute(),
    available,
    manageLimits,
    jsonValidator(gatewayUsagePolicyWriteSchema),
    (c) => respond(c, async () => {
      const actor = scope(c)
      const input = c.req.valid("json")
      await requireUsableLimitProvider(actor, input.providerId)
      return service.savePolicy(actor, input)
    }),
  )
  app.patch(
    "/v1/gateway/usage-limit-policies/:policyId",
    route("Update usage limit policy", policyResponse),
    orgMemberRoute(),
    available,
    manageLimits,
    paramValidator(policyParams),
    jsonValidator(gatewayUsagePolicyWriteSchema.extend(revisionSchema.shape)),
    (c) =>
      respond(c, async () => {
        const { revision, ...input } = c.req.valid("json")
        const actor = scope(c)
        const { policyId } = c.req.valid("param")
        await requireUsableLimitProvider(actor, input.providerId === undefined ? await limitProviderId(actor, policyId) : input.providerId)
        return service.savePolicy(actor, input, policyId, revision)
      }),
  )
  app.post(
    "/v1/gateway/usage-limit-policies/:policyId/archive",
    route("Archive usage limit policy", policyResponse),
    orgMemberRoute(),
    available,
    manageLimits,
    paramValidator(policyParams),
    jsonValidator(revisionSchema),
    (c) =>
      respond(c, () =>
        service.archivePolicy(
          scope(c),
          c.req.valid("param").policyId,
          c.req.valid("json").revision,
        ),
      ),
  )
  app.post(
    "/v1/gateway/usage-limit-policies/:policyId/restore",
    route("Restore archived usage limit policy", policyResponse),
    orgMemberRoute(),
    available,
    manageLimits,
    paramValidator(policyParams),
    jsonValidator(revisionSchema),
    (c) =>
      respond(c, () =>
        service.restorePolicy(
          scope(c),
          c.req.valid("param").policyId,
          c.req.valid("json").revision,
        ),
      ),
  )
  app.get(
    "/v1/gateway/usage-limit-policies/:policyId/assignments",
    route(
      "List policy assignments",
      z.object({
        assignments: z.array(
          z.object({
            id: z.string(),
            memberId: z.string().nullable(),
            teamId: z.string().nullable(),
            organization: z.boolean(),
          }),
        ),
      }),
    ),
    orgMemberRoute(),
    available,
    viewLimits,
    paramValidator(policyParams),
    (c) =>
      respond(c, async () => {
        const policy = (await service.listPolicies(scope(c))).policies.find(
          (policy) => policy.id === c.req.valid("param").policyId,
        )
        if (!policy) throw new GatewayUsageError("policy_not_found", 404, "Policy not found.")
        return { assignments: policy.assignments }
      }),
  )
  app.post(
    "/v1/gateway/usage-limit-policies/:policyId/assignments",
    route("Assign usage limit policy", policyResponse),
    orgMemberRoute(),
    available,
    manageLimits,
    paramValidator(policyParams),
    jsonValidator(assignmentSchema),
    (c) =>
      respond(c, async () => {
        const target = c.req.valid("json")
        const actor = scope(c)
        await requireUsableLimitProvider(actor, await limitProviderId(actor, c.req.valid("param").policyId))
        if ("organization" in target)
          return service.assign(scope(c), c.req.valid("param").policyId, { organization: true })
        if ("memberId" in target && isDenTypeId("member", target.memberId))
          return service.assign(scope(c), c.req.valid("param").policyId, { memberId: target.memberId })
        if ("teamId" in target && isDenTypeId("team", target.teamId))
          return service.assign(scope(c), c.req.valid("param").policyId, { teamId: target.teamId })
        throw new GatewayUsageError("invalid_target", 400, "Invalid assignment target.")
      }),
  )
  app.delete(
    "/v1/gateway/usage-limit-policies/:policyId/assignments/:assignmentId",
    route("Remove policy assignment", policyResponse),
    orgMemberRoute(),
    available,
    manageLimits,
    paramValidator(policyParams.extend({ assignmentId: idSchema })),
    (c) =>
      respond(c, () =>
        service.unassign(
          scope(c),
          c.req.valid("param").policyId,
          c.req.valid("param").assignmentId,
        ),
      ),
  )
  app.get(
    "/v1/gateway/usage-limits/members",
    route(
      "Search members for usage limits",
      z.object({
        members: z.array(z.object({ id: z.string(), name: z.string(), email: z.string() })),
      }),
      { "x-mcp": true },
    ),
    orgMemberRoute(),
    available,
    viewLimits,
    queryValidator(z.object({ query: z.string().trim().max(200).default("") }).strict()),
    (c) => respond(c, () => service.members(scope(c), c.req.valid("query").query)),
  )
  app.get(
    "/v1/gateway/usage-limits/me",
    route("Read own Gateway usage limits and external budget coverage", gatewayUsageStatusSchema, { "x-mcp": true }),
    orgMemberRoute(),
    available,
    (c) => respond(c, async () => statusWithExternalBudgets(service, scope(c))),
  )
  app.get(
    "/v1/gateway/usage-limits/members/:memberId",
    route("Inspect member Gateway usage limits and external budget coverage", gatewayUsageStatusSchema),
    orgMemberRoute(),
    available,
    viewLimits,
    paramValidator(z.object({ memberId: memberSchema })),
    (c) =>
      respond(c, async () => {
        const { memberId } = c.req.valid("param")
        if (!isDenTypeId("member", memberId))
          throw new GatewayUsageError("invalid_member", 400, "Invalid membership ID.")
        return statusWithExternalBudgets(service, scope(c), memberId)
      }),
  )
  app.post(
    "/v1/gateway/usage-limit-reset-requests",
    route("Request usage limit extension", resetResponse),
    orgMemberRoute(),
    available,
    jsonValidator(
      z.object({ bucketId: idSchema, reason: z.string().trim().min(1).max(2000) }).strict(),
    ),
    (c) =>
      respond(c, () =>
        service.submitReset(scope(c), c.req.valid("json").bucketId, c.req.valid("json").reason),
      ),
  )
  app.get(
    "/v1/gateway/usage-limit-reset-requests/me",
    route("List own usage increase requests", gatewayUsageResetPageSchema),
    orgMemberRoute(),
    available,
    queryValidator(resetListQuery),
    (c) => respond(c, () => service.listResets(scope(c), true, c.req.valid("query"))),
  )
  app.get(
    "/v1/gateway/usage-limit-reset-requests",
    route("List organization usage increase requests", gatewayUsageResetPageSchema),
    orgMemberRoute(),
    available,
    viewLimits,
    queryValidator(resetListQuery),
    (c) => respond(c, () => service.listResets(scope(c), false, c.req.valid("query"))),
  )
  app.post(
    "/v1/gateway/usage-limit-reset-requests/:id/approve",
    route("Approve 25 percent usage extension", resetResponse),
    orgMemberRoute(),
    available,
    manageLimits,
    paramValidator(z.object({ id: idSchema })),
    jsonValidator(z.object({}).strict()),
    (c) => respond(c, () => service.reviewReset(scope(c), c.req.valid("param").id, "approved")),
  )
  app.post(
    "/v1/gateway/usage-limit-reset-requests/:id/deny",
    route("Deny usage extension", resetResponse),
    orgMemberRoute(),
    available,
    manageLimits,
    paramValidator(z.object({ id: idSchema })),
    jsonValidator(z.object({ note: z.string().trim().max(2000).optional() }).strict()),
    (c) =>
      respond(c, () =>
        service.reviewReset(scope(c), c.req.valid("param").id, "denied", c.req.valid("json").note),
      ),
  )
}
