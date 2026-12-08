import { and, asc, eq, gt, gte, inArray, lte, notExists, or, sql } from "@openwork-ee/den-db/drizzle"
import {
  AuthUserTable,
  ConnectedAccountTable,
  ExternalMcpConnectionTable,
  LifecycleEmailTable,
  MemberTable,
  OAuthAccessTokenTable,
  OAuthRefreshTokenTable,
  TelemetryEventTable,
} from "@openwork-ee/den-db/schema"
import { TASK_EVENT } from "../../admin-metrics/sql.js"
import { DEN_MCP_FIRST_PARTY_CLIENT_ID } from "../../auth.js"
import { db } from "../../db.js"
import { env } from "../../env.js"
import { DEN_MCP_HEADLESS_RUN_CLIENT_ID } from "../../mcp/headless-run-token.js"
import { DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE } from "../../mcp/scopes.js"
import { sendEmail } from "../../utils/email/send-email.js"
import { WORKBOT_OAUTH_CLIENT_ID } from "../../workbot/config.js"
import { emailDeliveryConfigured } from "../ledger.js"
import { LIFECYCLE_EMAIL_KINDS, unsubscribeKindFor } from "../policy.js"
import { deliverLifecycleEmail } from "./deliver.js"
import { notInManagedOnboarding } from "./onboarding-first-task.js"
import type { LifecycleCampaign } from "./types.js"

export const ONBOARDING_CONNECT_TASK_DELAY_MS = 24 * 60 * 60 * 1000
export const ONBOARDING_CONNECT_MAX_SIGNUP_AGE_MS = 30 * ONBOARDING_CONNECT_TASK_DELAY_MS

const kind = LIFECYCLE_EMAIL_KINDS.onboardingConnect
const topic = "onboarding" as const
const feature = "onboardingEmails" as const
const MCP_DOCS_URL = "https://openworklabs.com/docs/start-here/connect-openwork-mcp"
const DEFAULT_MCP_URL = "https://api.openworklabs.com/mcp/agent"

// Token issuance shows a third-party client completed MCP OAuth setup. Den's
// request and connector-usage telemetry doesn't identify third-party clients.
function noExternalMcpToken(table: typeof OAuthAccessTokenTable | typeof OAuthRefreshTokenTable) {
  const mcpScope = `(^|[[:space:]"])(${DEN_MCP_READ_SCOPE}|${DEN_MCP_WRITE_SCOPE})([[:space:]"]|$)`
  return notExists(db.select({ one: sql`1` }).from(table).where(and(
    eq(table.userId, AuthUserTable.id),
    sql`${table.clientId} not in (${DEN_MCP_FIRST_PARTY_CLIENT_ID}, ${DEN_MCP_HEADLESS_RUN_CLIENT_ID}, ${WORKBOT_OAUTH_CLIENT_ID})`,
    sql`${table.scopes} regexp ${mcpScope}`,
  )))
}

// Advance past flag-off and frequency-capped candidates so they cannot block
// everyone after them. Revisit the start of the indexed window after the last page.
let afterUser: { userId: typeof AuthUserTable.$inferSelect.id; userCreatedAt: Date } | undefined

export const onboardingConnectCampaign: LifecycleCampaign = {
  kind,
  topic,
  feature,
  async run({ now, budget }) {
    if (budget <= 0 || env.features.deployment !== "cloud" || !emailDeliveryConfigured()) return 0
    const taskCutoff = new Date(now.getTime() - ONBOARDING_CONNECT_TASK_DELAY_MS)
    const rows = await db.$primary
      .select({
        userId: AuthUserTable.id,
        email: AuthUserTable.email,
        userCreatedAt: AuthUserTable.createdAt,
        organizationId: MemberTable.organizationId,
      })
      .from(AuthUserTable)
      .innerJoin(MemberTable, sql`${MemberTable.id} = (
        select m.id from ${MemberTable} as m
        where m.user_id = ${AuthUserTable.id} and m.removed_at is null
          and m.is_setup_agent = false and m.joined_at is not null
        order by m.created_at, m.id limit 1
      )`)
      .where(and(
        gte(AuthUserTable.createdAt, new Date(now.getTime() - ONBOARDING_CONNECT_MAX_SIGNUP_AGE_MS)),
        lte(AuthUserTable.createdAt, now),
        eq(AuthUserTable.emailVerified, true),
        sql`lower(trim(${AuthUserTable.email})) not like '%@example.com'`,
        notInManagedOnboarding(),
        afterUser && or(
          gt(AuthUserTable.createdAt, afterUser.userCreatedAt),
          and(eq(AuthUserTable.createdAt, afterUser.userCreatedAt), gt(AuthUserTable.id, afterUser.userId)),
        ),
        // Equivalent to first_task <= cutoff in admin-metrics/metrics.ts
        // (computeInvitations), across the person's active memberships.
        sql`exists (
          select 1 from ${MemberTable} as tm
          join ${TelemetryEventTable} as t on t.member_id = tm.id and t.org_id = tm.organization_id
          where tm.user_id = ${AuthUserTable.id} and tm.removed_at is null and tm.is_setup_agent = false
            and t.event_timestamp >= tm.joined_at
            and t.event_timestamp <= ${sql.param(taskCutoff, TelemetryEventTable.event_timestamp)} and ${TASK_EVENT}
        )`,
        // A successful shared connector setup records connected_at. A per-member
        // OAuth start can create a connected_account row before tokens exist.
        sql`not exists (
          select 1 from ${MemberTable} as cm
          join ${ExternalMcpConnectionTable} as c on c.organization_id = cm.organization_id
            and c.created_by_org_membership_id = cm.id
          where cm.user_id = ${AuthUserTable.id} and cm.joined_at is not null and cm.is_setup_agent = false
            and c.connected_at is not null
        )`,
        sql`not exists (
          select 1 from ${MemberTable} as am
          join ${ConnectedAccountTable} as a on a.org_membership_id = am.id and a.organization_id = am.organization_id
          where am.user_id = ${AuthUserTable.id} and am.joined_at is not null and am.is_setup_agent = false
            and (a.access_token <> '' or a.refresh_token <> '')
        )`,
        noExternalMcpToken(OAuthAccessTokenTable),
        noExternalMcpToken(OAuthRefreshTokenTable),
        // If a later step won the window, do not go backwards in this workspace.
        notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
          inArray(LifecycleEmailTable.kind, [LIFECYCLE_EMAIL_KINDS.teamNudge, LIFECYCLE_EMAIL_KINDS.onboardingUpgrade]),
          eq(LifecycleEmailTable.subjectKey, MemberTable.organizationId),
          eq(LifecycleEmailTable.recipient, sql`lower(trim(${AuthUserTable.email}))`),
          inArray(LifecycleEmailTable.status, ["sent", "sending"]),
        ))),
        notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
          eq(LifecycleEmailTable.kind, kind),
          eq(LifecycleEmailTable.subjectKey, AuthUserTable.id),
        ))),
        notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
          inArray(LifecycleEmailTable.kind, [LIFECYCLE_EMAIL_KINDS.unsubscribe, unsubscribeKindFor(topic)]),
          eq(LifecycleEmailTable.subjectKey, sql`lower(trim(${AuthUserTable.email}))`),
        ))),
      ))
      .orderBy(asc(AuthUserTable.createdAt), asc(AuthUserTable.id))
      .limit(budget)
    afterUser = rows.length === budget ? rows.at(-1) : undefined

    const mcpUrl = env.apiPublicUrl ? `${env.apiPublicUrl}/mcp/agent` : DEFAULT_MCP_URL
    let sent = 0
    for (const row of rows) {
      const connectLink = new URL("/dashboard/library", env.betterAuthUrl)
      connectLink.searchParams.set("show", "connectors")
      connectLink.searchParams.set("workbotOrganizationId", row.organizationId)
      const outcome = await deliverLifecycleEmail({
        kind,
        topic,
        feature,
        organizationId: row.organizationId,
        subjectKey: row.userId,
        recipient: row.email,
        userCreatedAt: row.userCreatedAt,
        now,
        send: ({ unsubscribeLink, headers }) => sendEmail({
          to: row.email,
          template: "onboardingConnect",
          props: { connectLink: connectLink.href, mcpUrl, mcpDocsLink: MCP_DOCS_URL, unsubscribeLink },
          headers,
        }),
      })
      if (outcome === "sent" && ++sent >= budget) break
    }
    return sent
  },
}
