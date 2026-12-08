import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, notExists, sql } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, InferenceFreeUsageBucketTable as Bucket, InferenceFreeUsageTable as Usage, LifecycleEmailTable, MemberTable } from "@openwork-ee/den-db/schema"
import { featureAvailableOn } from "@openwork/features"
import { freeInferenceWindow, INFERENCE_USAGE_CONVERSION_FACTOR } from "@openwork/types/den/inference"
import { db } from "../../db.js"
import { env } from "../../env.js"
import { organizationFeatureEnabled } from "../../features.js"
import { getMemberInferenceAccess } from "../../inference.js"
import { withPrimaryReads } from "../../read-routing.js"
import { sendEmail } from "../../utils/email/send-email.js"
import { emailDeliveryConfigured } from "../ledger.js"
import { formatExpiryLabel, LIFECYCLE_EMAIL_KINDS, unsubscribeKindFor } from "../policy.js"
import { deliverLifecycleEmail } from "./deliver.js"
import type { LifecycleCampaign } from "./types.js"

const kind = LIFECYCLE_EMAIL_KINDS.autoAllowanceWarning
const topic = "usage_alerts" as const
const feature = "usageAlertEmails" as const
const MIN_PERCENT = 80

export function autoAllowanceWarningSubjectKey(userId: string, periodStart: Date): string {
  return `${userId}:${periodStart.getTime()}`
}

export function autoAllowanceWarningPercent(used: number, limit: number): number | null {
  if (!Number.isSafeInteger(used) || !Number.isSafeInteger(limit) || limit <= 0 || used < 0 || used >= limit) return null
  const percent = Math.floor(used * 100 / limit)
  return percent >= MIN_PERCENT ? percent : null
}

// Continue past a full page of skipped candidates next time, then cycle back so
// new usage and policy changes behind the cursor can still be picked up.
let cursor: { periodStart: number; memberId: typeof MemberTable.$inferSelect.id } | undefined

export const autoAllowanceWarningCampaign: LifecycleCampaign = {
  kind,
  topic,
  feature,
  async run({ now, budget }) {
    const config = env.inferenceFree
    if (budget <= 0 || !config.enabled || !config.weeklyLimitAmount || !emailDeliveryConfigured() || !featureAvailableOn(feature, env.features.deployment)) return 0

    const window = freeInferenceWindow(now)
    const periodStart = window.start.getTime()
    const after = cursor?.periodStart === periodStart ? cursor.memberId : undefined
    const pageSize = budget * 4
    // Only signed-in Auto receipts in the indexed current week can lead to a
    // candidate. Their hashes locate person-wide buckets; their memberships
    // identify the actual workspaces in which the person used Auto.
    const active = db.selectDistinct({ memberId: Usage.org_membership_id, organizationId: Usage.organization_id })
      .from(Usage)
      .innerJoin(Bucket, and(eq(Bucket.identity_hash, Usage.principal_hash), eq(Bucket.window_start_at, window.start)))
      .where(and(
        gte(Usage.created_at, window.start),
        lte(Usage.created_at, now),
        gte(Bucket.used_amount, Math.ceil(config.weeklyLimitAmount * MIN_PERCENT / 100)),
        lt(Bucket.used_amount, config.weeklyLimitAmount),
        after ? gt(Usage.org_membership_id, after) : undefined,
      )).as("active_auto_members")
    const rows = await db.$primary.select({
      userId: AuthUserTable.id,
      email: AuthUserTable.email,
      userCreatedAt: AuthUserTable.createdAt,
      memberId: MemberTable.id,
      organizationId: MemberTable.organizationId,
    }).from(active)
      .innerJoin(MemberTable, and(eq(MemberTable.id, active.memberId), eq(MemberTable.organizationId, active.organizationId)))
      .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
      .where(and(
        eq(AuthUserTable.emailVerified, true),
        sql`lower(${AuthUserTable.email}) not like '%@example.com'`,
        isNull(MemberTable.removedAt),
        isNotNull(MemberTable.joinedAt),
        eq(MemberTable.isSetupAgent, false),
        notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
          eq(LifecycleEmailTable.kind, kind),
          eq(LifecycleEmailTable.subjectKey, sql`concat(${AuthUserTable.id}, ':', ${periodStart})`),
        ))),
        notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
          inArray(LifecycleEmailTable.kind, [LIFECYCLE_EMAIL_KINDS.unsubscribe, unsubscribeKindFor(topic)]),
          eq(LifecycleEmailTable.subjectKey, sql`lower(${AuthUserTable.email})`),
        ))),
      ))
      .orderBy(asc(MemberTable.id))
      .limit(pageSize)

    let sent = 0
    const sentUsers = new Set<string>()
    for (const row of rows) {
      if (sentUsers.has(row.userId) || !(await organizationFeatureEnabled(row.organizationId, feature))) continue
      // Re-read the real personal balance and eligibility just before sending:
      // spend can change between candidate selection and delivery.
      const access = await withPrimaryReads(() => getMemberInferenceAccess(row))
      if (access.kind !== "free" || access.usedUsd === null || access.weeklyLimitUsd === null || access.resetsAt !== window.end.toISOString()) continue
      const used = Math.round(access.usedUsd * INFERENCE_USAGE_CONVERSION_FACTOR)
      const limit = Math.round(access.weeklyLimitUsd * INFERENCE_USAGE_CONVERSION_FACTOR)
      const percent = autoAllowanceWarningPercent(used, limit)
      if (percent === null) continue

      const outcome = await deliverLifecycleEmail({
        kind, topic, feature, now,
        subjectKey: autoAllowanceWarningSubjectKey(row.userId, window.start),
        recipient: row.email,
        organizationId: row.organizationId,
        userCreatedAt: row.userCreatedAt,
        allowDuringOnboarding: true,
        bypassFrequencyCap: true,
        async send({ unsubscribeLink, headers }) {
          await sendEmail({
            to: row.email,
            template: "autoAllowanceWarning",
            props: {
              percent,
              resetsAtLabel: formatExpiryLabel(window.end),
              usageLink: new URL("/dashboard/my-usage", env.betterAuthUrl).href,
              unsubscribeLink,
            },
            headers,
          })
        },
      })
      if (outcome === "sent") {
        sentUsers.add(row.userId)
        if (++sent >= budget) {
          cursor = row === rows.at(-1) && rows.length < pageSize ? undefined : { periodStart, memberId: row.memberId }
          return sent
        }
      }
    }

    const last = rows.at(-1)
    cursor = last && rows.length === pageSize ? { periodStart, memberId: last.memberId } : undefined
    return sent
  },
}
