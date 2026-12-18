import { and, asc, eq, gt, inArray, isNotNull, isNull, or } from "drizzle-orm"
import { MemberTable, OrganizationTable } from "./schema/org"
import { TeamMemberTable } from "./schema/teams"
import {
  GatewayUsageAssignmentTable as A,
  GatewayUsageBucketTable as B,
  GatewayUsageResetTable as R,
} from "./schema/gateway-usage-limits"
import {
  effectiveUsagePolicyScopesForMembers,
  usageFail,
  type GatewayUsageScope,
  type UsageTx,
  type UsageWinner,
} from "./gateway-usage-read"

type MemberId = GatewayUsageScope["memberId"]
type OrganizationId = GatewayUsageScope["organizationId"]

const USAGE_MEMBER_LOCK_BATCH_SIZE = 500

export async function lockUsageOrganization(tx: UsageTx, organizationId: OrganizationId) {
  const [organization] = await tx
    .select({ id: OrganizationTable.id })
    .from(OrganizationTable)
    .where(eq(OrganizationTable.id, organizationId))
    .for("update")
  if (!organization) return usageFail("organization_not_found", 404, "Organization not found.")
}

export async function usageOrganizationMembers(tx: UsageTx, organizationId: OrganizationId) {
  await lockUsageOrganization(tx, organizationId)
  const members = await tx
    .select({ id: MemberTable.id })
    .from(MemberTable)
    .where(
      and(
        eq(MemberTable.organizationId, organizationId),
        isNull(MemberTable.removedAt),
        isNotNull(MemberTable.userId),
      ),
    )
    .orderBy(asc(MemberTable.id))
    .for("update")
  return members.map((member) => member.id)
}

export async function usagePolicyMembers(
  tx: UsageTx,
  organizationId: OrganizationId,
  policyId: string,
) {
  await lockUsageOrganization(tx, organizationId)
  const assignments = await tx
    .select()
    .from(A)
    .where(and(eq(A.organizationId, organizationId), eq(A.policyId, policyId)))
    .for("share")
  const members = new Set<MemberId>(
    assignments.some((assignment) => assignment.organization === true)
      ? await usageOrganizationMembers(tx, organizationId)
      : [],
  )
  for (const assignment of assignments) if (assignment.memberId) members.add(assignment.memberId)
  const teams = assignments.flatMap((assignment) => (assignment.teamId ? [assignment.teamId] : []))
  if (teams.length) {
    const rows = await tx
      .select({ memberId: TeamMemberTable.orgMembershipId })
      .from(TeamMemberTable)
      .where(inArray(TeamMemberTable.teamId, teams))
      .for("share")
    for (const row of rows) if (row.memberId) members.add(row.memberId)
  }
  return [...members]
}

async function readUsageMembersActiveState(
  tx: UsageTx,
  organizationId: OrganizationId,
  members: readonly MemberId[],
  lock: "update" | "share",
): Promise<Map<MemberId, boolean>> {
  const sorted = [...new Set(members)].sort()
  const active = new Map<MemberId, boolean>()
  for (const memberId of sorted) active.set(memberId, false)
  for (let offset = 0; offset < sorted.length; offset += USAGE_MEMBER_LOCK_BATCH_SIZE) {
    const batch = sorted.slice(offset, offset + USAGE_MEMBER_LOCK_BATCH_SIZE)
    const rows = await tx
      .select({
        id: MemberTable.id,
        userId: MemberTable.userId,
        sponsorMemberId: MemberTable.sponsorMemberId,
        removedAt: MemberTable.removedAt,
      })
      .from(MemberTable)
      .where(and(eq(MemberTable.organizationId, organizationId), inArray(MemberTable.id, batch)))
      .orderBy(asc(MemberTable.id))
      .for(lock)
    for (const member of rows) {
      active.set(member.id, (member.userId != null || member.sponsorMemberId != null) && member.removedAt === null)
    }
  }
  return active
}

export async function lockUsageMembers(
  tx: UsageTx,
  organizationId: OrganizationId,
  members: MemberId[],
) {
  await readUsageMembersActiveState(tx, organizationId, members, "update")
}

/**
 * Hands one member's direct limit assignments to another. Used when an invitation is accepted
 * by someone who is already a member: the invitation's placeholder row is deleted, and limits
 * assigned to it while it was pending belong to the person. Call inside
 * `withGatewayUsageEntitlementMutation` with both members listed.
 */
export async function moveUsageMemberAssignments(
  tx: UsageTx,
  organizationId: OrganizationId,
  from: MemberId,
  to: MemberId,
) {
  const rows = await tx
    .select({ id: A.id, policyId: A.policyId })
    .from(A)
    .where(and(eq(A.organizationId, organizationId), eq(A.memberId, from)))
    .for("update")
  if (!rows.length) return
  const held = new Set(
    (
      await tx
        .select({ policyId: A.policyId })
        .from(A)
        .where(and(eq(A.organizationId, organizationId), eq(A.memberId, to)))
        .for("update")
    ).map((row) => row.policyId),
  )
  for (const row of rows) {
    if (held.has(row.policyId)) await tx.delete(A).where(eq(A.id, row.id))
    else await tx.update(A).set({ memberId: to }).where(eq(A.id, row.id))
  }
}

export async function withGatewayUsageEntitlementMutation<T>(
  tx: UsageTx,
  organizationId: OrganizationId,
  mutation: () => Promise<T>,
  memberIds: MemberId[],
  now = new Date(),
): Promise<T> {
  await lockUsageOrganization(tx, organizationId)
  const members = [...new Set(memberIds)].sort()
  if (!members.length) return mutation()
  const active = await readUsageMembersActiveState(tx, organizationId, members, "update")
  const before = await effectiveUsagePolicyScopesForMembers(tx, organizationId, members, true)
  const result = await mutation()
  const afterByMember = await effectiveUsagePolicyScopesForMembers(tx, organizationId, members, true)
  const afterActive = await readUsageMembersActiveState(tx, organizationId, members, "share")
  for (const memberId of members) {
    const after = afterByMember.get(memberId) ?? new Map<string, UsageWinner[]>()
    const memberChanged = active.get(memberId) !== (afterActive.get(memberId) ?? false)
    const previous = before.get(memberId) ?? new Map<string, UsageWinner[]>()
    const signature = (winner: UsageWinner | undefined) =>
      JSON.stringify(
        winner
          ? [
              winner.policy.id,
              winner.policy.revision,
              winner.limit.costLimitMicroUsd,
              winner.provenance.map((entry) => entry.assignmentId),
            ]
          : null,
      )
    for (const providerScope of new Set([...previous.keys(), ...after.keys()])) {
      const was = previous.get(providerScope) ?? []
      const next = after.get(providerScope) ?? []
      const changed = [
        ...new Set([...was, ...next].map((winner) => winner.limit.timeframe)),
      ].filter(
        (frame) =>
          memberChanged ||
          signature(was.find((winner) => winner.limit.timeframe === frame)) !==
            signature(next.find((winner) => winner.limit.timeframe === frame)),
      )
      if (!changed.length) continue
      await tx
        .update(R)
        .set({ status: "expired", pendingBucketId: null })
        .where(
          and(
            eq(R.organizationId, organizationId),
            eq(R.memberId, memberId),
            eq(R.providerScope, providerScope),
            eq(R.status, "pending"),
            inArray(R.timeframe, changed),
          ),
        )
      await tx
        .update(B)
        .set({ extensionMicroUsd: 0 })
        .where(
          and(
            eq(B.organizationId, organizationId),
            eq(B.memberId, memberId),
            eq(B.providerScope, providerScope),
            gt(B.resetAt, now),
            or(...changed.map((frame) => eq(B.timeframe, frame))),
          ),
        )
    }
  }
  return result
}
