import { and, eq, gte, inArray, isNotNull, isNull, ne } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, LifecycleEmailTable, MemberTable, OrganizationTable, SandboxOrganizationTable } from "@openwork-ee/den-db/schema"
import { db } from "../db.js"
import { env } from "../env.js"
import { organizationFeatureEnabled } from "../features.js"
import { appLogger } from "../observability/logger.js"
import { sendEmail } from "../utils/email/send-email.js"
import { emailDeliveryConfigured, lifecycleUnsubscribeUrl, notUnsubscribed, reserveLifecycleEmail, settleLifecycleEmail } from "./index.js"
import {
  isSandboxTrialEndedEmailDue,
  LIFECYCLE_EMAIL_KINDS,
  normalizeEmailAddress,
  SANDBOX_TRIAL_ENDED_MAX_AGE_MS,
  sandboxTrialEndedSubjectKey,
} from "./policy.js"

const logger = appLogger.child({ component: "lifecycle_emails" })
const BATCH_SIZE = 25

export async function sendSandboxTrialEndedEmails(now = new Date()) {
  if (!emailDeliveryConfigured()) return 0
  const kind = LIFECYCLE_EMAIL_KINDS.sandboxTrialEnded
  const sandboxes = await db
    .select({
      id: SandboxOrganizationTable.id,
      organizationId: SandboxOrganizationTable.organizationId,
      organizationName: OrganizationTable.name,
      createdByUserId: SandboxOrganizationTable.createdByUserId,
      expiresAt: SandboxOrganizationTable.expiresAt,
      closedAt: SandboxOrganizationTable.closedAt,
    })
    .from(SandboxOrganizationTable)
    .innerJoin(OrganizationTable, eq(OrganizationTable.id, SandboxOrganizationTable.organizationId))
    .where(and(
      gte(SandboxOrganizationTable.closedAt, new Date(now.getTime() - SANDBOX_TRIAL_ENDED_MAX_AGE_MS)),
      gte(SandboxOrganizationTable.closedAt, SandboxOrganizationTable.expiresAt),
    ))

  let sent = 0
  for (const sandbox of sandboxes) {
    const closedAt = sandbox.closedAt
    if (sent >= BATCH_SIZE) break
    if (!closedAt || !isSandboxTrialEndedEmailDue({ expiresAt: sandbox.expiresAt, closedAt, now })) continue
    if (!(await organizationFeatureEnabled(sandbox.organizationId, "endedSandboxNotice"))) continue

    const members = await db
      .select({ userId: AuthUserTable.id, email: AuthUserTable.email })
      .from(MemberTable)
      .innerJoin(AuthUserTable, and(eq(AuthUserTable.id, MemberTable.userId), eq(AuthUserTable.emailVerified, true)))
      .where(and(
        eq(MemberTable.organizationId, sandbox.organizationId),
        isNull(MemberTable.removedAt),
        isNotNull(MemberTable.joinedAt),
        eq(MemberTable.isSetupAgent, false),
        ne(MemberTable.userId, sandbox.createdByUserId),
        notUnsubscribed(AuthUserTable.email),
      ))
    if (members.length === 0) continue
    const keyFor = (userId: string) => sandboxTrialEndedSubjectKey({ sandboxId: sandbox.id, closedAt, userId })
    const handled = await db
      .select({ subjectKey: LifecycleEmailTable.subjectKey })
      .from(LifecycleEmailTable)
      .where(and(eq(LifecycleEmailTable.kind, kind), inArray(LifecycleEmailTable.subjectKey, members.map(member => keyFor(member.userId)))))
    const done = new Set(handled.map(row => row.subjectKey))

    for (const member of members) {
      if (sent >= BATCH_SIZE) break
      const email = normalizeEmailAddress(member.email)
      const subjectKey = keyFor(member.userId)
      if (!email || done.has(subjectKey)) continue
      if (!(await reserveLifecycleEmail(kind, subjectKey, email))) continue

      try {
        const unsubscribeLink = lifecycleUnsubscribeUrl(email)
        await sendEmail({
          to: email,
          template: "sandboxTrialEnded",
          props: {
            organizationName: sandbox.organizationName,
            bookingLink: env.sandbox.bookingUrl ?? undefined,
            unsubscribeLink,
          },
          headers: {
            "List-Unsubscribe": `<${unsubscribeLink}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        })
        await settleLifecycleEmail(kind, subjectKey, { ok: true })
        sent += 1
      } catch (error) {
        await settleLifecycleEmail(kind, subjectKey, { ok: false, error })
        logger.warn("sandbox trial ended email failed", { sandbox_id: sandbox.id, error })
      }
    }
  }
  return sent
}
