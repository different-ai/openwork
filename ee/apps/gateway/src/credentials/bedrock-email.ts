import { isDenTypeId } from "@openwork-ee/utils/typeid"
import type { FederationIdentity } from "./cloud-federation.js"

async function verifiedMemberEmail({ organizationId, orgMembershipId }: FederationIdentity) {
  if (!isDenTypeId("organization", organizationId) || !isDenTypeId("member", orgMembershipId)) return undefined
  const [{ db }, { MemberTable, AuthUserTable }, { and, eq, isNull, isNotNull }] = await Promise.all([
    import("../db.js"), import("@openwork-ee/den-db"), import("@openwork-ee/den-db/drizzle"),
  ])
  const [row] = await db.$primary.select({ email: AuthUserTable.email }).from(MemberTable)
    .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(eq(MemberTable.organizationId, organizationId), eq(MemberTable.id, orgMembershipId),
      isNull(MemberTable.removedAt), isNotNull(MemberTable.joinedAt), eq(AuthUserTable.emailVerified, true))).limit(1)
  return row?.email
}

export async function bedrockEmail(identity: FederationIdentity, role: string,
  pairs = process.env.GATEWAY_BEDROCK_EMAIL_ROLES, lookup = verifiedMemberEmail) {
  if (!pairs?.split(";").some(pair => pair.trim() === `${identity.organizationId}=${role}`)) return undefined
  const email = await lookup(identity).catch(() => undefined)
  if (!email || email.length > 64 || !/^[\w.+=-]+@[\w.-]+$/.test(email)) return undefined
  return email
}
