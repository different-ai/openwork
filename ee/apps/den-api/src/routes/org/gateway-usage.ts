import { isTrueFoundryProviderId, trueFoundryBudgetAuthority, trueFoundryTracksUsageCosts, isLiteLlmProviderId, liteLlmSpendTrackingEnabled } from "@openwork-ee/gateway-catalog"
import { gatewayExternalBudgetSchema, type GatewayExternalBudget } from "@openwork/types/den/gateway-usage-limits"
import { readTrueFoundrySettings } from "../../llm/truefoundry-settings.js"
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, GatewayCredentialSetTable, GatewayModelGroupTable, GatewayProviderAccessTable, GatewayProviderModelTable, GatewayProviderTable, GatewayRequestLogTable, GatewayUsageRollupTable, MemberTable, OrganizationTable, PersonalAgentTable, TeamMemberTable, TeamTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { GATEWAY_MEMBER_USAGE_DAYS, gatewayMemberUsageResponseSchema, readGatewayListedPrice, type GatewayMemberModel, type GatewayMemberTokenMix, type GatewayMemberUsageResponse } from "@openwork/types/den/gateway-member-usage"
import type { GatewayUsageDay, GatewayUsageOption, GatewayUsageResponse } from "@openwork/types/den/gateway-usage"
import { INFERENCE_MODEL_ALIASES } from "@openwork/types/den/inference"
import type { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { resolvePublicApiBaseUrl } from "../../capability-sources/generic-oauth.js"
import { db } from "../../db.js"
import { env } from "../../env.js"
import { gatewayManagementUnavailable, gatewayManagementUnavailableSchema } from "../../gateway-deployment.js"
import { effectiveGatewaySummaryGrants, gatewaySummary, readGatewaySummaries, type GatewayMemberId } from "../../llm/gateway-matrix.js"
import { organizationFeatureEnabled } from "../../features.js"
import { readLiteLlmSettings } from "../../llm/litellm-settings.js"
import { memberGatewayTeams } from "../../llm/inference-provider-lifecycle.js"
import { getModelsDevProviders } from "../../llm/models-dev.js"
import { orgMemberRoute, orgPermissionRoute, queryValidator } from "../../middleware/index.js"
import { forbiddenSchema, invalidRequestSchema, jsonResponse, unauthorizedSchema } from "../../openapi.js"
import type { OrgRouteVariables } from "./shared.js"

const agentSpender = and(eq(PersonalAgentTable.member_id, MemberTable.id), eq(PersonalAgentTable.organization_id, MemberTable.organizationId))
const spenderName = sql<string | null>`coalesce(${AuthUserTable.name}, concat('Agent: ', ${PersonalAgentTable.name}))`
const DAY_MS = 86_400_000
const MAX_SERIES = 10_000
const MAX_OPTIONS = 20_000
const groupBySchema = z.enum(["model", "team", "person"])
const querySchema = z.object({
  groupBy: groupBySchema.default("model"),
  days: z.string().max(3).regex(/^[1-9]\d*$/).default("31").transform(Number).pipe(z.number().int().min(1).max(366)),
  filterIds: z.string().max(6500).default("").transform((value) => value === "" ? [] : value.split(",").map((id) => id.trim()))
    .pipe(z.array(z.string().min(1).max(64)).max(100)),
  memberId: z.string().min(1).max(64).optional(),
}).strict().superRefine((query, ctx) => {
  if (query.memberId !== undefined && !isDenTypeId("member", query.memberId)) {
    ctx.addIssue({ code: "custom", path: ["memberId"], message: "memberId must be an organization member ID." })
  }
  if (query.memberId !== undefined && query.groupBy === "team") {
    ctx.addIssue({ code: "custom", path: ["memberId"], message: "memberId cannot be combined with team grouping." })
  }
  for (const id of query.filterIds) {
    const valid = query.groupBy === "model" ? id === OPENWORK_MODELS_OPTION_ID || isDenTypeId("inferenceProvider", id)
      : query.groupBy === "person" ? isDenTypeId("member", id)
      : isDenTypeId("team", id)
    if (!valid) ctx.addIssue({ code: "custom", path: ["filterIds"], message: "Filter IDs must match the selected grouping." })
  }
})
const countSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const optionSchema = z.object({ id: z.string(), label: z.string() })
const responseSchema: z.ZodType<GatewayUsageResponse> = z.object({
  usage: z.object({
    groupBy: groupBySchema, days: z.number().int().min(1).max(366),
    from: z.iso.date(), to: z.iso.date(), timezone: z.literal("UTC"),
    emptyReason: z.literal("no_teams").optional(),
    requestCount: countSchema, uncountableRequests: z.object({ ok: countSchema.nullable(), upstream_error: countSchema.nullable(), upstream_unreachable: countSchema.nullable(), client_aborted: countSchema.nullable(), rejected: countSchema.nullable() }), totalTokens: countSchema, unreportedRequests: countSchema.nullable(),
    totalCostMicroUsd: countSchema, unpricedRequests: countSchema.nullable(),
    series: z.array(optionSchema),
    daily: z.array(z.object({
      date: z.iso.date(), totalTokens: countSchema, values: z.record(z.string(), countSchema),
      totalCostMicroUsd: countSchema, costValues: z.record(z.string(), countSchema.nullable()),
    })),
    filterOptions: z.array(optionSchema),
  }),
})
const bucketsSchema = z.array(z.object({
  date: z.iso.date(), requestCount: z.string(), successfulUnreportedRequests: z.string().nullable(), upstreamErrorUnreportedRequests: z.string().nullable(), unreachableUnreportedRequests: z.string().nullable(), abortedUnreportedRequests: z.string().nullable(), rejectedUnreportedRequests: z.string().nullable(), totalTokens: z.string(), unreportedRequests: z.string().nullable(),
  totalCostMicroUsd: z.string(), unpricedRequests: z.string().nullable(),
})).max(366)

class UsageReadError extends Error {
  constructor(readonly code: "gateway_usage_too_large" | "gateway_usage_invalid_totals", message: string) { super(message) }
}

function safeCount(value: string | number): number {
  if (typeof value === "string" && !/^\d+$/.test(value)) throw new UsageReadError("gateway_usage_invalid_totals", "Usage contains an invalid count.")
  const count = Number(value)
  if (!Number.isSafeInteger(count) || count < 0) throw new UsageReadError("gateway_usage_invalid_totals", "Usage exceeds the safe integer range.")
  return count
}

function addNullableCount(total: number | null, value: string | null): number | null {
  return total === null || value === null ? null : safeCount(total + safeCount(value))
}

function checkCardinality(size: number, limit: number) {
  if (size > limit) throw new UsageReadError("gateway_usage_too_large", "Usage has too many categories. Narrow the date range or filters; no categories have been truncated or combined.")
}

const OPENWORK_MODELS_OPTION_ID = "openwork"
const OPENWORK_MODELS_LABEL = "OpenWork Models"
const USAGE_ROUTES = ["org_provider", "openwork_openrouter", "openwork_free"] as const

const labelOrder = (left: GatewayUsageOption, right: GatewayUsageOption) => left.label.localeCompare(right.label, "en") || left.id.localeCompare(right.id, "en")

function modelIdentityParts(id: string) {
  const [, familyHex, modelHex] = id.split(":")
  return {
    family: Buffer.from(familyHex, "hex").toString("utf8"),
    model: modelHex === "~" ? null : Buffer.from(modelHex, "hex").toString("utf8"),
  }
}

function modelIdentity(family: string, model: string) {
  return `model:${Buffer.from(family).toString("hex").toUpperCase()}:${Buffer.from(model).toString("hex").toUpperCase()}`
}

function datedModelAlias(model: string) {
  const match = /^(.*)-(\d{4}-\d{2}-\d{2})$/.exec(model)
  if (!match) return null
  const date = Date.parse(`${match[2]}T00:00:00Z`)
  return Number.isFinite(date) && new Date(date).toISOString().slice(0, 10) === match[2] ? match[1] : null
}

function usageModelLabel(id: string, labels: Map<string, string>) {
  const exact = labels.get(id)
  const { family, model } = modelIdentityParts(id)
  if (model === null) return "Unreported model"
  if (exact && exact !== model) return exact
  const alias = datedModelAlias(model)
  return (alias ? labels.get(modelIdentity(family, alias)) : undefined) ?? exact
}

function disambiguateUsageLabels(labels: Map<string, string>, models = false) {
  let detail = models ? 0 : 1
  for (;;) {
    const seen = new Set<string>()
    const duplicates = new Set<string>()
    for (const label of labels.values()) {
      if (seen.has(label)) duplicates.add(label)
      seen.add(label)
    }
    if (!duplicates.size) return
    for (const [id, label] of labels) {
      if (!duplicates.has(label)) continue
      const model = models ? modelIdentityParts(id) : null
      const suffix = detail === 0 && model ? model.family
        : model && detail === 1 ? (/\d{4}-\d{2}-\d{2}$/.exec(model.model ?? "")?.[0] ?? model.model ?? "Unreported model")
        : model ? `${model.family}/${model.model ?? "Unreported model"}`
        : detail === 1 ? id.slice(-8) : id
      labels.set(id, `${label} (${suffix})`)
    }
    detail += 1
  }
}

function gatewayUsageSources(organizationId: typeof GatewayProviderTable.$inferSelect.organization_id | undefined, query: z.infer<typeof querySchema>, fromSeconds: number, endSeconds: number) {
  const raw = GatewayRequestLogTable
  const rollup = GatewayUsageRollupTable
  function dimensions(table: typeof raw | typeof rollup, timestamp: typeof raw.started_at | typeof rollup.bucket_start) {
    const date = sql<string>`date_format(timestampadd(day, floor(unix_timestamp(${timestamp}) / 86400), '1970-01-01'), '%Y-%m-%d')`.as("usage_date")
    const filterId = (organizationId === undefined ? sql<string>`${table.organization_id}` : query.groupBy === "model" ? sql<string | null>`coalesce(${table.gateway_provider_id}, case when ${table.route} in ('openwork_openrouter', 'openwork_free') then ${OPENWORK_MODELS_OPTION_ID} end)`
      : sql<string | null>`${table.org_membership_id}`).as("filter_id")
    const family = sql<string>`case when ${table.route} in ('openwork_openrouter', 'openwork_free') then ${OPENWORK_MODELS_OPTION_ID} else ${table.upstream_provider_id} end`
    const seriesId = (organizationId === undefined ? sql<string>`${table.organization_id}` : query.groupBy === "model"
      ? sql<string>`concat('model:', hex(${family}), ':', coalesce(hex(${table.upstream_model}), '~'))`
      : sql<string>`${table.org_membership_id}`).as("series_id")
    return { date, seriesId, filterId }
  }

  const legacyMissing = (outcomeCount: typeof rollup.ok_count | typeof rollup.aborted_count) => sql<number | null>`case
    when ${outcomeCount} = 0 then 0
    when ${rollup.total_tokens_count} is null then null
    when ${rollup.total_tokens_count} = ${rollup.request_count} then 0
    when ${rollup.total_tokens_count} = 0 then ${outcomeCount}
    when ${outcomeCount} = ${rollup.request_count} then ${rollup.request_count} - ${rollup.total_tokens_count}
    else null end`
  const legacyErrorMissing = sql<number | null>`case when ${rollup.error_count} = 0 or ${rollup.total_tokens_count} = ${rollup.request_count} then 0 else null end`
  const successfulUnreportedRequestsRollup = sql<number | null>`coalesce(${rollup.uncountable_ok_count}, ${legacyMissing(rollup.ok_count)})`
  const upstreamErrorUnreportedRequestsRollup = sql<number | null>`coalesce(${rollup.uncountable_upstream_error_count}, ${legacyErrorMissing})`
  const unreachableUnreportedRequestsRollup = sql<number | null>`coalesce(${rollup.uncountable_upstream_unreachable_count}, ${legacyErrorMissing})`
  const abortedUnreportedRequestsRollup = sql<number | null>`coalesce(${rollup.uncountable_client_aborted_count}, ${legacyMissing(rollup.aborted_count)})`
  const rejectedUnreportedRequestsRollup = sql<number | null>`coalesce(${rollup.uncountable_rejected_count}, ${legacyErrorMissing})`
  const rawDimensions = dimensions(raw, raw.started_at)
  const rollupDimensions = dimensions(rollup, rollup.bucket_start)
  const sources = db.$with("usage_sources").as(db.select({
    ...rawDimensions,
    requestCount: sql<string>`count(*)`.as("request_count"),
    successfulRequests: sql<string>`sum(case when ${raw.outcome} = 'ok' then 1 else 0 end)`.as("successful_requests"),
    successfulUnreportedRequests: sql<string | null>`sum(case when ${raw.outcome} = 'ok' and ${raw.total_tokens} is null then 1 else 0 end)`.as("uncountable_ok"),
    upstreamErrorUnreportedRequests: sql<string | null>`sum(case when ${raw.outcome} = 'upstream_error' and ${raw.total_tokens} is null then 1 else 0 end)`.as("uncountable_upstream_error"),
    unreachableUnreportedRequests: sql<string | null>`sum(case when ${raw.outcome} = 'upstream_unreachable' and ${raw.total_tokens} is null then 1 else 0 end)`.as("uncountable_upstream_unreachable"),
    abortedUnreportedRequests: sql<string | null>`sum(case when ${raw.outcome} = 'client_aborted' and ${raw.total_tokens} is null then 1 else 0 end)`.as("uncountable_client_aborted"),
    rejectedUnreportedRequests: sql<string | null>`sum(case when ${raw.outcome} = 'rejected' and ${raw.total_tokens} is null then 1 else 0 end)`.as("uncountable_rejected"),
    totalTokens: sql<string>`coalesce(sum(${raw.total_tokens}), 0)`.as("total_tokens"),
    unreportedRequests: sql<string | null>`count(*) - count(${raw.total_tokens})`.as("unreported_requests"),
    totalCostMicroUsd: sql<string>`coalesce(sum(${raw.cost_micro_usd}), 0)`.as("total_cost_micro_usd"),
    unpricedRequests: sql<string | null>`count(*) - count(${raw.cost_micro_usd})`.as("unpriced_requests"),
  }).from(raw).where(and(
    organizationId === undefined ? undefined : eq(raw.organization_id, organizationId), sql`${raw.route} in (${sql.join(USAGE_ROUTES.map((route) => sql`${route}`), sql`, `)})`, isNotNull(raw.completed_at),
    sql`${raw.started_at} >= from_unixtime(${fromSeconds}) and ${raw.started_at} < from_unixtime(${endSeconds})`,
    query.memberId === undefined ? undefined : sql`${raw.org_membership_id} = ${query.memberId}`,
  )).groupBy(rawDimensions.date, rawDimensions.seriesId, rawDimensions.filterId).unionAll(db.select({
    ...rollupDimensions,
    requestCount: sql<string>`sum(${rollup.request_count})`.as("request_count"),
    successfulRequests: sql<string>`sum(${rollup.ok_count})`.as("successful_requests"),
    successfulUnreportedRequests: sql<string | null>`case when count(${successfulUnreportedRequestsRollup}) = count(*) then sum(${successfulUnreportedRequestsRollup}) else null end`.as("uncountable_ok"),
    upstreamErrorUnreportedRequests: sql<string | null>`case when count(${upstreamErrorUnreportedRequestsRollup}) = count(*) then sum(${upstreamErrorUnreportedRequestsRollup}) else null end`.as("uncountable_upstream_error"),
    unreachableUnreportedRequests: sql<string | null>`case when count(${unreachableUnreportedRequestsRollup}) = count(*) then sum(${unreachableUnreportedRequestsRollup}) else null end`.as("uncountable_upstream_unreachable"),
    abortedUnreportedRequests: sql<string | null>`case when count(${abortedUnreportedRequestsRollup}) = count(*) then sum(${abortedUnreportedRequestsRollup}) else null end`.as("uncountable_client_aborted"),
    rejectedUnreportedRequests: sql<string | null>`case when count(${rejectedUnreportedRequestsRollup}) = count(*) then sum(${rejectedUnreportedRequestsRollup}) else null end`.as("uncountable_rejected"),
    totalTokens: sql<string>`sum(${rollup.total_tokens})`.as("total_tokens"),
    unreportedRequests: sql<string | null>`case when count(${rollup.total_tokens_count}) = count(*) then sum(${rollup.request_count}) - sum(${rollup.total_tokens_count}) else null end`.as("unreported_requests"),
    totalCostMicroUsd: sql<string>`coalesce(sum(${rollup.cost_micro_usd}), 0)`.as("total_cost_micro_usd"),
    unpricedRequests: sql<string | null>`case when count(${rollup.cost_count}) = count(*) then sum(${rollup.request_count}) - sum(${rollup.cost_count}) else null end`.as("unpriced_requests"),
  }).from(rollup).where(and(
    organizationId === undefined ? undefined : eq(rollup.organization_id, organizationId), sql`${rollup.route} in (${sql.join(USAGE_ROUTES.map((route) => sql`${route}`), sql`, `)})`, inArray(rollup.granularity, ["hour", "day"]),
    sql`${rollup.bucket_start} >= from_unixtime(${fromSeconds}) and ${rollup.bucket_start} < from_unixtime(${endSeconds})`,
    query.memberId === undefined ? undefined : sql`${rollup.org_membership_id} = ${query.memberId}`,
  )).groupBy(rollupDimensions.date, rollupDimensions.seriesId, rollupDimensions.filterId)))

  return sources
}

export async function readAdminGatewayDashboard(now = new Date()) {
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS
  const from = today - 29 * DAY_MS
  const sources = gatewayUsageSources(undefined, { groupBy: "person", days: 30, filterIds: [] }, from / 1000, (today + DAY_MS) / 1000)
  const totals = {
    requests: sql<string>`coalesce(sum(${sources.requestCount}), 0)`.as("requests"),
    tokens: sql<string>`coalesce(sum(${sources.totalTokens}), 0)`.as("tokens"),
    costMicroUsd: sql<string>`coalesce(sum(${sources.totalCostMicroUsd}), 0)`.as("cost_micro_usd"),
    unreportedRequests: sql<string | null>`case when count(${sources.unreportedRequests}) = count(*) then coalesce(sum(${sources.unreportedRequests}), 0) else null end`.as("unreported"),
    unpricedRequests: sql<string | null>`case when count(${sources.unpricedRequests}) = count(*) then coalesce(sum(${sources.unpricedRequests}), 0) else null end`.as("unpriced"),
    activeOrganizations: sql<string>`count(distinct case when ${sources.requestCount} > 0 then ${sources.seriesId} end)`.as("active_organizations"),
  }
  const all = db.select({ kind: sql<string>`'total'`.as("kind"), id: sql<string>`''`.as("id"), ...totals }).from(sources)
  const daily = db.select({ kind: sql<string>`'day'`.as("kind"), id: sql<string>`${sources.date}`.as("id"), ...totals }).from(sources).groupBy(sources.date)
  const leaders = db.select({ kind: sql<string>`'org'`.as("kind"), id: sql<string>`${sources.seriesId}`.as("id"), ...totals }).from(sources)
    .groupBy(sources.seriesId).having(sql`sum(${sources.requestCount}) > 0`).orderBy(desc(sql`sum(${sources.requestCount})`), asc(sources.seriesId)).limit(8).as("leaders")
  const snapshot = all.unionAll(daily).unionAll(db.select().from(leaders)).as("dashboard_usage")
  const rows = await db.with(sources).select().from(snapshot)
  const parse = (row: typeof rows[number]) => ({
    requests: safeCount(row.requests), tokens: safeCount(row.tokens), costMicroUsd: safeCount(row.costMicroUsd),
    unreportedRequests: row.unreportedRequests === null ? null : safeCount(row.unreportedRequests),
    unpricedRequests: row.unpricedRequests === null ? null : safeCount(row.unpricedRequests),
  })
  const total = rows.find((row) => row.kind === "total")
  if (!total) throw new Error("Dashboard usage totals were unavailable.")
  const top = rows.filter((row) => row.kind === "org").sort((a, b) => safeCount(b.requests) - safeCount(a.requests) || a.id.localeCompare(b.id))
  const names = top.length ? await db.select({ id: OrganizationTable.id, name: OrganizationTable.name }).from(OrganizationTable).where(sql`${OrganizationTable.id} in (${sql.join(top.map((row) => sql`${row.id}`), sql`, `)})`) : []
  const dailyRows = new Map(rows.filter((row) => row.kind === "day").map((row) => [row.id, parse(row)]))
  return {
    from: new Date(from).toISOString().slice(0, 10), to: new Date(today).toISOString().slice(0, 10),
    activeOrganizations: safeCount(total.activeOrganizations), totals: parse(total),
    daily: Array.from({ length: 30 }, (_, index) => {
      const date = new Date(from + index * DAY_MS).toISOString().slice(0, 10)
      return { date, ...(dailyRows.get(date) ?? { requests: 0, tokens: 0, costMicroUsd: 0, unreportedRequests: 0, unpricedRequests: 0 }) }
    }),
    organizations: top.map((row) => ({ id: row.id, name: names.find((name) => name.id === row.id)?.name ?? "Deleted organization", ...parse(row) })),
  }
}

export async function readAdminOrganizationInsights(organizationId: typeof GatewayProviderTable.$inferSelect.organization_id, now = new Date()) {
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS
  const from = today - 29 * DAY_MS
  const previousFrom = from - 30 * DAY_MS
  const day = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10)
  const sources = gatewayUsageSources(organizationId, { groupBy: "person", days: 60, filterIds: [] }, previousFrom / 1000, (today + DAY_MS) / 1000)
  const current = sql`${sources.date} >= ${day(from)}`
  const currentMember = sql`${MemberTable.id} is not null and ${MemberTable.userId} is not null and ${MemberTable.removedAt} is null and ${MemberTable.isSetupAgent} = false`
  const scope = and(eq(MemberTable.organizationId, organizationId), sql`${MemberTable.id} = ${sources.seriesId}`)
  const totals = {
    requests: sql<string>`coalesce(sum(${sources.requestCount}), 0)`.as("requests"),
    tokens: sql<string>`coalesce(sum(${sources.totalTokens}), 0)`.as("tokens"),
    costMicroUsd: sql<string>`coalesce(sum(${sources.totalCostMicroUsd}), 0)`.as("cost_micro_usd"),
    unreportedRequests: sql<string | null>`case when count(${sources.unreportedRequests}) = count(*) then coalesce(sum(${sources.unreportedRequests}), 0) else null end`.as("unreported"),
    unpricedRequests: sql<string | null>`case when count(${sources.unpricedRequests}) = count(*) then coalesce(sum(${sources.unpricedRequests}), 0) else null end`.as("unpriced"),
    activeMembers: sql<string>`count(distinct case when ${currentMember} and ${sources.requestCount} > 0 then ${sources.seriesId} end)`.as("active_members"),
    successfulRequests: sql<string>`coalesce(sum(${sources.successfulRequests}), 0)`.as("successful_requests"),
    lastActiveDay: sql<string | null>`max(case when ${sources.requestCount} > 0 then ${sources.date} end)`.as("last_active_day"),
  }
  const period = sql<string>`case when ${current} then 'current' else 'previous' end`
  const periods = db.select({ kind: sql<string>`'period'`.as("kind"), id: period.as("id"), ...totals }).from(sources).leftJoin(MemberTable, scope).groupBy(period)
  const daily = db.select({ kind: sql<string>`'day'`.as("kind"), id: sql<string>`${sources.date}`.as("id"), ...totals }).from(sources).leftJoin(MemberTable, scope).where(current).groupBy(sources.date)
  const people = db.select({ kind: sql<string>`'person'`.as("kind"), id: sql<string>`${sources.seriesId}`.as("id"), ...totals }).from(sources).leftJoin(MemberTable, scope).where(current)
    .groupBy(sources.seriesId).having(sql`sum(${sources.requestCount}) > 0`).orderBy(desc(sql`sum(${sources.requestCount})`), asc(sources.seriesId)).limit(8).as("insight_people")
  const snapshot = periods.unionAll(daily).unionAll(db.select().from(people)).as("insight_snapshot")
  const modelSources = gatewayUsageSources(organizationId, { groupBy: "model", days: 30, filterIds: [] }, from / 1000, (today + DAY_MS) / 1000)
  const modelQuery = db.with(modelSources).select({
    id: modelSources.seriesId,
    requests: sql<string>`sum(${modelSources.requestCount})`, tokens: sql<string>`sum(${modelSources.totalTokens})`, costMicroUsd: sql<string>`sum(${modelSources.totalCostMicroUsd})`,
    unreportedRequests: sql<string | null>`case when count(${modelSources.unreportedRequests}) = count(*) then sum(${modelSources.unreportedRequests}) else null end`,
    unpricedRequests: sql<string | null>`case when count(${modelSources.unpricedRequests}) = count(*) then sum(${modelSources.unpricedRequests}) else null end`,
    successfulRequests: sql<string>`sum(${modelSources.successfulRequests})`, lastActiveDay: sql<string | null>`max(case when ${modelSources.requestCount} > 0 then ${modelSources.date} end)`,
  }).from(modelSources).groupBy(modelSources.seriesId).having(sql`sum(${modelSources.requestCount}) > 0`).orderBy(desc(sql`sum(${modelSources.requestCount})`), asc(modelSources.seriesId)).limit(8)
  const [rows, modelRows] = await Promise.all([db.with(sources).select().from(snapshot), modelQuery])
  const parseUsage = (row: Omit<typeof rows[number], "id" | "kind" | "activeMembers">) => ({
    requests: safeCount(row.requests), tokens: safeCount(row.tokens), costMicroUsd: safeCount(row.costMicroUsd),
    unreportedRequests: row.unreportedRequests === null ? null : safeCount(row.unreportedRequests),
    unpricedRequests: row.unpricedRequests === null ? null : safeCount(row.unpricedRequests),
    successfulRequests: safeCount(row.successfulRequests), lastActiveDay: row.lastActiveDay,
  })
  const parse = (row: Omit<typeof rows[number], "id" | "kind">) => ({ ...parseUsage(row), activeMembers: safeCount(row.activeMembers) })
  const zero = { requests: 0, tokens: 0, costMicroUsd: 0, unreportedRequests: 0, unpricedRequests: 0, activeMembers: 0, successfulRequests: 0, lastActiveDay: null }
  const currentRow = rows.find((row) => row.kind === "period" && row.id === "current")
  const previousRow = rows.find((row) => row.kind === "period" && row.id === "previous")
  const dailyRows = new Map(rows.filter((row) => row.kind === "day").map((row) => [row.id, parse(row)]))
  const top = rows.filter((row) => row.kind === "person").sort((a, b) => safeCount(b.requests) - safeCount(a.requests) || a.id.localeCompare(b.id))
  const members = top.length ? await db.select({ id: MemberTable.id, userId: MemberTable.userId, agentId: PersonalAgentTable.id, name: spenderName, email: AuthUserTable.email, removedAt: MemberTable.removedAt, isSetupAgent: MemberTable.isSetupAgent })
    .from(MemberTable).leftJoin(PersonalAgentTable, agentSpender).leftJoin(AuthUserTable, eq(MemberTable.userId, AuthUserTable.id)).where(and(eq(MemberTable.organizationId, organizationId), sql`${MemberTable.id} in (${sql.join(top.map((row) => sql`${row.id}`), sql`, `)})`)) : []
  return {
    from: day(from), to: day(today), previousFrom: day(previousFrom), previousTo: day(from - DAY_MS),
    current: currentRow ? parse(currentRow) : zero, previous: previousRow ? parse(previousRow) : zero,
    daily: Array.from({ length: 30 }, (_, index) => { const date = day(from + index * DAY_MS); return { date, ...(dailyRows.get(date) ?? zero) } }),
    people: top.map((row) => { const member = members.find((member) => member.id === row.id); return { memberId: row.id, userId: member?.userId ?? null, name: member?.name ?? null, email: member?.email ?? null, currentMember: Boolean(member && (member.userId || member.agentId) && !member.removedAt && !member.isSetupAgent), ...parse(row) } }),
    models: modelRows.map((row) => { const model = modelIdentityParts(row.id); return { id: row.id, name: model.model ?? "Unreported model", provider: model.family === "openwork" ? OPENWORK_MODELS_LABEL : model.family, ...parseUsage(row) } }),
  }
}

export async function readAdminOrganizationUsage(organizationId: typeof GatewayProviderTable.$inferSelect.organization_id, memberIds: string[], now = new Date()) {
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS
  const from = today - 29 * DAY_MS
  const sources = gatewayUsageSources(organizationId, { groupBy: "person", days: 30, filterIds: [] }, from / 1000, (today + DAY_MS) / 1000)
  const totals = {
    requests: sql<string>`coalesce(sum(${sources.requestCount}), 0)`.as("requests"),
    tokens: sql<string>`coalesce(sum(${sources.totalTokens}), 0)`.as("tokens"),
    costMicroUsd: sql<string>`coalesce(sum(${sources.totalCostMicroUsd}), 0)`.as("cost_micro_usd"),
    unreportedRequests: sql<string | null>`case when count(${sources.unreportedRequests}) = count(*) then coalesce(sum(${sources.unreportedRequests}), 0) else null end`.as("unreported"),
    unpricedRequests: sql<string | null>`case when count(${sources.unpricedRequests}) = count(*) then coalesce(sum(${sources.unpricedRequests}), 0) else null end`.as("unpriced"),
  }
  const members = db.select({ memberId: sql<string | null>`${sources.seriesId}`.as("member_id"), ...totals }).from(sources)
    .where(memberIds.length ? inArray(sources.seriesId, memberIds) : sql`false`).groupBy(sources.seriesId)
  const all = db.select({ memberId: sql<string | null>`null`.as("member_id"), ...totals }).from(sources)
  const snapshot = members.unionAll(all).as("admin_usage")
  const rows = await db.with(sources).select().from(snapshot)
  const parse = (row: typeof rows[number]) => ({
    requests: safeCount(row.requests), tokens: safeCount(row.tokens), costMicroUsd: safeCount(row.costMicroUsd),
    unreportedRequests: row.unreportedRequests === null ? null : safeCount(row.unreportedRequests),
    unpricedRequests: row.unpricedRequests === null ? null : safeCount(row.unpricedRequests),
  })
  const organization = rows.find((row) => row.memberId === null)
  if (!organization) throw new Error("Organization usage totals were unavailable.")
  return {
    from: new Date(from).toISOString().slice(0, 10), to: new Date(today).toISOString().slice(0, 10),
    totals: parse(organization), members: rows.flatMap((row) => row.memberId === null ? [] : [{ memberId: row.memberId, ...parse(row) }]),
  }
}

export async function readGatewayUsage(organizationId: typeof GatewayProviderTable.$inferSelect.organization_id, query: z.infer<typeof querySchema>, now = new Date()): Promise<GatewayUsageResponse> {
  const toMs = Math.floor(now.getTime() / DAY_MS) * DAY_MS
  const fromMs = toMs - (query.days - 1) * DAY_MS
  const endSeconds = (toMs + DAY_MS) / 1000
  const fromSeconds = fromMs / 1000
  const teams: GatewayUsageOption[] = []
  if (query.groupBy === "team") {
    teams.push(...await db.select({ id: TeamTable.id, label: TeamTable.name }).from(TeamTable)
      .where(eq(TeamTable.organizationId, organizationId)).limit(MAX_OPTIONS + 1))
    checkCardinality(teams.length, MAX_OPTIONS)
    if (!teams.length) return { usage: {
      groupBy: "team", days: query.days, timezone: "UTC", emptyReason: "no_teams",
      from: new Date(fromMs).toISOString().slice(0, 10), to: new Date(toMs).toISOString().slice(0, 10),
      requestCount: 0, uncountableRequests: { ok: 0, upstream_error: 0, upstream_unreachable: 0, client_aborted: 0, rejected: 0 }, totalTokens: 0, unreportedRequests: 0, totalCostMicroUsd: 0, unpricedRequests: 0, series: [], filterOptions: [],
      daily: Array.from({ length: query.days }, (_, offset) => ({
        date: new Date(fromMs + offset * DAY_MS).toISOString().slice(0, 10), totalTokens: 0, values: {}, totalCostMicroUsd: 0, costValues: {},
      })),
    } }
  }

  const sources = gatewayUsageSources(organizationId, query, fromSeconds, endSeconds)

  const groupedUsage = db.select({
    date: sources.date, seriesId: sources.seriesId,
    requestCount: sql<string>`cast(sum(${sources.requestCount}) as char)`.as("request_count"),
    successfulUnreportedRequests: sql<string | null>`case when count(${sources.successfulUnreportedRequests}) = count(*) then cast(sum(${sources.successfulUnreportedRequests}) as char) else null end`.as("uncountable_ok"),
    upstreamErrorUnreportedRequests: sql<string | null>`case when count(${sources.upstreamErrorUnreportedRequests}) = count(*) then cast(sum(${sources.upstreamErrorUnreportedRequests}) as char) else null end`.as("uncountable_upstream_error"),
    unreachableUnreportedRequests: sql<string | null>`case when count(${sources.unreachableUnreportedRequests}) = count(*) then cast(sum(${sources.unreachableUnreportedRequests}) as char) else null end`.as("uncountable_upstream_unreachable"),
    abortedUnreportedRequests: sql<string | null>`case when count(${sources.abortedUnreportedRequests}) = count(*) then cast(sum(${sources.abortedUnreportedRequests}) as char) else null end`.as("uncountable_client_aborted"),
    rejectedUnreportedRequests: sql<string | null>`case when count(${sources.rejectedUnreportedRequests}) = count(*) then cast(sum(${sources.rejectedUnreportedRequests}) as char) else null end`.as("uncountable_rejected"),
    totalTokens: sql<string>`cast(sum(${sources.totalTokens}) as char)`.as("total_tokens"),
    unreportedRequests: sql<string | null>`case when count(${sources.unreportedRequests}) = count(*) then cast(sum(${sources.unreportedRequests}) as char) else null end`.as("unreported_requests"),
    totalCostMicroUsd: sql<string>`cast(sum(${sources.totalCostMicroUsd}) as char)`.as("total_cost_micro_usd"),
    unpricedRequests: sql<string | null>`case when count(${sources.unpricedRequests}) = count(*) then cast(sum(${sources.unpricedRequests}) as char) else null end`.as("unpriced_requests"),
  }).from(sources).where(query.groupBy !== "team" && query.filterIds.length ? inArray(sources.filterId, query.filterIds) : undefined)
    .groupBy(sources.date, sources.seriesId)
  let daily = groupedUsage.as("usage_daily")
  if (query.groupBy === "team") {
    const memberDaily = groupedUsage.as("usage_member_daily")
    const memberships = db.select({
      memberId: sql<string>`${MemberTable.id}`.as("attribution_member_id"),
      teamId: sql<string>`${TeamTable.id}`.as("attribution_team_id"),
    }).from(TeamMemberTable)
      .innerJoin(TeamTable, and(eq(TeamTable.id, TeamMemberTable.teamId), eq(TeamTable.organizationId, organizationId)))
      .innerJoin(MemberTable, and(
        eq(MemberTable.id, TeamMemberTable.orgMembershipId), eq(MemberTable.organizationId, organizationId),
        eq(MemberTable.organizationId, TeamTable.organizationId), isNull(MemberTable.removedAt), isNotNull(MemberTable.userId),
      )).groupBy(MemberTable.id, TeamTable.id).as("usage_team_memberships")
    daily = db.select({
      date: memberDaily.date,
      seriesId: sql<string>`${memberships.teamId}`.as("series_id"),
      requestCount: sql<string>`cast(sum(${memberDaily.requestCount}) as char)`.as("request_count"),
      successfulUnreportedRequests: sql<string | null>`case when count(${memberDaily.successfulUnreportedRequests}) = count(*) then cast(sum(${memberDaily.successfulUnreportedRequests}) as char) else null end`.as("uncountable_ok"),
      upstreamErrorUnreportedRequests: sql<string | null>`case when count(${memberDaily.upstreamErrorUnreportedRequests}) = count(*) then cast(sum(${memberDaily.upstreamErrorUnreportedRequests}) as char) else null end`.as("uncountable_upstream_error"),
      unreachableUnreportedRequests: sql<string | null>`case when count(${memberDaily.unreachableUnreportedRequests}) = count(*) then cast(sum(${memberDaily.unreachableUnreportedRequests}) as char) else null end`.as("uncountable_upstream_unreachable"),
      abortedUnreportedRequests: sql<string | null>`case when count(${memberDaily.abortedUnreportedRequests}) = count(*) then cast(sum(${memberDaily.abortedUnreportedRequests}) as char) else null end`.as("uncountable_client_aborted"),
      rejectedUnreportedRequests: sql<string | null>`case when count(${memberDaily.rejectedUnreportedRequests}) = count(*) then cast(sum(${memberDaily.rejectedUnreportedRequests}) as char) else null end`.as("uncountable_rejected"),
      totalTokens: sql<string>`cast(sum(${memberDaily.totalTokens}) as char)`.as("total_tokens"),
      unreportedRequests: sql<string | null>`case when count(${memberDaily.unreportedRequests}) = count(*) then cast(sum(${memberDaily.unreportedRequests}) as char) else null end`.as("unreported_requests"),
      totalCostMicroUsd: sql<string>`cast(sum(${memberDaily.totalCostMicroUsd}) as char)`.as("total_cost_micro_usd"),
      unpricedRequests: sql<string | null>`case when count(${memberDaily.unpricedRequests}) = count(*) then cast(sum(${memberDaily.unpricedRequests}) as char) else null end`.as("unpriced_requests"),
    }).from(memberDaily).innerJoin(memberships, eq(memberDaily.seriesId, memberships.memberId))
      .where(query.filterIds.length ? inArray(memberships.teamId, query.filterIds) : undefined)
      .groupBy(memberDaily.date, memberships.teamId).as("usage_daily")
  }

  const seriesRows = db.select({
    kind: sql<string>`'series'`.as("kind"), id: daily.seriesId,
    buckets: sql`json_arrayagg(json_object('date', ${daily.date}, 'requestCount', ${daily.requestCount}, 'successfulUnreportedRequests', ${daily.successfulUnreportedRequests}, 'upstreamErrorUnreportedRequests', ${daily.upstreamErrorUnreportedRequests}, 'unreachableUnreportedRequests', ${daily.unreachableUnreportedRequests}, 'abortedUnreportedRequests', ${daily.abortedUnreportedRequests}, 'rejectedUnreportedRequests', ${daily.rejectedUnreportedRequests}, 'totalTokens', ${daily.totalTokens}, 'unreportedRequests', ${daily.unreportedRequests}, 'totalCostMicroUsd', ${daily.totalCostMicroUsd}, 'unpricedRequests', ${daily.unpricedRequests}))`.as("buckets"),
    label: sql<string | null>`null`.as("option_label"),
  }).from(daily).groupBy(daily.seriesId).limit(MAX_SERIES + 1).as("usage_series")
  const optionRows = (query.groupBy === "team" ? db.select({
    kind: sql<string>`'option'`.as("kind"), id: sql<string>`${TeamTable.id}`.as("option_id"),
    buckets: sql`null`.as("buckets"),
    label: sql<string | null>`${TeamTable.name}`.as("option_label"),
  }).from(TeamTable).where(eq(TeamTable.organizationId, organizationId)).limit(MAX_OPTIONS + 1) : db.select({
    kind: sql<string>`'option'`.as("kind"), id: sql<string>`${sources.filterId}`.as("option_id"),
    buckets: sql`null`.as("buckets"),
    label: sql<string | null>`null`.as("option_label"),
  }).from(sources).where(isNotNull(sources.filterId)).groupBy(sources.filterId).limit(MAX_OPTIONS + 1)).as("usage_options")
  const rowsQuery = db.select({ kind: seriesRows.kind, id: seriesRows.id, buckets: seriesRows.buckets, label: seriesRows.label }).from(seriesRows)
    .unionAll(db.select({ kind: optionRows.kind, id: optionRows.id, buckets: optionRows.buckets, label: optionRows.label }).from(optionRows))
    .as("usage_rows")
  const rows = await db.with(sources).select({ kind: rowsQuery.kind, id: rowsQuery.id, buckets: rowsQuery.buckets, label: rowsQuery.label }).from(rowsQuery)
  const series = rows.filter((row) => row.kind === "series")
  const optionIdentities = rows.filter((row) => row.kind === "option")
  checkCardinality(series.length, MAX_SERIES)
  checkCardinality(optionIdentities.length, MAX_OPTIONS)

  const options = new Map<string, string>()
  const modelLabels = new Map<string, string>()
  if (query.groupBy === "model") {
    const providers = await db.select({ id: GatewayProviderTable.id, label: GatewayProviderTable.name }).from(GatewayProviderTable)
      .where(eq(GatewayProviderTable.organization_id, organizationId)).limit(MAX_OPTIONS + 1)
    checkCardinality(providers.length, MAX_OPTIONS)
    for (const provider of providers) options.set(provider.id, provider.label)
    options.set(OPENWORK_MODELS_OPTION_ID, OPENWORK_MODELS_LABEL)
    for (const row of series) {
      const { family, model } = modelIdentityParts(row.id)
      if (family !== OPENWORK_MODELS_OPTION_ID || model === null) continue
      const alias = Object.entries(INFERENCE_MODEL_ALIASES).find(([id]) => id === model)?.[1]
      modelLabels.set(row.id, alias?.displayName ?? model)
    }
    const modelSeriesId = sql<string>`concat('model:', hex(${GatewayProviderTable.provider_id}), ':', hex(${GatewayProviderModelTable.model_id}))`.as("model_series_id")
    const models = await db.select({ id: modelSeriesId,
      label: sql<string>`min(convert(${GatewayProviderModelTable.name} using utf8mb4) collate utf8mb4_bin)`.as("model_label"),
    }).from(GatewayProviderModelTable).innerJoin(GatewayProviderTable, eq(GatewayProviderTable.id, GatewayProviderModelTable.gateway_provider_id))
      .where(eq(GatewayProviderTable.organization_id, organizationId))
      .groupBy(modelSeriesId).limit(MAX_OPTIONS + 1)
    checkCardinality(models.length, MAX_OPTIONS)
    for (const model of models) modelLabels.set(model.id, model.label)
    const unresolved = series.filter((row) => {
      const label = usageModelLabel(row.id, modelLabels)
      return !label || label === modelIdentityParts(row.id).model
    })
    if (unresolved.length) {
      const identities = unresolved.map((row) => modelIdentityParts(row.id))
      const needed = new Set(unresolved.map((row) => row.id))
      for (const { family, model } of identities) {
        const alias = model === null ? null : datedModelAlias(model)
        if (alias) needed.add(modelIdentity(family, alias))
      }
      const catalogs = await getModelsDevProviders(identities.map((entry) => entry.family)).catch(() => [])
      for (const catalog of catalogs) for (const model of catalog.models) {
        const id = modelIdentity(catalog.id, model.id)
        if (needed.has(id) && (!modelLabels.has(id) || modelLabels.get(id) === model.id)) modelLabels.set(id, model.name)
      }
    }
  } else if (query.groupBy === "team") {
    for (const team of optionIdentities) {
      if (team.label === null) throw new Error("Current Gateway usage team has no label")
      options.set(team.id, team.label)
    }
  } else {
    const members = await db.select({ id: MemberTable.id, name: spenderName }).from(MemberTable)
      .leftJoin(PersonalAgentTable, agentSpender)
      .leftJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
      .where(and(eq(MemberTable.organizationId, organizationId), isNull(MemberTable.removedAt))).orderBy(asc(MemberTable.id)).limit(MAX_OPTIONS + 1)
    checkCardinality(members.length, MAX_OPTIONS)
    for (const member of members) options.set(member.id, member.name || member.id)
  }
  const removedLabel = query.groupBy === "model" ? "Removed provider" : "Removed member"
  if (query.groupBy !== "team") for (const row of optionIdentities) if (!options.has(row.id)) options.set(row.id, removedLabel)
  checkCardinality(options.size, MAX_OPTIONS)
  disambiguateUsageLabels(options)

  const days = new Map<string, GatewayUsageDay>()
  for (let offset = 0; offset < query.days; offset += 1) {
    const date = new Date(fromMs + offset * DAY_MS).toISOString().slice(0, 10)
    days.set(date, { date, totalTokens: 0, values: {}, totalCostMicroUsd: 0, costValues: {} })
  }
  let requestCount = 0
  const uncountableRequests: Record<"ok" | "upstream_error" | "upstream_unreachable" | "client_aborted" | "rejected", number | null> = { ok: 0, upstream_error: 0, upstream_unreachable: 0, client_aborted: 0, rejected: 0 }
  let totalTokens = 0
  let unreportedRequests: number | null = 0
  let totalCostMicroUsd = 0
  let unpricedRequests: number | null = 0
  const seriesLabels = new Map<string, string>()
  for (const row of series) {
    if (query.groupBy === "team" && !options.has(row.id)) throw new Error("Gateway usage team missing from current snapshot")
    const modelHex = row.id.split(":")[2]
    const label = query.groupBy === "model"
      ? usageModelLabel(row.id, modelLabels) ?? (modelHex === "~" ? "Unreported model" : Buffer.from(modelHex, "hex").toString("utf8"))
      : options.get(row.id) ?? removedLabel
    const buckets = bucketsSchema.parse(typeof row.buckets === "string" ? JSON.parse(row.buckets) : row.buckets)
    if (buckets.some((bucket) => safeCount(bucket.totalTokens) > 0 || safeCount(bucket.totalCostMicroUsd) > 0)) seriesLabels.set(row.id, label)
    for (const bucket of buckets) {
      const day = days.get(bucket.date)
      if (!day) throw new Error("Gateway usage date outside requested UTC range")
      requestCount = safeCount(requestCount + safeCount(bucket.requestCount))
      uncountableRequests.ok = addNullableCount(uncountableRequests.ok, bucket.successfulUnreportedRequests)
      uncountableRequests.upstream_error = addNullableCount(uncountableRequests.upstream_error, bucket.upstreamErrorUnreportedRequests)
      uncountableRequests.upstream_unreachable = addNullableCount(uncountableRequests.upstream_unreachable, bucket.unreachableUnreportedRequests)
      uncountableRequests.client_aborted = addNullableCount(uncountableRequests.client_aborted, bucket.abortedUnreportedRequests)
      uncountableRequests.rejected = addNullableCount(uncountableRequests.rejected, bucket.rejectedUnreportedRequests)
      const tokens = safeCount(bucket.totalTokens)
      const missing = bucket.unreportedRequests === null ? null : safeCount(bucket.unreportedRequests)
      const cost = safeCount(bucket.totalCostMicroUsd)
      const unpriced = bucket.unpricedRequests === null ? null : safeCount(bucket.unpricedRequests)
      if (tokens > 0) day.values[row.id] = tokens
      day.totalTokens = safeCount(day.totalTokens + tokens)
      totalTokens = safeCount(totalTokens + tokens)
      unreportedRequests = unreportedRequests === null || missing === null ? null : safeCount(unreportedRequests + missing)
      if (seriesLabels.has(row.id)) day.costValues[row.id] = cost === 0 && unpriced !== 0 ? null : cost
      day.totalCostMicroUsd = safeCount(day.totalCostMicroUsd + cost)
      totalCostMicroUsd = safeCount(totalCostMicroUsd + cost)
      unpricedRequests = unpricedRequests === null || unpriced === null ? null : safeCount(unpricedRequests + unpriced)
    }
  }
  if (query.groupBy === "model") disambiguateUsageLabels(seriesLabels, true)
  return { usage: {
    groupBy: query.groupBy, days: query.days, from: new Date(fromMs).toISOString().slice(0, 10), to: new Date(toMs).toISOString().slice(0, 10), timezone: "UTC",
    requestCount, uncountableRequests, totalTokens, unreportedRequests, totalCostMicroUsd, unpricedRequests,
    series: [...seriesLabels].map(([id, label]) => ({ id, label })).sort(labelOrder), daily: [...days.values()],
    filterOptions: [...options].map(([id, label]) => ({ id, label })).sort(labelOrder),
  } }
}

const memberQuerySchema = z.object({
  days: z.string().max(3).regex(/^[1-9]\d*$/).default(String(GATEWAY_MEMBER_USAGE_DAYS)).transform(Number).pipe(z.number().int().min(1).max(366)),
}).strict()

const DISJOINT_CACHE_PROTOCOLS = ["anthropic_messages", "bedrock_converse"] as const

async function readMemberTokenMix(organizationId: typeof GatewayProviderTable.$inferSelect.organization_id, memberId: GatewayMemberId, fromSeconds: number, endSeconds: number): Promise<GatewayMemberTokenMix[]> {
  const raw = GatewayRequestLogTable
  const rollup = GatewayUsageRollupTable
  const disjoint = sql.join(DISJOINT_CACHE_PROTOCOLS.map((protocol) => sql`${protocol}`), sql`, `)
  const routes = sql.join(USAGE_ROUTES.map((route) => sql`${route}`), sql`, `)
  const seriesId = (table: typeof raw | typeof rollup) => sql<string>`concat('model:', hex(case when ${table.route} in ('openwork_openrouter', 'openwork_free') then ${OPENWORK_MODELS_OPTION_ID} else ${table.upstream_provider_id} end), ':', coalesce(hex(${table.upstream_model}), '~'))`
  const rawSeries = seriesId(raw)
  const measured = sql`${raw.input_tokens} is not null and ${raw.output_tokens} is not null`
  const rawRows = await db.select({
    seriesId: rawSeries,
    measuredRequests: sql<string>`coalesce(sum(case when ${measured} then 1 else 0 end), 0)`,
    uncachedInputTokens: sql<string>`coalesce(sum(case when ${measured} then (case when ${raw.protocol} in (${disjoint}) then ${raw.input_tokens} else greatest(${raw.input_tokens} - coalesce(${raw.cache_read_tokens}, 0) - coalesce(${raw.cache_write_tokens}, 0), 0) end) else 0 end), 0)`,
    outputTokens: sql<string>`coalesce(sum(case when ${measured} then ${raw.output_tokens} else 0 end), 0)`,
    cacheReadTokens: sql<string>`coalesce(sum(case when ${measured} then coalesce(${raw.cache_read_tokens}, 0) else 0 end), 0)`,
    cacheWriteTokens: sql<string>`coalesce(sum(case when ${measured} then coalesce(${raw.cache_write_tokens}, 0) else 0 end), 0)`,
  }).from(raw).where(and(
    eq(raw.organization_id, organizationId), eq(raw.org_membership_id, memberId), sql`${raw.route} in (${routes})`, isNotNull(raw.completed_at),
    sql`${raw.started_at} >= from_unixtime(${fromSeconds}) and ${raw.started_at} < from_unixtime(${endSeconds})`,
  )).groupBy(rawSeries)
  const rollupSeries = seriesId(rollup)
  const rollupMeasured = sql`coalesce(least(${rollup.input_tokens_count}, ${rollup.output_tokens_count}), greatest(${rollup.request_count} - ${rollup.usage_missing_count}, 0))`
  const rollupRows = await db.select({
    seriesId: rollupSeries,
    measuredRequests: sql<string>`coalesce(sum(${rollupMeasured}), 0)`,
    uncachedInputTokens: sql<string>`coalesce(sum(case when ${rollup.protocol} in (${disjoint}) then ${rollup.input_tokens} else greatest(${rollup.input_tokens} - ${rollup.cache_read_tokens} - ${rollup.cache_write_tokens}, 0) end), 0)`,
    outputTokens: sql<string>`coalesce(sum(${rollup.output_tokens}), 0)`,
    cacheReadTokens: sql<string>`coalesce(sum(${rollup.cache_read_tokens}), 0)`,
    cacheWriteTokens: sql<string>`coalesce(sum(${rollup.cache_write_tokens}), 0)`,
  }).from(rollup).where(and(
    eq(rollup.organization_id, organizationId), eq(rollup.org_membership_id, memberId), sql`${rollup.route} in (${routes})`, inArray(rollup.granularity, ["hour", "day"]),
    sql`${rollup.bucket_start} >= from_unixtime(${fromSeconds}) and ${rollup.bucket_start} < from_unixtime(${endSeconds})`,
  )).groupBy(rollupSeries)
  const mixes = new Map<string, GatewayMemberTokenMix>()
  for (const row of [...rawRows, ...rollupRows]) {
    const mix = mixes.get(row.seriesId) ?? { seriesId: row.seriesId, measuredRequests: 0, uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
    mix.measuredRequests = safeCount(mix.measuredRequests + safeCount(row.measuredRequests))
    mix.uncachedInputTokens = safeCount(mix.uncachedInputTokens + safeCount(row.uncachedInputTokens))
    mix.outputTokens = safeCount(mix.outputTokens + safeCount(row.outputTokens))
    mix.cacheReadTokens = safeCount(mix.cacheReadTokens + safeCount(row.cacheReadTokens))
    mix.cacheWriteTokens = safeCount(mix.cacheWriteTokens + safeCount(row.cacheWriteTokens))
    mixes.set(row.seriesId, mix)
  }
  return [...mixes.values()].filter((mix) => mix.measuredRequests > 0).sort((a, b) => a.seriesId.localeCompare(b.seriesId, "en"))
}

type Provider = typeof GatewayProviderTable.$inferSelect

function trueFoundryExternalMode(provider: Pick<Provider, "provider_id" | "settings">) {
  if (!isTrueFoundryProviderId(provider.provider_id)) return null
  return trueFoundryBudgetAuthority(provider.settings) === "provider" ? "delegated"
    : trueFoundryTracksUsageCosts(provider.settings) ? null : "untracked"
}

function externalBudget(provider: Provider, modes: ("org" | "member")[]): GatewayExternalBudget | null {
  if (!modes.length) return null
  const identity = { providerId: provider.id, providerName: provider.name }
  const mode = trueFoundryExternalMode(provider)
  if (mode) {
    const parsed = gatewayExternalBudgetSchema.shape.portalUrl.safeParse(readTrueFoundrySettings(provider.settings)?.controlPlaneUrl)
    const portal = parsed.data ? new URL(parsed.data) : null
    const portalUrl = portal && !portal.username && !portal.password ? portal.origin : undefined
    return { ...identity, providerKind: "truefoundry", mode, portalUrl }
  }
  if (isLiteLlmProviderId(provider.provider_id) && modes.some((mode) => !liteLlmSpendTrackingEnabled(mode))) {
    return { ...identity, providerKind: "litellm", mode: "untracked", ...(modes.some(liteLlmSpendTrackingEnabled) ? { partial: true } : {}) }
  }
  return null
}

export async function readMemberExternalBudgets(organizationId: Provider["organization_id"], memberId: GatewayMemberId) {
  const providers = (await db.select().from(GatewayProviderTable).where(and(eq(GatewayProviderTable.organization_id, organizationId), eq(GatewayProviderTable.status, "active"))).orderBy(asc(GatewayProviderTable.name)))
    .filter((provider) => isLiteLlmProviderId(provider.provider_id) || trueFoundryExternalMode(provider) !== null)
  if (!providers.length) return []
  const oidc = new Set(providers.filter((provider) => isLiteLlmProviderId(provider.provider_id) && readLiteLlmSettings(provider.settings)?.keySource === "oidc").map(({ id }) => id))
  const [teams, signInEnabled] = await Promise.all([memberGatewayTeams(db, organizationId, memberId), !oidc.size || organizationFeatureEnabled(organizationId, "ssoModelSignIn")])
  const access = GatewayProviderAccessTable
  const set = GatewayCredentialSetTable
  const group = GatewayModelGroupTable
  const grants = await db.select({ providerId: access.gateway_provider_id, mode: set.credential_mode }).from(access)
    .innerJoin(set, and(eq(set.id, access.credential_set_id), eq(set.gateway_provider_id, access.gateway_provider_id), eq(set.status, "active")))
    .innerJoin(group, and(eq(group.id, access.model_group_id), eq(group.gateway_provider_id, access.gateway_provider_id), eq(group.status, "active")))
    .innerJoin(MemberTable, and(eq(MemberTable.id, memberId), eq(MemberTable.organizationId, organizationId), isNull(MemberTable.removedAt), isNull(MemberTable.sponsorMemberId)))
    .where(and(inArray(access.gateway_provider_id, providers.map(({ id }) => id)), or(
      and(eq(access.org_membership_id, memberId), isNull(access.team_id)),
      and(isNull(access.org_membership_id), or(isNull(access.team_id), teams.length ? inArray(access.team_id, teams.map(({ id }) => id)) : undefined)),
    )))
  return providers.flatMap((provider) => {
    if (!signInEnabled && oidc.has(provider.id)) return []
    const budget = externalBudget(provider, grants.filter(({ providerId }) => providerId === provider.id).map(({ mode }) => mode))
    return budget ? [budget] : []
  })
}

async function readMemberModelAccess(organizationId: Provider["organization_id"], memberId: GatewayMemberId, baseUrl: string) {
  const models: GatewayMemberModel[] = []
  const externalBudgets: GatewayExternalBudget[] = []
  const providers = (await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.organization_id, organizationId)).orderBy(asc(GatewayProviderTable.name)))
    .filter((provider) => provider.status === "active")
  if (!providers.length) return { models, externalBudgets }
  const reads = await readGatewaySummaries({ identities: false, manage: false, memberId, organizationId, providers })
  for (const provider of providers) {
    const grants = effectiveGatewaySummaryGrants(provider, memberId, reads)
    if (!grants.length) continue
    const summary = await gatewaySummary(provider, memberId, baseUrl, false, {}, reads)
    const setIds = new Set(grants.map(({ credential_set_id }) => credential_set_id))
    const budget = externalBudget(provider, reads.providers.get(provider.id)?.sets.filter((set) => setIds.has(set.id)).map((set) => set.credential_mode) ?? [])
    if (budget) externalBudgets.push(budget)
    for (const model of summary.models) {
      models.push({
        id: model.id, name: model.name || model.upstreamModelId, providerName: provider.name, providerId: provider.provider_id,
        upstreamModelId: model.upstreamModelId, seriesId: modelIdentity(provider.provider_id, model.upstreamModelId),
        price: readGatewayListedPrice(model.config),
      })
    }
  }
  return { models, externalBudgets }
}

export async function readMemberGatewayUsage(input: { organizationId: typeof GatewayProviderTable.$inferSelect.organization_id; memberId: GatewayMemberId; days: number; baseUrl: string }, now = new Date()): Promise<GatewayMemberUsageResponse> {
  const toMs = Math.floor(now.getTime() / DAY_MS) * DAY_MS
  const fromSeconds = (toMs - (input.days - 1) * DAY_MS) / 1000
  const endSeconds = (toMs + DAY_MS) / 1000
  const [{ usage }, tokenMix, { models, externalBudgets }] = await Promise.all([
    readGatewayUsage(input.organizationId, { groupBy: "model", days: input.days, filterIds: [], memberId: input.memberId }, now),
    readMemberTokenMix(input.organizationId, input.memberId, fromSeconds, endSeconds),
    readMemberModelAccess(input.organizationId, input.memberId, input.baseUrl),
  ])
  const providerManagedBudgets = externalBudgets.filter((budget) => budget.mode === "delegated")
    .map(({ providerId: id, providerName: name }) => ({ id, name }))
  return { usage: { ...usage, filterOptions: [] }, tokenMix, models, externalBudgets, ...(providerManagedBudgets.length ? { providerManagedBudgets } : {}) }
}

export function registerOrgGatewayUsageRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get("/v1/gateway/usage/me", describeRoute({
    tags: ["Gateway Usage Limits"], summary: "Read own Gateway usage by UTC day",
    ...{ "x-mcp": true },
    description: "The caller's own AI Gateway usage, by model, over the last `days` UTC calendar days including today (default 30, 1-366): the same report as GET /v1/inference-providers/usage with groupBy=model, scoped to the caller's membership and without organization filter options. Reads raw request logs and retained rollups; cost is the stored approximate cost in integer micro-USD, never repriced. tokenMix lists, per model series, the input (excluding cache), output, cache read and cache write tokens of requests that reported both input and output tokens. models lists the Gateway models the caller can use now, with the listed price from the model's catalog config (USD per 1M tokens) or null when it has none. Any member can read their own usage; no Gateway permission is needed. Requires enabled Gateway management.",
    security: [{ denApiKey: [] }, { bearerAuth: [] }],
    responses: {
      200: jsonResponse("Own Gateway usage", gatewayMemberUsageResponseSchema),
      400: jsonResponse("Invalid query", invalidRequestSchema),
      401: jsonResponse("Sign-in required", unauthorizedSchema),
      403: jsonResponse("Gateway management disabled", z.union([forbiddenSchema, gatewayManagementUnavailableSchema])),
      422: jsonResponse("Usage cannot be represented safely", z.object({ error: z.string(), message: z.string() })),
    },
  }), orgMemberRoute(), queryValidator(memberQuerySchema), async (c) => {
    const unavailable = gatewayManagementUnavailable()
    if (unavailable) return c.json(unavailable, 403)
    c.header("cache-control", "no-store")
    const { organization, currentMember } = c.get("organizationContext")
    try {
      return c.json(await readMemberGatewayUsage({
        organizationId: organization.id, memberId: currentMember.id, days: c.req.valid("query").days,
        baseUrl: resolvePublicApiBaseUrl(c.req.raw, env.apiPublicUrl),
      }))
    } catch (error) {
      if (error instanceof UsageReadError) return c.json({ error: error.code, message: error.message }, 422)
      throw error
    }
  })

  app.get("/v1/inference-providers/usage", describeRoute({
    tags: ["Inference Providers"], summary: "Read organization Gateway usage by UTC day",
    ...{ "x-mcp": true },
    description: "Defaults to model grouping and the last 31 UTC calendar days including today. Empty filters mean all. Counts org_provider, openwork_openrouter and openwork_free traffic. requestCount includes completed request records of all outcomes, including gateway rejections and interrupted requests; unreportedRequests counts records without total tokens, not just successful generations with missing usage. uncountableRequests breaks missing token totals down by outcome (ok, upstream_error, upstream_unreachable, client_aborted, rejected); individual counts are null when historical summaries cannot separate them. These diagnostic counts are separate from plotted usage. Team requestCount and uncountableRequests sum current team attributions like the other totals. Token values omit zero subtotals, and series with neither positive tokens nor positive cost are omitted. Returns tokens and stored approximate cost in integer micro-USD in the same snapshot, without repricing historical requests. totalTokens, unreportedRequests and daily values remain token-only. totalCostMicroUsd sums known stored costs; unpricedRequests counts missing cost observations, or is null when legacy rollup observation counts leave coverage unknown. Daily costValues use the same stable series IDs: zero subtotals with missing or unknown cost coverage are null, fully observed zero costs are 0, and positive recorded subtotals remain numeric even with incomplete coverage indicated by unpricedRequests. Team view attributes each active org member's usage to every distinct current team membership; members without a team are omitted. Team token, cost and missing-observation totals sum these attributions and may exceed model/person totals; cost coverage is evaluated per team/day. No teams returns emptyReason=no_teams, zero totals and missing counts, and empty daily maps without querying usage. Absent keys in a day's sparse values and costValues maps mean no usage and are zero. Limits: 100 filter IDs, 366 days, 10,000 series and 20,000 filter options; oversized results fail without truncation.",
    responses: {
      200: jsonResponse("Gateway usage", responseSchema),
      400: jsonResponse("Invalid query", invalidRequestSchema),
      401: jsonResponse("Sign-in required", unauthorizedSchema),
      403: jsonResponse("View Gateway usage permission required or Gateway management disabled", z.union([forbiddenSchema, gatewayManagementUnavailableSchema])),
      422: jsonResponse("Usage cannot be represented safely", z.object({ error: z.string(), message: z.string() })),
    },
  }), orgPermissionRoute("gateway_usage.view"), queryValidator(querySchema), async (c) => {
    const unavailable = gatewayManagementUnavailable()
    if (unavailable) return c.json(unavailable, 403)
    c.header("cache-control", "no-store")
    try {
      return c.json(await readGatewayUsage(c.get("organizationContext").organization.id, c.req.valid("query")))
    } catch (error) {
      if (error instanceof UsageReadError) return c.json({ error: error.code, message: error.message }, 422)
      throw error
    }
  })
}
