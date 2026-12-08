import { and, eq, gt, gte, isNotNull, lt, ne, sql, type SQL } from "@openwork-ee/den-db/drizzle"
import {
  CapabilityUsageEventTable as connectorEvent,
  CapabilityUsageRollupTable as connectorRollup,
  GatewayRequestLogTable as requestLog,
  GatewayUsageRollupTable as requestRollup,
} from "@openwork-ee/den-db/schema"
import { db } from "../../db.js"

type OrganizationId = typeof requestLog.$inferSelect.organization_id
export type FeatureRecapMetric = "ai_gateway" | "mcp_gateway"
type Stat = { label: string; value: string }

function organizationProviderFilters(since: Date, until: Date, org?: OrganizationId) {
  return {
    raw: and(gte(requestLog.started_at, since), lt(requestLog.started_at, until), eq(requestLog.outcome, "ok"), isNotNull(requestLog.completed_at),
      eq(requestLog.route, "org_provider"), ne(requestLog.protocol, "passthrough"),
      org ? eq(requestLog.organization_id, org) : undefined),
    rollup: and(gte(requestRollup.bucket_start, since), lt(requestRollup.bucket_start, until), gt(requestRollup.ok_count, 0),
      eq(requestRollup.route, "org_provider"), ne(requestRollup.protocol, "passthrough"),
      org ? eq(requestRollup.organization_id, org) : undefined),
  }
}

function mcpFilters(since: Date, until: Date, org?: OrganizationId) {
  return {
    raw: and(gte(connectorEvent.created_at, since), lt(connectorEvent.created_at, until), eq(connectorEvent.kind, "connector_tool"),
      isNotNull(connectorEvent.connection_id), org ? eq(connectorEvent.organization_id, org) : undefined),
    rollup: and(gte(connectorRollup.bucket_start, since), lt(connectorRollup.bucket_start, until),
      eq(connectorRollup.kind, "connector_tool"), isNotNull(connectorRollup.connection_id), gt(connectorRollup.use_count, 0),
      org ? eq(connectorRollup.organization_id, org) : undefined),
  }
}

export function featureRecapActiveOrgs(metric: FeatureRecapMetric, since: Date, until: Date) {
  if (metric === "ai_gateway") {
    const filters = organizationProviderFilters(since, until)
    return db.select({ organizationId: requestLog.organization_id }).from(requestLog).where(filters.raw)
      .union(db.select({ organizationId: requestRollup.organization_id }).from(requestRollup).where(filters.rollup))
  }
  const filters = mcpFilters(since, until)
  return db.select({ organizationId: connectorEvent.organization_id }).from(connectorEvent).where(filters.raw)
    .union(db.select({ organizationId: connectorRollup.organization_id }).from(connectorRollup).where(filters.rollup))
}

function utcDay(timestamp: SQL) {
  // Use the UTC wall time serialized by the writers and used by the bounds.
  return sql<string>`date_format(${timestamp}, '%Y-%m-%d')`
}

function topCount(counts: Map<string, number>) {
  return [...counts].sort(([a, countA], [b, countB]) => countB - countA || a.localeCompare(b))[0]
}

const countLabel = new Intl.NumberFormat("en-US")
const dayLabel = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" })

function busiestDay(days: Map<string, number>): Stat[] {
  const top = topCount(days)
  return top ? [{ label: "Busiest day (UTC)", value: `${dayLabel.format(new Date(top[0]))} (${countLabel.format(top[1])})` }] : []
}

export async function readAiGatewayRecap(organizationId: OrganizationId, since: Date, until = new Date()): Promise<Stat[] | null> {
  const filters = organizationProviderFilters(since, until, organizationId)
  const raw = db.select({
    day: utcDay(sql`${requestLog.started_at}`).as("usage_day"), model: requestLog.upstream_model,
    uses: sql`count(*)`.as("uses"),
  }).from(requestLog).where(filters.raw).groupBy(sql`usage_day`, requestLog.upstream_model)
  const rollups = db.select({
    day: utcDay(sql`${requestRollup.bucket_start}`).as("usage_day"), model: requestRollup.upstream_model,
    uses: sql`sum(${requestRollup.ok_count})`.as("uses"),
  }).from(requestRollup).where(filters.rollup).groupBy(sql`usage_day`, requestRollup.upstream_model)
  const usage = raw.unionAll(rollups).as("ai_recap_usage")
  const rows = await db.select({ day: usage.day, model: usage.model, uses: sql`sum(${usage.uses})`.mapWith(Number) })
    .from(usage).groupBy(usage.day, usage.model)

  const days = new Map<string, number>()
  const models = new Map<string, number>()
  let total = 0
  for (const { day, model, uses } of rows) {
    total += uses
    days.set(day, (days.get(day) ?? 0) + uses)
    if (model) models.set(model, (models.get(model) ?? 0) + uses)
  }
  if (!total) return null
  const topModel = topCount(models)
  return [
    { label: "Successful model requests", value: countLabel.format(total) },
    ...busiestDay(days),
    ...(topModel ? [{ label: "Most-used model", value: topModel[0] }] : []),
  ]
}

export async function readMcpGatewayRecap(organizationId: OrganizationId, since: Date, until = new Date()): Promise<Stat[] | null> {
  const filters = mcpFilters(since, until, organizationId)
  const raw = db.select({
    day: utcDay(sql`${connectorEvent.created_at}`).as("usage_day"),
    uses: sql`count(*)`.as("uses"),
  }).from(connectorEvent).where(filters.raw).groupBy(sql`usage_day`)
  const rollups = db.select({
    day: utcDay(sql`${connectorRollup.bucket_start}`).as("usage_day"),
    uses: sql`sum(${connectorRollup.use_count})`.as("uses"),
  }).from(connectorRollup).where(filters.rollup).groupBy(sql`usage_day`)
  const usage = raw.unionAll(rollups).as("mcp_recap_usage")
  const rows = await db.select({ day: usage.day, uses: sql`sum(${usage.uses})`.mapWith(Number) })
    .from(usage).groupBy(usage.day)

  // Usage analytics permission allows totals. It does not grant access to the
  // connector inventory, so never include a connector's name in this recap.
  const total = rows.reduce((sum, row) => sum + row.uses, 0)
  if (!total) return null
  return [
    { label: "Tool calls", value: countLabel.format(total) },
    ...busiestDay(new Map(rows.map(row => [row.day, row.uses]))),
  ]
}
