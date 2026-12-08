import { and, eq, gt, inArray, isNotNull, isNull, lte, notExists, sql } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, LifecycleEmailTable, MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { db } from "../../db.js"
import { env } from "../../env.js"
import { resolvePermissionsForMember } from "../../permissions/resolve.js"
import { withPrimaryReads } from "../../read-routing.js"
import { sendEmail } from "../../utils/email/send-email.js"
import { emailDeliveryConfigured } from "../ledger.js"
import { LIFECYCLE_EMAIL_KINDS, ONBOARDING_WINDOW_MS, unsubscribeKindFor } from "../policy.js"
import { deliverLifecycleEmail } from "./deliver.js"
import {
  featureRecapActiveOrgs,
  readAiGatewayRecap,
  readMcpGatewayRecap,
  type FeatureRecapMetric,
} from "./feature-recap-metrics.js"
import type { LifecycleCampaign } from "./types.js"

const RECAP_FEATURES = {
  ai_gateway: { name: "AI Gateway", docsUrl: "https://openworklabs.com/docs/ai-gateway/overview", permission: "gateway_usage.view" },
  mcp_gateway: { name: "MCP Gateway", docsUrl: "https://openworklabs.com/docs/cloud/share-with-your-team/connectors", permission: "usage_analytics.view" },
} as const satisfies Record<FeatureRecapMetric, { name: string; docsUrl: `https://openworklabs.com/docs/${string}`; permission: string }>

export type FeatureRecapDefinition = {
  slug: string
  metric: FeatureRecapMetric
  /** A plain, verified description of the change; never a pricing promise or subject line. */
  whatChanges: string
}

const DEPLOYMENT_RECAP_QUEUE: readonly FeatureRecapDefinition[] = []

const kind = LIFECYCLE_EMAIL_KINDS.featureRecap
const topic = "product_updates" as const
const feature = "featureRecapEmails" as const
const DAY_MS = 86_400_000

function firstRecapUtcDay(now: Date) {
  return new Date((Math.floor(now.getTime() / DAY_MS) - 29) * DAY_MS)
}

export function createFeatureRecapCampaign(recaps: readonly FeatureRecapDefinition[]): LifecycleCampaign {
  const cursors = new Map<string, typeof MemberTable.$inferSelect.id>()
  const slugs = new Set<string>()
  for (const recap of recaps) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(recap.slug) || recap.slug.length > 80 || slugs.has(recap.slug)) {
      throw new Error(`Invalid or duplicate feature recap slug: ${recap.slug}`)
    }
    if (!recap.whatChanges.trim() || recap.whatChanges.length > 300) throw new Error(`Invalid copy for feature recap: ${recap.slug}`)
    slugs.add(recap.slug)
  }
  return {
    kind,
    topic,
    feature,
    async run({ now, budget }) {
      if (budget <= 0 || !recaps.length || !emailDeliveryConfigured()) return 0

      const since = firstRecapUtcDay(now)
      const signedUpBy = new Date(now.getTime() - ONBOARDING_WINDOW_MS)
      let sent = 0
      for (const recap of recaps) {
        if (recap.metric === "ai_gateway" && !env.gatewayEnabled) continue
        const definition = RECAP_FEATURES[recap.metric]
        const subjectPrefix = `${recap.slug}:`
        const afterMember = cursors.get(recap.slug)
        const pageSize = (budget - sent) * 4
        const orgs = featureRecapActiveOrgs(recap.metric, since, now).as("feature_recap_orgs")
        const rows = await db.$primary.select({
          memberId: MemberTable.id,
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
            isNotNull(MemberTable.joinedAt),
            eq(MemberTable.isSetupAgent, false),
            afterMember ? gt(MemberTable.id, afterMember) : undefined,
            sql`${MemberTable.role} regexp '(^|,)[[:space:]]*(owner|admin|super-admin)[[:space:]]*(,|$)'`,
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
          .orderBy(MemberTable.id)
          .limit(pageSize)

        const readRecap = recap.metric === "ai_gateway" ? readAiGatewayRecap : readMcpGatewayRecap
        const statsByOrg = new Map<string, Awaited<ReturnType<typeof readRecap>>>()
        const sentUsers = new Set<string>()
        for (const row of rows) {
          cursors.set(recap.slug, row.memberId)
          if (sentUsers.has(row.userId)) continue
          const permissions = await withPrimaryReads(() => resolvePermissionsForMember(row))
          if (!permissions.has(definition.permission)) continue
          if (!statsByOrg.has(row.organizationId)) {
            statsByOrg.set(row.organizationId, await withPrimaryReads(() => readRecap(row.organizationId, since, now)))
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
                  featureName: definition.name,
                  organizationName: row.organizationName,
                  whatChanges: recap.whatChanges,
                  docsUrl: definition.docsUrl,
                  stats,
                  unsubscribeLink,
                },
                headers,
              })
            },
          })
          if (outcome === "sent") {
            sentUsers.add(row.userId)
            if (++sent >= budget) {
              if (row === rows.at(-1) && rows.length < pageSize) cursors.delete(recap.slug)
              return sent
            }
          }
        }
        if (rows.length < pageSize) cursors.delete(recap.slug)
      }
      return sent
    },
  }
}

export const featureRecapCampaign = createFeatureRecapCampaign(DEPLOYMENT_RECAP_QUEUE)
