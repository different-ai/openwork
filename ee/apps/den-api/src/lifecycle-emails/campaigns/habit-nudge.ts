import { and, asc, countDistinct, eq, gt, gte, inArray, isNotNull, isNull, lte, min, notExists, or, sql } from "@openwork-ee/den-db/drizzle"
import {
  AuthUserTable,
  ExternalMcpConnectionAccessGrantTable as Grant,
  ExternalMcpConnectionTable as Connection,
  LifecycleEmailTable,
  MemberTable,
  OrganizationTable,
  TELEMETRY_EVENT_PLATFORM_WINDOW_INDEX,
  TelemetryEventTable as Event,
  TelemetrySessionDimensionTable as Dimension,
} from "@openwork-ee/den-db/schema"
import { db } from "../../db.js"
import { ORGANIZATION_OWNER_ROLE } from "../../organization-role-hierarchy.js"
import { sendEmail } from "../../utils/email/send-email.js"
import { emailDeliveryConfigured } from "../ledger.js"
import { LIFECYCLE_EMAIL_KINDS, ONBOARDING_WINDOW_MS, unsubscribeKindFor } from "../policy.js"
import { deliverLifecycleEmail } from "./deliver.js"
import type { LifecycleCampaign } from "./types.js"

export const HABIT_NUDGE_TRIGGER = "duplicate_personal_connector"
export const HABIT_NUDGE_MIN_MEMBERS = 3
export const HABIT_NUDGE_LOOKBACK_DAYS = 3
const DAY_MS = 24 * 60 * 60 * 1000
const DOCS_URL = "https://openworklabs.com/docs/cloud/share-with-your-team/shared-mcp-connections#add-a-connector"
const kind = LIFECYCLE_EMAIL_KINDS.habitNudge
const topic = "onboarding" as const
const feature = "usageAlertEmails" as const

let afterCandidate: { ownerId: typeof MemberTable.$inferSelect.id; connectorId: typeof Connection.$inferSelect.id } | undefined

export const habitNudgeCampaign: LifecycleCampaign = {
  kind,
  topic,
  feature,
  async run({ now, budget }) {
    if (budget <= 0 || !emailDeliveryConfigured()) return 0
    const since = new Date(now.getTime() - HABIT_NUDGE_LOOKBACK_DAYS * DAY_MS)
    const onboardingCutoff = new Date(now.getTime() - ONBOARDING_WINDOW_MS)
    const memberCount = countDistinct(MemberTable.userId)
    const duplicates = db.$primary.select({
      organizationId: Connection.organizationId,
      connectorId: min(Connection.id).as("connector_id"),
      memberCount: memberCount.as("member_count"),
    })
      .from(Event, { forceIndex: TELEMETRY_EVENT_PLATFORM_WINDOW_INDEX })
      .innerJoin(Dimension, and(
        eq(Dimension.org_id, Event.org_id),
        eq(Dimension.source, Event.source),
        eq(Dimension.session_id, Event.session_id),
        eq(Dimension.dimension_type, "workbot"),
        eq(Dimension.dimension_value, "connection.connected"),
        sql`json_unquote(json_extract(${Dimension.metadata}, '$.app_id')) = 'external_mcp'`,
      ))
      .innerJoin(Connection, and(
        eq(Connection.organizationId, Event.org_id),
        eq(Connection.createdByOrgMembershipId, Event.member_id),
        sql`${Connection.id} = json_unquote(json_extract(${Dimension.metadata}, '$.connection_id'))`,
      ))
      .innerJoin(MemberTable, and(
        eq(MemberTable.id, Event.member_id),
        eq(MemberTable.organizationId, Event.org_id),
        isNotNull(MemberTable.userId),
        isNotNull(MemberTable.joinedAt),
        isNull(MemberTable.removedAt),
        eq(MemberTable.isSetupAgent, false),
      ))
      .where(and(
        gte(Event.event_timestamp, since),
        lte(Event.event_timestamp, now),
        eq(Event.event_type, "connection.connected"),
        eq(Event.source, "workbot"),
        eq(Event.success, true),
        gte(Connection.createdAt, since),
        lte(Connection.createdAt, Event.event_timestamp),
        eq(Connection.kind, "external_mcp"),
        eq(Connection.authType, "oauth"),
        eq(Connection.credentialMode, "per_member"),
        sql`exists (
          select 1 from ${Grant} as own
          where own.external_mcp_connection_id = ${Connection.id} and own.organization_id = ${Connection.organizationId}
            and own.org_membership_id = ${Connection.createdByOrgMembershipId} and own.source_key = 'direct'
        )`,
        sql`not exists (
          select 1 from ${Connection} as existing
          join ${Grant} as access_grant on access_grant.external_mcp_connection_id = existing.id
            and access_grant.organization_id = existing.organization_id
          where existing.organization_id = ${Connection.organizationId} and existing.kind = 'external_mcp'
            and binary existing.url = binary ${Connection.url}
            and (access_grant.org_wide = true or access_grant.team_id is not null
              or access_grant.org_membership_id <> existing.created_by_org_membership_id)
        )`,
      ))
      .groupBy(Connection.organizationId, sql`binary ${Connection.url}`)
      .having(gte(memberCount, HABIT_NUDGE_MIN_MEMBERS))
      .as("duplicate_connectors")

    const rows = await db.$primary.select({
      ownerId: MemberTable.id,
      userId: AuthUserTable.id,
      userCreatedAt: AuthUserTable.createdAt,
      email: AuthUserTable.email,
      organizationId: duplicates.organizationId,
      organizationName: OrganizationTable.name,
      connectorId: duplicates.connectorId,
      memberCount: duplicates.memberCount,
    })
      .from(duplicates)
      .innerJoin(OrganizationTable, eq(OrganizationTable.id, duplicates.organizationId))
      .innerJoin(MemberTable, and(
        eq(MemberTable.organizationId, duplicates.organizationId),
        sql`find_in_set(${ORGANIZATION_OWNER_ROLE}, replace(${MemberTable.role}, ' ', '')) > 0`,
        isNotNull(MemberTable.joinedAt),
        isNull(MemberTable.removedAt),
        eq(MemberTable.isSetupAgent, false),
      ))
      .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
      .where(and(
        eq(AuthUserTable.emailVerified, true),
        sql`lower(${AuthUserTable.email}) not like '%@example.com'`,
        lte(AuthUserTable.createdAt, onboardingCutoff),
        notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
          eq(LifecycleEmailTable.kind, kind),
          eq(LifecycleEmailTable.subjectKey, sql`concat(${HABIT_NUDGE_TRIGGER}, ':', ${AuthUserTable.id})`),
        ))),
        notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
          inArray(LifecycleEmailTable.kind, [LIFECYCLE_EMAIL_KINDS.unsubscribe, unsubscribeKindFor(topic)]),
          eq(LifecycleEmailTable.subjectKey, sql`lower(trim(${AuthUserTable.email}))`),
        ))),
        afterCandidate && or(
          gt(MemberTable.id, afterCandidate.ownerId),
          and(eq(MemberTable.id, afterCandidate.ownerId), gt(duplicates.connectorId, afterCandidate.connectorId)),
        ),
      ))
      .orderBy(asc(MemberTable.id), asc(duplicates.connectorId))
      .limit(budget)

    const last = rows.at(-1)
    afterCandidate = rows.length === budget && last?.connectorId
      ? { ownerId: last.ownerId, connectorId: last.connectorId }
      : undefined
    let sent = 0
    for (const row of rows) {
      const outcome = await deliverLifecycleEmail({
        kind,
        topic,
        feature,
        organizationId: row.organizationId,
        subjectKey: `${HABIT_NUDGE_TRIGGER}:${row.userId}`,
        recipient: row.email,
        userCreatedAt: row.userCreatedAt,
        now,
        send: ({ unsubscribeLink, headers }) => sendEmail({
          to: row.email,
          template: "habitNudge",
          props: {
            trigger: HABIT_NUDGE_TRIGGER,
            organizationName: row.organizationName,
            memberCount: row.memberCount,
            lookbackDays: HABIT_NUDGE_LOOKBACK_DAYS,
            docsLink: DOCS_URL,
            unsubscribeLink,
          },
          headers,
        }),
      })
      if (outcome === "sent" && ++sent >= budget) break
    }
    return sent
  },
}
