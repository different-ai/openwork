import { sql, type SQL } from "@openwork-ee/den-db/drizzle"
import { OAuthAccessTokenTable, OAuthRefreshTokenTable } from "@openwork-ee/den-db/schema"
import { DEN_MCP_FIRST_PARTY_CLIENT_ID } from "../auth.js"
import {
  LIFECYCLE_EMAIL_KINDS as KINDS,
  LIFECYCLE_EMAIL_TOPICS,
  unsubscribeKindFor,
} from "../lifecycle-emails/policy.js"
import { DEN_MCP_HEADLESS_RUN_CLIENT_ID } from "../mcp/headless-run-token.js"
import { DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE } from "../mcp/scopes.js"
import { DAY_MS, num } from "./definitions.js"
import { inList, TASK_EVENT, type Rows } from "./sql.js"

const CAMPAIGN_KINDS = Object.values(KINDS).filter((kind) => kind !== KINDS.unsubscribe)
const OPT_OUT_KINDS = [unsubscribeKindFor(), ...LIFECYCLE_EMAIL_TOPICS.map(unsubscribeKindFor)]
type OutcomeWindow = (timestamp: SQL) => SQL

function firstTask(inWindow: OutcomeWindow, from: SQL) {
  const task = sql`SELECT 1 FROM member m JOIN telemetry_event t ON t.member_id = m.id
    WHERE m.user_id = l.subject_key AND m.is_setup_agent = 0
      AND t.event_timestamp >= m.joined_at AND ${TASK_EVENT}`
  // The campaign sends only to users without a task. Also ignore a subsequent
  // task if one appeared before delivery (e.g. between selection and send).
  return sql`EXISTS (${task} AND ${inWindow(sql`t.event_timestamp`)})
    AND NOT EXISTS (${task} AND t.event_timestamp >= ${from} AND t.event_timestamp <= l.sent_at)`
}

function externalMcpAuthorization(
  table: typeof OAuthAccessTokenTable | typeof OAuthRefreshTokenTable,
  inWindow: OutcomeWindow,
) {
  const mcpScope = `(^|[[:space:]\"])(${DEN_MCP_READ_SCOPE}|${DEN_MCP_WRITE_SCOPE})([[:space:]\"]|$)`
  return sql`EXISTS (SELECT 1 FROM ${table}
    WHERE ${table.userId} = l.subject_key
      AND ${table.clientId} NOT IN (${DEN_MCP_FIRST_PARTY_CLIENT_ID}, ${DEN_MCP_HEADLESS_RUN_CLIENT_ID})
      AND ${table.scopes} REGEXP ${mcpScope}
      AND ${inWindow(sql`${table.createdAt}`)})`
}

function connected(inWindow: OutcomeWindow) {
  // Match the onboarding campaign's successful setup signals. Third-party
  // token issuance shows authorization, not that the client called a tool.
  return sql`EXISTS (
    SELECT 1 FROM member m JOIN external_mcp_connection c
      ON c.organization_id = m.organization_id AND c.created_by_org_membership_id = m.id
    WHERE m.user_id = l.subject_key AND m.is_setup_agent = 0 AND ${inWindow(sql`c.connected_at`)}
  ) OR EXISTS (
    SELECT 1 FROM member m JOIN connected_account a ON a.org_membership_id = m.id
    WHERE m.user_id = l.subject_key AND m.is_setup_agent = 0
      AND (a.access_token IS NOT NULL OR a.refresh_token IS NOT NULL) AND ${inWindow(sql`a.connected_at`)}
  ) OR ${externalMcpAuthorization(OAuthAccessTokenTable, inWindow)}
    OR ${externalMcpAuthorization(OAuthRefreshTokenTable, inWindow)}`
}

function grewTeam(inWindow: OutcomeWindow) {
  return sql`EXISTS (SELECT 1 FROM invitation i
    WHERE i.organization_id = l.subject_key AND ${inWindow(sql`i.created_at`)})
    OR EXISTS (
      SELECT 1 FROM member m
      WHERE m.organization_id = l.subject_key AND m.user_id IS NOT NULL AND m.is_setup_agent = 0
        AND ${inWindow(sql`m.joined_at`)}
        AND (m.removed_at IS NULL OR m.removed_at > m.joined_at)
        AND 1 = (
          SELECT COUNT(*) FROM member other
          WHERE other.organization_id = m.organization_id AND other.user_id <> m.user_id
            AND other.is_setup_agent = 0 AND other.joined_at <= m.joined_at
            AND (other.removed_at IS NULL OR other.removed_at > m.joined_at)
        )
    )`
}

function upgraded(inWindow: OutcomeWindow) {
  // Use first paid invoice evidence where available. Otherwise use the active
  // plan row's creation time, not a mutable update time (e.g. a renewal).
  return sql`EXISTS (
    SELECT 1 FROM org_subscriptions s
    LEFT JOIN free_auto_purchases p ON p.subscription_id = s.stripe_subscription_id
    WHERE s.organization_id = l.subject_key AND s.status = 'active' AND s.type IN ('seat', 'web', 'enterprise')
      AND ${inWindow(sql`COALESCE(p.paid_at, s.created_at)`)}
  )`
}

// All measurable campaigns use a stable user, organization, or bootstrap ID
// as their ledger subject. Match that ID to avoid ambiguous recipient/org joins.
const OUTCOMES = {
  [KINDS.onboardingFirstTask]: { event: "first_task", matches: firstTask },
  [KINDS.onboardingConnect]: { event: "app_connected_or_third_party_mcp_authorized", matches: connected },
  [KINDS.teamNudge]: { event: "invitation_created_or_second_member_joined", matches: grewTeam },
  [KINDS.onboardingUpgrade]: { event: "active_paid_plan", matches: upgraded },
  [KINDS.claimReminder]: {
    event: "workspace_claimed",
    matches: (inWindow: OutcomeWindow) => sql`EXISTS (SELECT 1 FROM workspace_bootstrap b
      WHERE b.id = l.subject_key AND ${inWindow(sql`b.claimed_at`)})`,
  },
} as const

export async function readLifecycleEmailReport(now: Date, rows: Rows) {
  const from = sql`FROM_UNIXTIME(${(now.getTime() - 30 * DAY_MS) / 1000})`
  const week = sql`FROM_UNIXTIME(${(now.getTime() - 7 * DAY_MS) / 1000})`
  const asOf = sql`FROM_UNIXTIME(${now.getTime() / 1000})`
  const inOutcomeWindow: OutcomeWindow = (time) => sql`${time} > l.sent_at
    AND ${time} <= l.sent_at + INTERVAL 7 DAY AND ${time} <= ${asOf}`
  const outcomes = sql.join(Object.entries(OUTCOMES).map(([kind, outcome]) =>
    sql`WHEN l.kind = ${kind} THEN (${outcome.matches(inOutcomeWindow, from)})`,
  ), sql` `)
  const in7d = sql`CASE WHEN l.status = 'sent' THEN l.sent_at ELSE l.created_at END >= ${week}`
  // Restrict the leading primary-key column to known kinds. The ledger has
  // no timestamp index; the per-recipient index is for single-address reads.
  const facts = await rows(sql`SELECT /*+ MAX_EXECUTION_TIME(14000) */ /*vt+ QUERY_TIMEOUT_MS=14000 */
      l.kind, l.status, ${in7d} AS in7d, COUNT(*) AS total,
      SUM(CASE WHEN l.status = 'sent' THEN CASE ${outcomes} ELSE 0 END ELSE 0 END) AS converted,
      SUM(l.status = 'sent' AND l.sent_at > ${week}) AS partial_window
    FROM lifecycle_email l
    WHERE (l.kind IN (${inList(CAMPAIGN_KINDS)}) AND (
      (l.status = 'sent' AND l.sent_at BETWEEN ${from} AND ${asOf})
      OR (l.status = 'failed' AND l.created_at BETWEEN ${from} AND ${asOf})
    )) OR (l.kind IN (${inList(OPT_OUT_KINDS)}) AND l.status = 'recorded'
      AND l.created_at BETWEEN ${from} AND ${asOf})
    GROUP BY l.kind, l.status, in7d`)

  const window = (days: number) => {
    const included = facts.filter((row) => days === 30 || num(row.in7d) === 1)
    const count = (kind: string, status: string) => included.filter((row) => row.kind === kind && row.status === status)
      .reduce((sum, row) => sum + num(row.total), 0)
    return {
      campaigns: CAMPAIGN_KINDS.map((kind) => {
        const sent = count(kind, "sent")
        const counts = { kind, sent, failed: count(kind, "failed") }
        if (!Object.hasOwn(OUTCOMES, kind)) return counts
        const { event } = OUTCOMES[kind as keyof typeof OUTCOMES]
        const sentRows = included.filter((row) => row.kind === kind && row.status === "sent")
        return {
          ...counts,
          outcome: {
            event,
            convertedWithin7d: sentRows.reduce((sum, row) => sum + num(row.converted), 0),
            awaitingFullWindow: sentRows.reduce((sum, row) => sum + num(row.partial_window), 0),
          },
        }
      }),
      optOuts: {
        all: count(unsubscribeKindFor(), "recorded"),
        byTopic: Object.fromEntries(LIFECYCLE_EMAIL_TOPICS.map((topic) => [topic, count(unsubscribeKindFor(topic), "recorded")])),
      },
    }
  }
  return {
    asOf: now.toISOString(),
    windows: { "7d": window(7), "30d": window(30) },
    notes: [
      "Windows are rolling. Sent uses sent_at; failed sends and opt-outs use created_at. Opt-outs count recorded rows by scope, not unique people across scopes.",
      "Converted counts sent emails with a matching product event after delivery and within 7 days, observed as of this report. AwaitingFullWindow counts all sends less than 7 days old, including any that already converted. These are observed outcomes, not proof the email caused them.",
      "Third-party MCP OAuth issuance measures authorization, not tool use. Active paid plans use first paid invoice evidence when recorded, otherwise subscription creation; historical activation and deleted connector records may be missed.",
    ],
  }
}
