import { and, desc, eq, gte, inArray, lt, lte, notExists, or, sql, type SQL } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, ExternalIdentityTable, LifecycleEmailTable, MemberTable, OrganizationTable, OrgSubscriptionTable, RemoteDeviceTable, SandboxOrganizationTable, TelemetryEventTable } from "@openwork-ee/den-db/schema"
import { TASK_EVENT } from "../../admin-metrics/sql.js"
import { db } from "../../db.js"
import { env } from "../../env.js"
import { sendEmail } from "../../utils/email/send-email.js"
import { emailDeliveryConfigured } from "../ledger.js"
import { LIFECYCLE_EMAIL_KINDS, unsubscribeKindFor } from "../policy.js"
import { deliverLifecycleEmail } from "./deliver.js"
import type { LifecycleCampaign } from "./types.js"

export const ONBOARDING_FIRST_TASK_MIN_AGE_MS = 60 * 60 * 1000
// Leave time for the two-day frequency cap after a claim reminder.
export const ONBOARDING_FIRST_TASK_MAX_AGE_MS = 7 * 24 * ONBOARDING_FIRST_TASK_MIN_AGE_MS

export function storedPlanTier(metadata: typeof OrganizationTable.metadata | SQL) {
  return sql`json_unquote(json_extract(case when json_valid(json_unquote(${metadata})) then json_unquote(${metadata}) end, '$.plan.tier'))`
}

// Enterprise and identity-managed onboarding belongs to the workspace's admins.
// Check all current memberships; a personal workspace must not mask a managed one.
export function notInManagedOnboarding() {
  return sql`not exists (
    select 1 from ${MemberTable} as mm
    join ${OrganizationTable} as mo on mo.id = mm.organization_id
    where mm.user_id = ${AuthUserTable.id} and mm.removed_at is null
      and mm.is_setup_agent = false and mm.joined_at is not null
      and (
        ${storedPlanTier(sql`mo.metadata`)} = 'enterprise'
        or exists (select 1 from ${OrgSubscriptionTable} as ms where ms.organization_id = mo.id and ms.type = 'enterprise'
          and ms.status in ('active', 'trialing', 'past_due', 'unpaid', 'paused'))
        or exists (select 1 from ${ExternalIdentityTable} as mi where mi.organization_id = mo.id and mi.user_id = mm.user_id
          and mi.active = true and (mi.sso_provider_id is not null or mi.scim_provider_id is not null))
        or exists (select 1 from ${SandboxOrganizationTable} as sb where sb.organization_id = mo.id)
      )
  )`
}

let afterUser: { userId: typeof AuthUserTable.$inferSelect.id; userCreatedAt: Date } | undefined

const kind = LIFECYCLE_EMAIL_KINDS.onboardingFirstTask
const topic = "onboarding" as const
const feature = "onboardingEmails" as const

export const onboardingFirstTaskCampaign: LifecycleCampaign = {
  kind,
  topic,
  feature,
  async run({ now, budget }) {
    if (budget <= 0 || env.features.deployment !== "cloud" || !emailDeliveryConfigured()) return 0

    const rows = await db.$primary
      .select({
        userId: AuthUserTable.id,
        email: AuthUserTable.email,
        userCreatedAt: AuthUserTable.createdAt,
        organizationId: MemberTable.organizationId,
        // reportDesktopDevice records signed-in desktop presence. A web sign-in
        // or a VM in the computer inventory does not qualify.
        hasDesktop: sql<number>`exists (
          select 1 from ${MemberTable} as dm
          join ${RemoteDeviceTable} as d on d.organization_id = dm.organization_id and d.owner_member_id = dm.id
          where dm.user_id = ${AuthUserTable.id} and dm.is_setup_agent = false and dm.joined_at is not null
            and d.kind = 'desktop' and d.provider = 'openwork_desktop' and d.source = 'desktop_app'
        )`.mapWith(Number),
      })
      .from(AuthUserTable)
      .innerJoin(MemberTable, sql`${MemberTable.id} = (
        select m.id from ${MemberTable} as m
        where m.user_id = ${AuthUserTable.id} and m.removed_at is null and m.is_setup_agent = false and m.joined_at is not null
        order by m.created_at, m.id limit 1
      )`)
      .where(and(
        gte(AuthUserTable.createdAt, new Date(now.getTime() - ONBOARDING_FIRST_TASK_MAX_AGE_MS)),
        lte(AuthUserTable.createdAt, new Date(now.getTime() - ONBOARDING_FIRST_TASK_MIN_AGE_MS)),
        eq(AuthUserTable.emailVerified, true),
        sql`lower(trim(${AuthUserTable.email})) not like '%@example.com'`,
        notInManagedOnboarding(),
        afterUser && or(
          lt(AuthUserTable.createdAt, afterUser.userCreatedAt),
          and(eq(AuthUserTable.createdAt, afterUser.userCreatedAt), lt(AuthUserTable.id, afterUser.userId)),
        ),
        // Same first_task condition as admin-metrics/metrics.ts (computeInvitations),
        // across the person's memberships, not just the org that controls the flag.
        sql`not exists (
          select 1 from ${MemberTable} as tm
          join ${TelemetryEventTable} as t on t.member_id = tm.id and t.org_id = tm.organization_id
            and t.event_timestamp >= tm.joined_at and t.event_timestamp <= ${sql.param(now, TelemetryEventTable.event_timestamp)}
          where tm.user_id = ${AuthUserTable.id} and tm.is_setup_agent = false and ${TASK_EVENT}
        )`,
        notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
          eq(LifecycleEmailTable.kind, kind),
          eq(LifecycleEmailTable.subjectKey, AuthUserTable.id),
        ))),
        notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
          inArray(LifecycleEmailTable.kind, [LIFECYCLE_EMAIL_KINDS.unsubscribe, unsubscribeKindFor(topic)]),
          eq(LifecycleEmailTable.subjectKey, sql`lower(trim(${AuthUserTable.email}))`),
        ))),
      ))
      .orderBy(desc(AuthUserTable.createdAt), desc(AuthUserTable.id))
      .limit(budget)
    afterUser = rows.length === budget ? rows.at(-1) : undefined

    let sent = 0
    for (const row of rows) {
      const outcome = await deliverLifecycleEmail({
        kind,
        topic,
        feature,
        organizationId: row.organizationId,
        subjectKey: row.userId,
        recipient: row.email,
        userCreatedAt: row.userCreatedAt,
        now,
        async send({ unsubscribeLink, headers }) {
          await sendEmail({
            to: row.email,
            template: "onboardingFirstTask",
            props: {
              unsubscribeLink,
              ...(row.hasDesktop ? { openLink: new URL("/dashboard", env.betterAuthUrl).href } : {}),
            },
            headers,
          })
        },
      })
      if (outcome === "sent" && ++sent >= budget) break
    }
    return sent
  },
}
