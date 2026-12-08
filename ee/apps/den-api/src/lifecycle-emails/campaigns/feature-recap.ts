import { and, eq, inArray, isNull, lte, notExists, sql } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, LifecycleEmailTable, MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { db } from "../../db.js"
import { sendEmail } from "../../utils/email/send-email.js"
import { LIFECYCLE_EMAIL_KINDS, ONBOARDING_WINDOW_MS, unsubscribeKindFor } from "../policy.js"
import { deliverLifecycleEmail } from "./deliver.js"
import {
  featureRecapActiveOrgs,
  readAiGatewayRecap,
  readMcpGatewayRecap,
  type FeatureRecapMetric,
} from "./feature-recap-metrics.js"
import type { LifecycleCampaign } from "./types.js"

export type FeatureRecapDefinition = {
  slug: string
  featureName: string
  subject: string
  whatChanges: string
  docsUrl: `https://openworklabs.com/docs/${string}`
  metric: FeatureRecapMetric
}

const DEPLOYMENT_RECAP_QUEUE: readonly FeatureRecapDefinition[] = []

const kind = LIFECYCLE_EMAIL_KINDS.featureRecap
const topic = "product_updates" as const
const feature = "featureRecapEmails" as const
const DAY_MS = 86_400_000
const ROTATE_CANDIDATES_EVERY_MS = 15 * 60_000

function firstRecapUtcDay(now: Date) {
  return new Date((Math.floor(now.getTime() / DAY_MS) - 29) * DAY_MS)
}

export function createFeatureRecapCampaign(recaps: readonly FeatureRecapDefinition[]): LifecycleCampaign {
  return {
    kind,
    topic,
    feature,
    async run({ now, budget }) {
      if (budget <= 0 || !recaps.length) return 0

      const since = firstRecapUtcDay(now)
      const signedUpBy = new Date(now.getTime() - ONBOARDING_WINDOW_MS)
      const candidateRotation = String(Math.floor(now.getTime() / ROTATE_CANDIDATES_EVERY_MS))
      let sent = 0
      for (const recap of recaps) {
        const subjectPrefix = `${recap.slug}:`
        const orgs = featureRecapActiveOrgs(recap.metric, since, now).as("feature_recap_orgs")
        const rows = await db.select({
          organizationId: MemberTable.organizationId,
          organizationName: OrganizationTable.name,
          userId: AuthUserTable.id,
          email: AuthUserTable.email,
          userCreatedAt: AuthUserTable.createdAt,
        }).from(orgs)
          .innerJoin(OrganizationTable, eq(OrganizationTable.id, orgs.organizationId))
          .innerJoin(MemberTable, eq(MemberTable.organizationId, orgs.organizationId))
          .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
          .where(and(
            isNull(MemberTable.removedAt),
            eq(MemberTable.isSetupAgent, false),
            sql`(find_in_set('owner', ${MemberTable.role}) > 0 or find_in_set('admin', ${MemberTable.role}) > 0)`,
            eq(AuthUserTable.emailVerified, true),
            lte(AuthUserTable.createdAt, signedUpBy),
            sql`lower(${AuthUserTable.email}) not like '%@example.com'`,
            notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
              eq(LifecycleEmailTable.kind, kind),
              eq(LifecycleEmailTable.subjectKey, sql`concat(${subjectPrefix}, ${AuthUserTable.id})`),
            ))),
            notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
              inArray(LifecycleEmailTable.kind, [LIFECYCLE_EMAIL_KINDS.unsubscribe, unsubscribeKindFor(topic)]),
              eq(LifecycleEmailTable.subjectKey, sql`lower(${AuthUserTable.email})`),
            ))),
          ))
          .orderBy(sql`crc32(concat(${candidateRotation}, ':', ${MemberTable.id}))`, MemberTable.id)
          .limit((budget - sent) * 4)

        const readRecap = recap.metric === "ai_gateway" ? readAiGatewayRecap : readMcpGatewayRecap
        const statsByOrg = new Map<string, Awaited<ReturnType<typeof readRecap>>>()
        const sentUsers = new Set<string>()
        for (const row of rows) {
          if (sentUsers.has(row.userId)) continue
          if (!statsByOrg.has(row.organizationId)) {
            statsByOrg.set(row.organizationId, await readRecap(row.organizationId, since, now))
          }
          const stats = statsByOrg.get(row.organizationId)
          if (!stats) continue
          const outcome = await deliverLifecycleEmail({
            kind, topic, feature, now,
            subjectKey: `${subjectPrefix}${row.userId}`,
            organizationId: row.organizationId,
            recipient: row.email,
            userCreatedAt: row.userCreatedAt,
            async send({ unsubscribeLink, headers }) {
              await sendEmail({
                to: row.email,
                template: "featureRecap",
                props: {
                  featureName: recap.featureName,
                  organizationName: row.organizationName,
                  subject: recap.subject,
                  whatChanges: recap.whatChanges,
                  docsUrl: recap.docsUrl,
                  stats,
                  unsubscribeLink,
                },
                headers,
              })
            },
          })
          if (outcome === "sent") {
            sentUsers.add(row.userId)
            if (++sent >= budget) return sent
          }
        }
      }
      return sent
    },
  }
}

export const featureRecapCampaign = createFeatureRecapCampaign(DEPLOYMENT_RECAP_QUEUE)
