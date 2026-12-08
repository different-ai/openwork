import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, notExists, or, sql } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, GatewayRequestLogTable, GatewayUsageRollupTable, LifecycleEmailTable, MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { formatGatewaySpend } from "@openwork/types/den/gateway-member-usage"
import { db } from "../../db.js"
import { env } from "../../env.js"
import { resolvePermissionsForMember } from "../../permissions/resolve.js"
import { withPrimaryReads } from "../../read-routing.js"
import { sendEmail } from "../../utils/email/send-email.js"
import { emailDeliveryConfigured } from "../ledger.js"
import { LIFECYCLE_EMAIL_KINDS, ONBOARDING_WINDOW_MS, unsubscribeKindFor } from "../policy.js"
import { deliverLifecycleEmail } from "./deliver.js"
import type { LifecycleCampaign, LifecycleCampaignContext } from "./types.js"

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const BASELINE_DAYS = 7
const MIN_BASELINE_SPEND_DAYS = 3
const COOLDOWN_MS = 3 * DAY_MS
const USAGE_ROUTES = ["org_provider", "openwork_openrouter", "openwork_free"] as const
const KIND = LIFECYCLE_EMAIL_KINDS.usageSpike
const TOPIC = "usage_alerts"
const FEATURE = "usageAlertEmails"

export const USAGE_SPIKE_MULTIPLIER = 3
export const USAGE_SPIKE_MIN_MICRO_USD = 20_000_000

type ModelSpend = { model: string; current: number; earlier: number }
let cursor: { organizationId: typeof OrganizationTable.$inferSelect.id; memberId: typeof MemberTable.$inferSelect.id } | undefined

function findCandidates(now: Date, budget: number) {
  // The gateway folds recent raw logs into UTC-hour buckets, deleting the raw
  // rows atomically. Use completed hours so neither window cuts a rollup in two.
  const end = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS)
  const start = new Date(end.getTime() - (BASELINE_DAYS + 1) * DAY_MS)
  const date = now.toISOString().slice(0, 10)
  const cooldownStart = new Date(now.getTime() - COOLDOWN_MS)
  const raw = GatewayRequestLogTable
  const rollup = GatewayUsageRollupTable
  const model = (column: typeof raw.upstream_model | typeof rollup.upstream_model) => sql<string>`coalesce(nullif(${column}, ''), 'Unidentified model')`.as("model")
  // Buckets 0–6 are the baseline; bucket 7 is the most recent 24 hours.
  // The writer serializes UTC wall timestamps. Compare the same representation
  // as Drizzle's range bounds even on MySQL sessions configured for local time.
  const startTimestamp = start.toISOString().slice(0, 19).replace("T", " ")
  const day = (column: typeof raw.started_at | typeof rollup.bucket_start) => sql<number>`floor(timestampdiff(second, ${startTimestamp}, ${column}) / 86400)`.as("spend_day")
  const recentSpend = db.$with("spike_recent_spend").as(db.select({
    organizationId: raw.organization_id,
    model: model(raw.upstream_model),
    day: day(raw.started_at),
    cost: sql<number>`sum(${raw.cost_micro_usd})`.as("cost"),
  }).from(raw).where(and(
    gte(raw.started_at, start), lt(raw.started_at, end), isNotNull(raw.completed_at),
    gt(raw.cost_micro_usd, 0), inArray(raw.route, USAGE_ROUTES),
  )).groupBy(raw.organization_id, sql`model`, sql`spend_day`).unionAll(db.select({
    organizationId: rollup.organization_id,
    model: model(rollup.upstream_model),
    day: day(rollup.bucket_start),
    cost: sql<number>`sum(${rollup.cost_micro_usd})`.as("cost"),
  }).from(rollup).where(and(
    gte(rollup.bucket_start, start), lt(rollup.bucket_start, end), eq(rollup.granularity, "hour"),
    gt(rollup.cost_micro_usd, 0), inArray(rollup.route, USAGE_ROUTES),
  )).groupBy(rollup.organization_id, sql`model`, sql`spend_day`)))

  const current = sql<number>`sum(case when ${recentSpend.day} = ${BASELINE_DAYS} then ${recentSpend.cost} else 0 end)`
  const earlier = sql<number>`sum(case when ${recentSpend.day} < ${BASELINE_DAYS} then ${recentSpend.cost} else 0 end)`
  const spikes = db.$with("spike_organizations").as(db.select({
    organizationId: recentSpend.organizationId,
    current: current.as("current_cost"),
    earlier: earlier.as("earlier_cost"),
  }).from(recentSpend).groupBy(recentSpend.organizationId).having(and(
    sql`count(distinct case when ${recentSpend.day} < ${BASELINE_DAYS} then ${recentSpend.day} end) >= ${MIN_BASELINE_SPEND_DAYS}`,
    gte(current, USAGE_SPIKE_MIN_MICRO_USD),
    sql`${current} * ${BASELINE_DAYS} >= ${earlier} * ${USAGE_SPIKE_MULTIPLIER}`,
  )))

  const rankedModels = db.$with("spike_ranked_models").as(db.select({
    organizationId: recentSpend.organizationId,
    model: recentSpend.model,
    current: current.as("current_cost"),
    earlier: earlier.as("earlier_cost"),
    rank: sql<number>`row_number() over (partition by ${recentSpend.organizationId} order by ${current} * ${BASELINE_DAYS} - ${earlier} desc, ${recentSpend.model})`.as("model_rank"),
  }).from(recentSpend).innerJoin(spikes, eq(spikes.organizationId, recentSpend.organizationId))
    .groupBy(recentSpend.organizationId, recentSpend.model).having(sql`${current} * ${BASELINE_DAYS} > ${earlier}`))
  const contributors = db.$with("spike_contributors").as(db.select({
    organizationId: rankedModels.organizationId,
    models: sql<string>`cast(json_arrayagg(json_object('model', ${rankedModels.model}, 'current', ${rankedModels.current}, 'earlier', ${rankedModels.earlier})) as char)`.as("top_models"),
  }).from(rankedModels).where(sql`${rankedModels.rank} <= 3`).groupBy(rankedModels.organizationId))

  return db.$primary.with(recentSpend, spikes, rankedModels, contributors).select({
    organizationId: spikes.organizationId,
    organizationName: OrganizationTable.name,
    memberId: MemberTable.id,
    userId: AuthUserTable.id,
    email: AuthUserTable.email,
    userCreatedAt: AuthUserTable.createdAt,
    current: spikes.current,
    earlier: spikes.earlier,
    models: contributors.models,
  }).from(spikes)
    .innerJoin(OrganizationTable, eq(OrganizationTable.id, spikes.organizationId))
    .innerJoin(MemberTable, and(
      eq(MemberTable.organizationId, spikes.organizationId),
      isNull(MemberTable.removedAt), eq(MemberTable.isSetupAgent, false), isNotNull(MemberTable.joinedAt),
      sql`${MemberTable.role} regexp '(^|,)[[:space:]]*(owner|admin|super-admin)[[:space:]]*(,|$)'`,
    ))
    .innerJoin(AuthUserTable, and(eq(AuthUserTable.id, MemberTable.userId), eq(AuthUserTable.emailVerified, true)))
    .leftJoin(contributors, eq(contributors.organizationId, spikes.organizationId))
    .where(and(
      sql`lower(${AuthUserTable.email}) not like '%@example.com'`,
      lte(AuthUserTable.createdAt, new Date(now.getTime() - ONBOARDING_WINDOW_MS)),
      cursor && or(
        gt(OrganizationTable.id, cursor.organizationId),
        and(eq(OrganizationTable.id, cursor.organizationId), gt(MemberTable.id, cursor.memberId)),
      ),
      notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
        eq(LifecycleEmailTable.kind, KIND),
        or(
          eq(LifecycleEmailTable.subjectKey, sql`concat(${spikes.organizationId}, ':', ${date}, ':', ${AuthUserTable.id})`),
          // Cool down this recipient, not every admin of the workspace. A
          // budget-limited sweep can pick up other admins on the next pass.
          and(
            eq(LifecycleEmailTable.recipient, sql`lower(trim(${AuthUserTable.email}))`),
            sql`substring_index(${LifecycleEmailTable.subjectKey}, ':', 1) = ${spikes.organizationId}`,
            or(gte(LifecycleEmailTable.sentAt, cooldownStart),
              and(eq(LifecycleEmailTable.status, "sending"), gte(LifecycleEmailTable.createdAt, cooldownStart))),
          ),
        ),
      ))),
      notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
        inArray(LifecycleEmailTable.kind, [LIFECYCLE_EMAIL_KINDS.unsubscribe, unsubscribeKindFor(TOPIC)]),
        eq(LifecycleEmailTable.subjectKey, sql`lower(trim(${AuthUserTable.email}))`),
      ))),
    ))
    .orderBy(asc(OrganizationTable.id), asc(MemberTable.id))
    .limit(budget)
}

async function run({ now, budget }: LifecycleCampaignContext) {
  if (budget <= 0 || !env.gatewayEnabled || !emailDeliveryConfigured()) return 0
  const rows = await findCandidates(now, Math.min(100, budget * 4))
  const date = now.toISOString().slice(0, 10)
  const usageLink = new URL("/dashboard/ai-gateway?tab=overview", env.betterAuthUrl).href
  let sent = 0
  for (const row of rows) {
    cursor = { organizationId: row.organizationId, memberId: row.memberId }
    const permissions = await withPrimaryReads(() => resolvePermissionsForMember(row))
    // The Overview UI requires both permissions; a role string alone does not
    // guarantee either (the organization can edit the default permission set).
    if (!permissions.has("gateway_usage.view") || !permissions.has("gateway_providers.view")) continue
    const average = Number(row.earlier) / BASELINE_DAYS
    const models: ModelSpend[] = row.models ? JSON.parse(row.models) : []
    const increase = (model: ModelSpend) => model.current - model.earlier / BASELINE_DAYS
    const contributors = models.sort((a, b) => increase(b) - increase(a) || a.model.localeCompare(b.model)).map(model => ({
      model: model.model,
      spend: formatGatewaySpend(model.current),
      increase: formatGatewaySpend(increase(model)),
    }))
    const outcome = await deliverLifecycleEmail({
      kind: KIND,
      // The ledger reserves one row per recipient in this organization/day alert.
      subjectKey: `${row.organizationId}:${date}:${row.userId}`,
      topic: TOPIC,
      feature: FEATURE,
      organizationId: row.organizationId,
      recipient: row.email,
      userCreatedAt: row.userCreatedAt,
      now,
      send: ({ unsubscribeLink, headers }) => sendEmail({
        to: row.email,
        template: "usageSpike",
        props: {
          organizationName: row.organizationName,
          spend: formatGatewaySpend(Number(row.current)),
          dailyAverage: formatGatewaySpend(average),
          percentIncrease: Math.round((Number(row.current) / average - 1) * 100).toLocaleString("en-US"),
          contributors,
          usageLink,
          unsubscribeLink,
        },
        headers,
      }),
    })
    if (outcome === "sent" && ++sent >= budget) return sent
  }
  if (rows.length < Math.min(100, budget * 4)) cursor = undefined
  return sent
}

export const usageSpikeCampaign: LifecycleCampaign = { kind: KIND, topic: TOPIC, feature: FEATURE, run }
