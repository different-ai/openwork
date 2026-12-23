import { deleteCloudCodingMemberData, revokeCloudCodingTokens } from "./cloud-coding/links.js"
import { and, asc, eq, gt, inArray } from "@openwork-ee/den-db/drizzle"
import { expireUsageRequestsForMembers, removeMemberUsageAssignments } from "@openwork-ee/den-db/gateway-usage-limits"
import {
  AuthAccountTable,
  AuthApiKeyTable,
  AuthSessionTable,
  AuthUserTable,
  FreeAutoLimitEventTable,
  FreeAutoPurchaseTable,
  DesktopHandoffGrantTable,
  GatewayUsageBucketTable,
  HeadlessResumeGrantTable,
  HeadlessResumeRevocationTable,
  ExternalIdentityTable,
  SessionSsoAuthenticationTable,
  SessionSsoProofTable,
  MemberTable,
  OAuthAccessTokenTable,
  OAuthClientTable,
  OAuthConsentTable,
  OAuthRefreshTokenTable,
  OrganizationTable,
  ScimSyncEventTable,
  WorkerTable,
} from "@openwork-ee/den-db/schema"
import { cache } from "./cache.js"
import { db } from "./db.js"
import { unlessResumeTableMissing } from "./headless-runner/resume-grant-revocation.js"
import { revokeUpstreamCredentials, revokeInferenceCredentialsForMembers } from "./llm/inference-provider-lifecycle.js"

type UserId = typeof AuthUserTable.$inferSelect.id

export async function deleteGlobalAuthUser(userId: UserId) {
  const memberships = await db.$primary
    .select({ organizationId: MemberTable.organizationId })
    .from(MemberTable)
    .where(eq(MemberTable.userId, userId))
  const sessions = await db.$primary
    .select({ id: AuthSessionTable.id, token: AuthSessionTable.token })
    .from(AuthSessionTable)
    .where(eq(AuthSessionTable.userId, userId))
  const preLockedOrgIds = [...new Set(memberships.map((membership) => membership.organizationId))].sort()
  const { oauthConsents, gatewayCredentials, githubTokens } = await db.transaction(async (tx) => {
    const now = new Date()
    if (preLockedOrgIds.length > 0) {
      await tx
        .select({ id: OrganizationTable.id })
        .from(OrganizationTable)
        .where(inArray(OrganizationTable.id, preLockedOrgIds))
        .orderBy(asc(OrganizationTable.id))
        .for("update")
    }
    const members = await tx.select({ id: MemberTable.id, organizationId: MemberTable.organizationId }).from(MemberTable)
      .where(eq(MemberTable.userId, userId)).orderBy(MemberTable.id).for("update")
    const memberIdsByOrg = new Map<typeof OrganizationTable.$inferSelect.id, Array<typeof MemberTable.$inferSelect.id>>()
    for (const member of members) {
      const list = memberIdsByOrg.get(member.organizationId) ?? []
      list.push(member.id)
      memberIdsByOrg.set(member.organizationId, list)
    }
    for (const [organizationId, orgMemberIds] of [...memberIdsByOrg.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      await removeMemberUsageAssignments(tx, {
        organizationId,
        memberIds: orgMemberIds,
        actorId: null,
        now,
      })
    }
    const memberIds = members.map((member) => member.id)
    await expireUsageRequestsForMembers(tx, memberIds)
    if (memberIds.length > 0) {
      await tx
        .update(GatewayUsageBucketTable)
        .set({ extensionMicroUsd: 0 })
        .where(and(inArray(GatewayUsageBucketTable.memberId, memberIds), gt(GatewayUsageBucketTable.resetAt, now)))
    }
    const credentials = await revokeInferenceCredentialsForMembers(tx, memberIds)
    const githubTokens: string[] = []
    for (const { organizationId, id } of members) githubTokens.push(...await deleteCloudCodingMemberData({ organizationId, memberId: id }, tx))
    const consentRows = await tx
      .select({ id: OAuthConsentTable.id })
      .from(OAuthConsentTable)
      .where(eq(OAuthConsentTable.userId, userId))
      .for("update")
    await tx.delete(OAuthAccessTokenTable).where(eq(OAuthAccessTokenTable.userId, userId))
    await tx.delete(OAuthRefreshTokenTable).where(eq(OAuthRefreshTokenTable.userId, userId))
    await tx.delete(OAuthConsentTable).where(eq(OAuthConsentTable.userId, userId))
    await tx.update(OAuthClientTable).set({ userId: null }).where(eq(OAuthClientTable.userId, userId))
    await tx.delete(AuthApiKeyTable).where(eq(AuthApiKeyTable.referenceId, userId))
    await tx.delete(AuthSessionTable).where(eq(AuthSessionTable.userId, userId))
    await tx.delete(AuthAccountTable).where(eq(AuthAccountTable.userId, userId))
    await tx.delete(DesktopHandoffGrantTable).where(eq(DesktopHandoffGrantTable.user_id, userId))
    await unlessResumeTableMissing("headless_resume_grant", () => tx.delete(HeadlessResumeGrantTable).where(eq(HeadlessResumeGrantTable.userId, userId)))
    await unlessResumeTableMissing("headless_resume_revocation", () => tx.delete(HeadlessResumeRevocationTable).where(eq(HeadlessResumeRevocationTable.userId, userId)))
    await tx.delete(ExternalIdentityTable).where(eq(ExternalIdentityTable.userId, userId))
    await tx.delete(SessionSsoAuthenticationTable).where(eq(SessionSsoAuthenticationTable.userId, userId))
    await tx.delete(SessionSsoProofTable).where(eq(SessionSsoProofTable.userId, userId))
    await tx.delete(ScimSyncEventTable).where(eq(ScimSyncEventTable.userId, userId))
    await tx.update(MemberTable).set({ userId: null }).where(eq(MemberTable.userId, userId))
    await tx.update(WorkerTable).set({ created_by_user_id: null }).where(eq(WorkerTable.created_by_user_id, userId))
    await tx.delete(FreeAutoLimitEventTable).where(eq(FreeAutoLimitEventTable.user_id, userId))
    await tx.delete(FreeAutoPurchaseTable).where(eq(FreeAutoPurchaseTable.user_id, userId))
    await tx.delete(AuthUserTable).where(eq(AuthUserTable.id, userId))
    return { oauthConsents: consentRows, gatewayCredentials: credentials, githubTokens }
  })
  await revokeUpstreamCredentials(gatewayCredentials)
  await revokeCloudCodingTokens(githubTokens)
  await Promise.all(Array.from(new Set(memberships.map((membership) => membership.organizationId))).map((organizationId) => cache.org.deleteMembers(organizationId)))
  await Promise.all(sessions.flatMap((session) => [
    cache.auth.revokeSession(session.token),
    cache.auth.revokeSessionId(session.id),
  ]))
  await Promise.all(oauthConsents.map((consent) => cache.auth.revokeGrant(consent.id)))
}
