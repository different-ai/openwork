import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import {
  expireUsageRequestsForMembers,
  findStaleMemberUsageAssignments,
  removeMemberUsageAssignments,
  withGatewayUsageEntitlementMutation,
} from "@openwork-ee/den-db/gateway-usage-limits"
import type { MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { db } from "../src/db.js"

type OrganizationId = typeof OrganizationTable.$inferSelect.id
type MemberId = typeof MemberTable.$inferSelect.id

export type BackfillGatewayUsageRemovedMembersResult = {
  dryRun: boolean
  organizations: number
  staleMembers: number
  staleAssignments: number
  deletedAssignments: number
  archivedPolicies: number
  renamedPolicies: number
}

export async function backfillGatewayUsageRemovedMembers(
  options: { dryRun?: boolean; now?: Date } = {},
): Promise<BackfillGatewayUsageRemovedMembersResult> {
  const dryRun = options.dryRun === true
  const now = options.now ?? new Date()
  const staleRows = await findStaleMemberUsageAssignments(db.$primary)

  const memberIdsByOrg = new Map<OrganizationId, Set<MemberId>>()
  for (const row of staleRows) {
    let members = memberIdsByOrg.get(row.organizationId)
    if (!members) {
      members = new Set<MemberId>()
      memberIdsByOrg.set(row.organizationId, members)
    }
    members.add(row.memberId)
  }

  let staleMembers = 0
  for (const members of memberIdsByOrg.values()) staleMembers += members.size

  if (dryRun || memberIdsByOrg.size === 0) {
    return {
      dryRun,
      organizations: memberIdsByOrg.size,
      staleMembers,
      staleAssignments: staleRows.length,
      deletedAssignments: 0,
      archivedPolicies: 0,
      renamedPolicies: 0,
    }
  }

  let deletedAssignments = 0
  let archivedPolicies = 0
  let renamedPolicies = 0

  for (const [organizationId, members] of [...memberIdsByOrg.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    const memberIds = [...members].sort()
    const result = await db.transaction((tx) =>
      withGatewayUsageEntitlementMutation(
        tx,
        organizationId,
        async () => {
          const removed = await removeMemberUsageAssignments(tx, {
            organizationId,
            memberIds,
            actorId: null,
            now,
          })
          await expireUsageRequestsForMembers(tx, memberIds)
          return removed
        },
        memberIds,
        now,
      ),
    )
    deletedAssignments += result.deletedAssignments
    archivedPolicies += result.archivedPolicyIds.length
    renamedPolicies += result.renamedPolicyIds.length
  }

  return {
    dryRun,
    organizations: memberIdsByOrg.size,
    staleMembers,
    staleAssignments: staleRows.length,
    deletedAssignments,
    archivedPolicies,
    renamedPolicies,
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url

if (invokedDirectly) {
  const dryRun = process.argv.includes("--dry-run")
  const result = await backfillGatewayUsageRemovedMembers({ dryRun })
  const line =
    result.staleAssignments === 0
      ? "No stale Gateway usage limit member assignments found."
      : dryRun
        ? `Dry run: found ${result.staleAssignments} stale assignments for ${result.staleMembers} removed/deleted members across ${result.organizations} organizations.`
        : `Cleaned up ${result.deletedAssignments} stale assignments across ${result.organizations} organizations (archived ${result.archivedPolicies} policies, renamed ${result.renamedPolicies} policies).`
  process.stdout.write(`${line}\n`)
  process.exit(0)
}
