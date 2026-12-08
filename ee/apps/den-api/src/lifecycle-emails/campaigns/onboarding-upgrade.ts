import { and, eq, gt, gte, inArray, isNull, lte, notExists, or, sql } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, LifecycleEmailTable, MemberTable, OrganizationTable, OrgSubscriptionTable, SandboxOrganizationTable, TelemetryEventTable } from "@openwork-ee/den-db/schema"
import { HUMAN_MEMBER, TASK_EVENT } from "../../admin-metrics/sql.js"
import { db } from "../../db.js"
import { env } from "../../env.js"
import { sendEmail } from "../../utils/email/send-email.js"
import { notUnsubscribed } from "../ledger.js"
import { LIFECYCLE_EMAIL_KINDS, normalizeEmailAddress, unsubscribeKindFor } from "../policy.js"
import { deliverLifecycleEmail } from "./deliver.js"
import type { LifecycleCampaign } from "./types.js"

const DAY_MS = 86_400_000
const KIND = LIFECYCLE_EMAIL_KINDS.onboardingUpgrade
const TOPIC = "onboarding"
const FEATURE = "onboardingEmails"

let lastScannedOrganization: { organizationCreatedAt: Date; organizationId: typeof OrganizationTable.$inferSelect.id } | undefined

export const onboardingUpgradeCampaign: LifecycleCampaign = {
  kind: KIND,
  topic: TOPIC,
  feature: FEATURE,
  async run({ now, budget }) {
    if (budget <= 0 || env.features.deployment !== "cloud") return 0
    const since = new Date(now.getTime() - 14 * DAY_MS)
    const taskUsers = sql<number>`(
      select count(*) from ${MemberTable} as m
      where m.organization_id = ${OrganizationTable.id} and ${HUMAN_MEMBER}
        and exists (
          select 1 from ${TelemetryEventTable} as t
          where t.org_id = m.organization_id and t.member_id = m.id
            and t.event_timestamp >= ${since} and t.event_timestamp <= ${now} and ${TASK_EVENT}
        )
    )`.mapWith(Number).as("task_users")
    const metadata = sql`case when json_valid(json_unquote(${OrganizationTable.metadata})) then json_unquote(${OrganizationTable.metadata}) end`
    const isFreePlan = sql`coalesce(json_unquote(json_extract(${metadata}, '$.plan.tier')), 'free') not in ('team', 'enterprise')`
    const rows = await db.select({
      organizationId: OrganizationTable.id,
      organizationCreatedAt: OrganizationTable.createdAt,
      organizationName: OrganizationTable.name,
      ownerEmail: AuthUserTable.email,
      taskUsers,
    }).from(OrganizationTable)
      .innerJoin(MemberTable, and(
        eq(MemberTable.organizationId, OrganizationTable.id),
        sql`find_in_set('owner', ${MemberTable.role}) > 0`,
        isNull(MemberTable.removedAt),
        eq(MemberTable.isSetupAgent, false),
      ))
      .innerJoin(AuthUserTable, and(eq(AuthUserTable.id, MemberTable.userId), eq(AuthUserTable.emailVerified, true)))
      .where(and(
        gte(OrganizationTable.createdAt, new Date(now.getTime() - 60 * DAY_MS)),
        lte(OrganizationTable.createdAt, new Date(now.getTime() - 7 * DAY_MS)),
        lastScannedOrganization && or(
          gt(OrganizationTable.createdAt, lastScannedOrganization.organizationCreatedAt),
          and(eq(OrganizationTable.createdAt, lastScannedOrganization.organizationCreatedAt), gt(OrganizationTable.id, lastScannedOrganization.organizationId)),
        ),
        isFreePlan,
        notExists(db.select({ one: sql`1` }).from(OrgSubscriptionTable).where(and(
          eq(OrgSubscriptionTable.organization_id, OrganizationTable.id),
          inArray(OrgSubscriptionTable.status, ["active", "trialing", "past_due"]),
        ))),
        notExists(db.select({ one: sql`1` }).from(SandboxOrganizationTable)
          .where(eq(SandboxOrganizationTable.organizationId, OrganizationTable.id))),
        notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
          eq(LifecycleEmailTable.kind, KIND),
          eq(LifecycleEmailTable.subjectKey, OrganizationTable.id),
        ))),
        notUnsubscribed(AuthUserTable.email),
        notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
          eq(LifecycleEmailTable.kind, unsubscribeKindFor(TOPIC)),
          eq(LifecycleEmailTable.subjectKey, sql`lower(${AuthUserTable.email})`),
        ))),
      ))
      .having(sql`task_users >= 2`)
      .orderBy(OrganizationTable.createdAt, OrganizationTable.id)
      .limit(budget)
    lastScannedOrganization = rows.length === budget ? rows.at(-1) : undefined

    let sent = 0
    for (const row of rows) {
      if (sent >= budget) break
      const recipient = normalizeEmailAddress(row.ownerEmail)
      const organizationBillingLink = new URL("/dashboard/billing", env.betterAuthUrl)
      organizationBillingLink.searchParams.set("workbotOrganizationId", row.organizationId)
      const outcome = await deliverLifecycleEmail({
        kind: KIND,
        subjectKey: row.organizationId,
        topic: TOPIC,
        recipient,
        organizationId: row.organizationId,
        feature: FEATURE,
        now,
        send: ({ unsubscribeLink, headers }) => sendEmail({
          to: recipient,
          template: "onboardingUpgrade",
          props: {
            organizationName: row.organizationName,
            taskUsers: row.taskUsers,
            billingLink: organizationBillingLink.toString(),
            unsubscribeLink,
          },
          headers,
        }),
      })
      if (outcome === "sent") sent += 1
    }
    return sent
  },
}
