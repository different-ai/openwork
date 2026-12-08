import { and, eq, gt, gte, inArray, isNotNull, isNull, lte, notExists, or, sql } from "@openwork-ee/den-db/drizzle"
import { createGatewayUsageLimits, GatewayUsageError } from "@openwork-ee/den-db/gateway-usage-limits"
import {
  AuthUserTable,
  GatewayRequestLogTable as Log,
  GatewayUsageAssignmentTable as Assignment,
  GatewayUsageBucketTable as Bucket,
  GatewayUsageLimitTable as Limit,
  GatewayUsagePolicyTable as Policy,
  LifecycleEmailTable as Ledger,
  MemberTable,
  OrganizationTable,
  TeamMemberTable,
} from "@openwork-ee/den-db/schema"
import { formatGatewayMoney, gatewayBucketExhausted } from "@openwork/types/den/gateway-member-usage"
import { gatewayUsagePeriod, gatewayUsageTimeframes, type GatewayUsageBucket, type GatewayUsageTimeframe } from "@openwork/types/den/gateway-usage-limits"
import { db } from "../../db.js"
import { env } from "../../env.js"
import { organizationFeatureEnabled } from "../../features.js"
import { automationAffectedRows } from "../../automations/update-result.js"
import { withPrimaryReads } from "../../read-routing.js"
import { sendEmail } from "../../utils/email/send-email.js"
import { emailDeliveryConfigured } from "../ledger.js"
import { formatExpiryLabel, LIFECYCLE_EMAIL_KINDS, normalizeEmailAddress, unsubscribeKindFor } from "../policy.js"
import { deliverLifecycleEmail } from "./deliver.js"
import type { LifecycleCampaign } from "./types.js"

const kind = LIFECYCLE_EMAIL_KINDS.gatewayLimitWarning
const topic = "usage_alerts" as const
const feature = "usageAlertEmails" as const
export const GATEWAY_LIMIT_WARNING_PERCENT = 80
export const GATEWAY_LIMIT_WARNING_LOOKBACK_MS = 24 * 60 * 60 * 1_000
// Keep the urgent bypass, but cap Gateway warnings across every provider and org.
// The ledger's unique key also enforces the slot across workers.
const throttleKind = "gateway_limit_warning_throttle"
const THROTTLE_MS = 2 * 24 * 60 * 60 * 1_000
const periodLabels: Record<GatewayUsageTimeframe, string> = { day: "daily", week: "weekly", month: "monthly" }
// Keep scanning past candidates that cannot deliver (e.g. feature off) on
// the next sweep rather than letting them occupy the front of every batch.
let cursor: { resetAt: Date; bucketId: string } | undefined

export function gatewayLimitWarningPercent(bucket: GatewayUsageBucket): number | null {
  if (bucket.allowanceMicroUsd <= 0 || gatewayBucketExhausted(bucket)) return null
  const percent = Number((BigInt(bucket.usedMicroUsd) * 100n) / BigInt(bucket.allowanceMicroUsd))
  return percent >= GATEWAY_LIMIT_WARNING_PERCENT ? percent : null
}

export const gatewayLimitWarningCampaign: LifecycleCampaign = {
  kind,
  topic,
  feature,
  async run({ now, budget }) {
    if (budget <= 0 || !env.gatewayEnabled || !emailDeliveryConfigured()) return 0

    // Logs only nominate active spenders (started_at is indexed). The limit
    // accounting buckets, not the request log amounts, determine actual spend.
    const recent = db.selectDistinct({ orgId: Log.organization_id, memberId: Log.org_membership_id })
      .from(Log)
      .where(and(
        eq(Log.route, "org_provider"),
        gt(Log.cost_micro_usd, 0),
        gte(Log.started_at, new Date(now.getTime() - GATEWAY_LIMIT_WARNING_LOOKBACK_MS)),
        lte(Log.started_at, now),
      )).as("recent_gateway_spenders")

    const periods = gatewayUsageTimeframes.map(timeframe => ({ timeframe, ...gatewayUsagePeriod(timeframe, now) }))
    const periodStart = sql`case ${Bucket.timeframe} ${sql.join(periods.map(({ timeframe, start }) => sql`when ${timeframe} then ${start.toISOString()}`), sql` `)} end`
    // Use the limit scope so editing or replacing its policy mid-period does
    // not repeat a warning. Three <=64-char ids plus timeframe, start and
    // separators fit the ledger's 255 characters.
    const subjectKey = sql<string>`concat(${Bucket.organizationId}, ':', ${Bucket.providerScope}, ':', ${Bucket.timeframe}, ':', ${AuthUserTable.id}, ':', ${periodStart})`
    const throttleSlot = Math.floor(now.getTime() / THROTTLE_MS)
    const candidateLimit = budget * 4
    const rows = await db.$primary.select({
      userId: AuthUserTable.id,
      resetAt: Bucket.resetAt,
      organizationId: Bucket.organizationId,
      organizationName: OrganizationTable.name,
      memberId: Bucket.memberId,
      email: AuthUserTable.email,
      userCreatedAt: AuthUserTable.createdAt,
      bucketId: Bucket.id,
      subjectKey,
    })
      .from(recent)
      .innerJoin(Bucket, and(eq(Bucket.organizationId, recent.orgId), eq(Bucket.memberId, recent.memberId)))
      .innerJoin(MemberTable, and(eq(MemberTable.id, Bucket.memberId), eq(MemberTable.organizationId, Bucket.organizationId)))
      .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
      .innerJoin(OrganizationTable, eq(OrganizationTable.id, Bucket.organizationId))
      .where(and(
        cursor && or(
          gt(Bucket.resetAt, cursor.resetAt),
          and(eq(Bucket.resetAt, cursor.resetAt), gt(Bucket.id, cursor.bucketId)),
        ),
        isNull(MemberTable.removedAt),
        isNotNull(MemberTable.joinedAt),
        eq(MemberTable.isSetupAgent, false),
        eq(AuthUserTable.emailVerified, true),
        sql`lower(${AuthUserTable.email}) not like '%@example.com'`,
        or(...periods.map(({ timeframe, start }) => and(eq(Bucket.timeframe, timeframe), eq(Bucket.startAt, start)))),
        // A coarse filter only: a matching active policy *could* warn. Below,
        // getStatus applies the same winner selection and extensions as admission.
        sql`exists (${db.select({ one: sql`1` }).from(Policy)
          .innerJoin(Limit, and(eq(Limit.policyId, Policy.id), eq(Limit.timeframe, Bucket.timeframe)))
          .innerJoin(Assignment, and(eq(Assignment.policyId, Policy.id), eq(Assignment.organizationId, Policy.organizationId)))
          .where(and(
            eq(Policy.organizationId, Bucket.organizationId),
            isNull(Policy.archivedAt),
            sql`coalesce(${Policy.inferenceProviderId}, '') = ${Bucket.providerScope}`,
            gt(Limit.costLimitMicroUsd, 0),
            sql`${Bucket.usedMicroUsd} * 100 >= ${Limit.costLimitMicroUsd} * ${GATEWAY_LIMIT_WARNING_PERCENT}`,
            sql`${Bucket.usedMicroUsd} < ${Limit.costLimitMicroUsd} + ${Bucket.extensionMicroUsd}`,
            or(eq(Assignment.organization, true), eq(Assignment.memberId, Bucket.memberId),
              sql`exists (${db.select({ one: sql`1` }).from(TeamMemberTable).where(and(
                eq(TeamMemberTable.teamId, Assignment.teamId),
                eq(TeamMemberTable.orgMembershipId, Bucket.memberId),
              ))})`),
          ))})`,
        notExists(db.select({ one: sql`1` }).from(Ledger).where(or(
          and(eq(Ledger.kind, kind), eq(Ledger.subjectKey, subjectKey)),
          and(eq(Ledger.kind, throttleKind), eq(Ledger.subjectKey, sql`concat(${AuthUserTable.id}, ':', ${throttleSlot})`)),
        ))),
        notExists(db.select({ one: sql`1` }).from(Ledger).where(and(
          inArray(Ledger.kind, [LIFECYCLE_EMAIL_KINDS.unsubscribe, unsubscribeKindFor(topic)]),
          eq(Ledger.subjectKey, sql`lower(trim(${AuthUserTable.email}))`),
        ))),
      ))
      .orderBy(Bucket.resetAt, Bucket.id)
      .limit(candidateLimit)

    const limits = createGatewayUsageLimits(db, () => now)
    const statusByMember = new Map<string, Awaited<ReturnType<typeof limits.getStatus>> | null>()
    const usageLink = new URL("/dashboard/my-usage", env.betterAuthUrl).href
    let sent = 0
    let examined = 0
    for (const row of rows) {
      examined += 1
      cursor = { resetAt: row.resetAt, bucketId: row.bucketId }
      if (!(await organizationFeatureEnabled(row.organizationId, feature))) continue
      let status = statusByMember.get(row.memberId)
      if (status === undefined) {
        try {
          status = await withPrimaryReads(() => limits.getStatus({ organizationId: row.organizationId, memberId: row.memberId }))
        } catch (error) {
          // The member may have left since the candidate query.
          if (!(error instanceof GatewayUsageError) || error.code !== "member_not_found") throw error
          status = null
        }
        statusByMember.set(row.memberId, status)
      }
      if (!status) continue
      const provider = status.providers?.find(entry => entry.buckets.some(bucket => bucket.id === row.bucketId))
      const bucket = (provider?.buckets ?? status.buckets).find(entry => entry.id === row.bucketId)
      if (!bucket) continue
      const percentUsed = gatewayLimitWarningPercent(bucket)
      if (percentUsed === null) continue

      const slot = await db.insert(Ledger).ignore().values({
        kind: throttleKind,
        subjectKey: `${row.userId}:${throttleSlot}`,
        recipient: normalizeEmailAddress(row.email),
        status: "recorded",
      })
      if (automationAffectedRows(slot) === 0) continue

      const outcome = await deliverLifecycleEmail({
        kind, topic, feature, now,
        organizationId: row.organizationId,
        subjectKey: row.subjectKey,
        recipient: row.email,
        userCreatedAt: row.userCreatedAt,
        allowDuringOnboarding: true,
        bypassFrequencyCap: true,
        async send({ unsubscribeLink, headers }) {
          await sendEmail({
            to: row.email,
            template: "gatewayLimitWarning",
            props: {
              organizationName: row.organizationName,
              limitName: bucket.policyName,
              providerName: provider?.providerName,
              periodLabel: periodLabels[bucket.timeframe],
              percentUsed,
              hardLimit: bucket.hardLimit,
              used: formatGatewayMoney(bucket.usedMicroUsd),
              allowance: formatGatewayMoney(bucket.allowanceMicroUsd),
              resetsAtLabel: formatExpiryLabel(new Date(bucket.resetAt)),
              usageLink,
              unsubscribeLink,
            },
            headers,
          })
        },
      })
      if (outcome === "sent" && ++sent >= budget) break
    }
    if (examined === rows.length && rows.length < candidateLimit) cursor = undefined
    return sent
  },
}
