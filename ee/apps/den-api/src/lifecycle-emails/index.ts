import { createHash, randomBytes } from "node:crypto"
import { and, eq, gte, inArray, isNotNull, isNull, lte, notExists, sql } from "@openwork-ee/den-db/drizzle"
import {
  AuthUserTable,
  InvitationTable,
  LifecycleEmailTable,
  MemberTable,
  OrganizationTable,
  TelemetryEventTable,
  WorkspaceBootstrapTable,
  WorkspaceClaimTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId } from "@openwork-ee/utils"
import { TASK_EVENT } from "../admin-metrics/sql.js"
import { db } from "../db.js"
import { env } from "../env.js"
import { appLogger } from "../observability/logger.js"
import { captureException } from "../observability/runtime.js"
import { claimUrl } from "../routes/bootstrap/index.js"
import { sendEmail } from "../utils/email/send-email.js"
import { runLifecycleCampaigns } from "./campaigns/index.js"
import {
  emailDeliveryConfigured,
  isLifecycleUnsubscribed,
  lifecycleUnsubscribeUrl,
  notUnsubscribed,
  recentlyEmailed,
  reserveLifecycleEmail,
  settleLifecycleEmail,
} from "./ledger.js"
import {
  CLAIM_REMINDER_MIN_AGE_MS,
  CLAIM_REMINDER_MIN_REMAINING_MS,
  formatExpiryLabel,
  isClaimReminderDue,
  LIFECYCLE_EMAIL_KINDS,
  normalizeEmailAddress,
  TEAM_NUDGE_MAX_AGE_MS,
  TEAM_NUDGE_MIN_AGE_MS,
  unsubscribeKindFor,
} from "./policy.js"

export {
  emailDeliveryConfigured,
  isLifecycleUnsubscribed,
  lifecycleUnsubscribeUrl,
  notUnsubscribed,
  recordLifecycleUnsubscribe,
  removeLifecycleUnsubscribe,
  reserveLifecycleEmail,
  settleLifecycleEmail,
} from "./ledger.js"

const logger = appLogger.child({ component: "lifecycle_emails" })
const BATCH_SIZE = 25
const DEFAULT_MCP_URL = "https://api.openworklabs.com/mcp/agent"
const MCP_DOCS_URL = "https://openworklabs.com/docs/start-here/connect-openwork-mcp"

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex")
}

function notYetSent(kind: string, subjectColumn: typeof WorkspaceBootstrapTable.id | typeof OrganizationTable.id) {
  return notExists(
    db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
      eq(LifecycleEmailTable.kind, kind),
      eq(LifecycleEmailTable.subjectKey, subjectColumn),
    )),
  )
}

async function sendClaimReminders(now: Date) {
  const kind = LIFECYCLE_EMAIL_KINDS.claimReminder
  const rows = await db
    .select({
      bootstrapId: WorkspaceBootstrapTable.id,
      organizationId: WorkspaceBootstrapTable.organizationId,
      organizationName: OrganizationTable.name,
      ownerEmail: WorkspaceBootstrapTable.ownerEmail,
      createdAt: WorkspaceBootstrapTable.createdAt,
      expiresAt: WorkspaceBootstrapTable.expiresAt,
    })
    .from(WorkspaceBootstrapTable)
    .innerJoin(OrganizationTable, eq(OrganizationTable.id, WorkspaceBootstrapTable.organizationId))
    .where(and(
      eq(WorkspaceBootstrapTable.status, "provisional"),
      isNull(WorkspaceBootstrapTable.claimedAt),
      isNotNull(WorkspaceBootstrapTable.ownerEmail),
      lte(WorkspaceBootstrapTable.createdAt, new Date(now.getTime() - CLAIM_REMINDER_MIN_AGE_MS)),
      gte(WorkspaceBootstrapTable.expiresAt, new Date(now.getTime() + CLAIM_REMINDER_MIN_REMAINING_MS)),
      notYetSent(kind, WorkspaceBootstrapTable.id),
      notUnsubscribed(WorkspaceBootstrapTable.ownerEmail),
    ))
    .limit(BATCH_SIZE)

  let sent = 0
  for (const row of rows) {
    const email = row.ownerEmail ? normalizeEmailAddress(row.ownerEmail) : ""
    if (!email || !isClaimReminderDue({ createdAt: row.createdAt, expiresAt: row.expiresAt, now })) continue
    if (!(await reserveLifecycleEmail(kind, row.bootstrapId, email))) continue

    try {
      const token = randomBytes(32).toString("base64url")
      await db.insert(WorkspaceClaimTable).values({
        id: createDenTypeId("workspaceClaim"),
        bootstrapId: row.bootstrapId,
        organizationId: row.organizationId,
        tokenHash: sha256(token),
        role: "owner",
        status: "pending",
        expiresAt: row.expiresAt,
      })
      await sendEmail({
        to: email,
        template: "claimReminder",
        props: {
          organizationName: row.organizationName,
          claimLink: claimUrl(token, { prefillEmail: email }),
          expiresAtLabel: formatExpiryLabel(row.expiresAt),
        },
      })
      await settleLifecycleEmail(kind, row.bootstrapId, { ok: true })
      sent += 1
    } catch (error) {
      await settleLifecycleEmail(kind, row.bootstrapId, { ok: false, error })
      logger.warn("claim reminder failed", { bootstrap_id: row.bootstrapId, error })
    }
  }
  return sent
}

export async function sendTeamNudges(now: Date) {
  const kind = LIFECYCLE_EMAIL_KINDS.teamNudge
  const topic = "onboarding"
  const rows = await db
    .select({
      organizationId: OrganizationTable.id,
      organizationName: OrganizationTable.name,
      ownerEmail: AuthUserTable.email,
    })
    .from(OrganizationTable)
    .innerJoin(MemberTable, and(
      eq(MemberTable.organizationId, OrganizationTable.id),
      sql`find_in_set('owner', ${MemberTable.role}) > 0`,
      isNull(MemberTable.removedAt),
      eq(MemberTable.isSetupAgent, false),
    ))
    .innerJoin(AuthUserTable, and(eq(AuthUserTable.id, MemberTable.userId), eq(AuthUserTable.emailVerified, true)))
    .where(and(
      gte(OrganizationTable.createdAt, new Date(now.getTime() - TEAM_NUDGE_MAX_AGE_MS)),
      lte(OrganizationTable.createdAt, new Date(now.getTime() - TEAM_NUDGE_MIN_AGE_MS)),
      notExists(db.select({ one: sql`1` }).from(WorkspaceBootstrapTable).where(and(
        eq(WorkspaceBootstrapTable.organizationId, OrganizationTable.id),
        eq(WorkspaceBootstrapTable.status, "provisional"),
      ))),
      sql`exists (
        select 1 from ${TelemetryEventTable} as t
        where t.member_id = ${MemberTable.id}
          and t.org_id = ${OrganizationTable.id}
          and t.event_timestamp >= ${MemberTable.joinedAt}
          and t.event_timestamp <= ${sql.param(now, TelemetryEventTable.event_timestamp)}
          and ${TASK_EVENT}
      )`,
      sql`not exists (
        select 1 from ${MemberTable} as m
        where m.organization_id = ${OrganizationTable.id} and m.id <> ${MemberTable.id}
          and m.removed_at is null and m.is_setup_agent = false and m.user_id is not null
      )`,
      notExists(db.select({ one: sql`1` }).from(InvitationTable).where(eq(InvitationTable.organizationId, OrganizationTable.id))),
      notYetSent(kind, OrganizationTable.id),
      notExists(db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
        inArray(LifecycleEmailTable.kind, [unsubscribeKindFor(), unsubscribeKindFor(topic)]),
        eq(LifecycleEmailTable.subjectKey, sql`lower(trim(${AuthUserTable.email}))`),
      ))),
    ))
    .limit(BATCH_SIZE)

  const mcpUrl = env.apiPublicUrl ? `${env.apiPublicUrl}/mcp/agent` : DEFAULT_MCP_URL
  let sent = 0
  for (const row of rows) {
    const email = normalizeEmailAddress(row.ownerEmail)
    if (!email || await isLifecycleUnsubscribed(email, topic) || await recentlyEmailed(email, now)) continue
    if (!(await reserveLifecycleEmail(kind, row.organizationId, email))) continue

    try {
      const unsubscribeLink = lifecycleUnsubscribeUrl(email, topic)
      await sendEmail({
        to: email,
        template: "teamNudge",
        props: {
          organizationName: row.organizationName,
          membersLink: `${env.betterAuthUrl}/dashboard/members`,
          mcpUrl,
          mcpDocsLink: MCP_DOCS_URL,
          unsubscribeLink,
        },
        headers: {
          "List-Unsubscribe": `<${unsubscribeLink}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      })
      await settleLifecycleEmail(kind, row.organizationId, { ok: true })
      sent += 1
    } catch (error) {
      await settleLifecycleEmail(kind, row.organizationId, { ok: false, error })
      logger.warn("team nudge failed", { organization_id: row.organizationId, error })
    }
  }
  return sent
}

export async function runLifecycleEmailsOnce(now = new Date()) {
  const claimReminders = await sendClaimReminders(now)
  const teamNudges = await sendTeamNudges(now)
  const campaigns = await runLifecycleCampaigns(now)
  const campaignTotal = Object.values(campaigns).reduce((sum, count) => sum + count, 0)
  if (claimReminders || teamNudges || campaignTotal) {
    logger.info("lifecycle emails sent", { claim_reminders: claimReminders, team_nudges: teamNudges, ...campaigns })
  }
  return { claimReminders, teamNudges, campaigns }
}

export function startLifecycleEmailLoop(intervalMs = env.lifecycleEmails.intervalMs) {
  if (!env.lifecycleEmails.enabled || !Number.isFinite(intervalMs) || intervalMs <= 0) {
    return async () => undefined
  }
  if (!emailDeliveryConfigured()) {
    logger.warn("lifecycle emails enabled but email delivery is not configured; skipping")
    return async () => undefined
  }

  let running: Promise<void> | null = null
  const run = () => {
    if (running) return
    running = runLifecycleEmailsOnce()
      .then(() => undefined)
      .catch((error) => {
        logger.error("lifecycle email sweep failed", { error })
        captureException(error, { component: "lifecycle_emails" })
      })
      .finally(() => {
        running = null
      })
  }

  const timer = setInterval(run, intervalMs)
  timer.unref()
  run()
  return async () => {
    clearInterval(timer)
    await running
  }
}
