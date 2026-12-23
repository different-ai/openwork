import { randomBytes } from "node:crypto"
import { and, eq, isNotNull } from "@openwork-ee/den-db/drizzle"
import { AuthAccountTable, MemberTable } from "@openwork-ee/den-db/schema"
import { resolveEmailTransport } from "@openwork/email/transport"
import { db } from "./db.js"
import { env } from "./env.js"
import { isPlatformAdminUserId } from "./middleware/admin.js"
import { roleIncludesOwner } from "./organization-member-guards.js"
import { getSingletonOrganization, getSingletonSsoStatus } from "./orgs.js"
import { peopleMemberCondition } from "./setup-agent-members.js"
import { emailConfig } from "./utils/email/send-email.js"

export function withoutRecoveryEmail() {
  return env.features.deployment === "self_hosted" && env.orgMode === "single_org"
    && resolveEmailTransport(emailConfig()).status === "none"
}

type Member = typeof MemberTable.$inferSelect

export async function issueMemberPasswordReset(organizationId: Member["organizationId"], memberId: Member["id"], actorId: string) {
  if (!withoutRecoveryEmail() || (await getSingletonOrganization(db.$primary))?.id !== organizationId
    || (await getSingletonSsoStatus()).configured) return null

  const [member] = await db.$primary.select({ userId: MemberTable.userId, role: MemberTable.role })
    .from(MemberTable)
    .innerJoin(AuthAccountTable, eq(AuthAccountTable.userId, MemberTable.userId))
    .where(and(
      eq(MemberTable.organizationId, organizationId), eq(MemberTable.id, memberId),
      peopleMemberCondition(), isNotNull(MemberTable.joinedAt),
      eq(AuthAccountTable.providerId, "credential"), isNotNull(AuthAccountTable.password),
    )).limit(1)
  if (!member?.userId || member.userId === actorId || roleIncludesOwner(member.role)
    || await isPlatformAdminUserId(member.userId)) return null

  const { auth } = await import("./auth.js")
  const { internalAdapter } = await auth.$context
  const token = randomBytes(32).toString("base64url")
  const expiresAt = new Date(Date.now() + 15 * 60_000)
  await internalAdapter.createVerificationValue({ identifier: `reset-password:${token}`, value: member.userId, expiresAt })
  return { token, expiresAt: expiresAt.toISOString() }
}
