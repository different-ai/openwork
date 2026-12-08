import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import {
  expireUsageRequestsForMembers,
  findStaleMemberUsageAssignments,
  removeMemberUsageAssignments,
  withGatewayUsageEntitlementMutation,
  type RemoveMemberUsageAssignmentsResult,
  type RemovedUsagePolicyArchive,
  type RemovedUsagePolicyRename,
} from "@openwork-ee/den-db/gateway-usage-limits"
import type { MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { db } from "../src/db.js"

type OrganizationId = typeof OrganizationTable.$inferSelect.id
type MemberId = typeof MemberTable.$inferSelect.id

export type BackfillOrganizationPreview = {
  organizationId: string
  staleMembers: number
  deletedAssignments: number
  archivedPolicies: RemovedUsagePolicyArchive[]
  renamedPolicies: RemovedUsagePolicyRename[]
}

export type BackfillGatewayUsageRemovedMembersResult = {
  dryRun: boolean
  organizations: number
  staleMembers: number
  staleAssignments: number
  deletedAssignments: number
  archivedPolicies: number
  renamedPolicies: number
  organizationDetails: BackfillOrganizationPreview[]
}

class DryRunRollbackError extends Error {
  constructor(readonly preview: RemoveMemberUsageAssignmentsResult) {
    super("dry_run_rollback")
  }
}

async function runOrganizationBackfill(
  organizationId: OrganizationId,
  memberIds: MemberId[],
  now: Date,
  dryRun: boolean,
): Promise<RemoveMemberUsageAssignmentsResult> {
  try {
    return await db.transaction(async (tx) => {
      const removed = await withGatewayUsageEntitlementMutation(
        tx,
        organizationId,
        async () => {
          const result = await removeMemberUsageAssignments(tx, {
            organizationId,
            memberIds,
            actorId: null,
            now,
          })
          await expireUsageRequestsForMembers(tx, memberIds)
          return result
        },
        memberIds,
        now,
      )
      if (dryRun) {
        throw new DryRunRollbackError(removed)
      }
      return removed
    })
  } catch (error) {
    if (dryRun && error instanceof DryRunRollbackError) {
      return error.preview
    }
    throw error
  }
}

export async function backfillGatewayUsageRemovedMembers(
  options: { apply?: boolean; now?: Date } = {},
): Promise<BackfillGatewayUsageRemovedMembersResult> {
  const dryRun = options.apply !== true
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

  if (memberIdsByOrg.size === 0) {
    return {
      dryRun,
      organizations: 0,
      staleMembers: 0,
      staleAssignments: 0,
      deletedAssignments: 0,
      archivedPolicies: 0,
      renamedPolicies: 0,
      organizationDetails: [],
    }
  }

  let deletedAssignments = 0
  let archivedPolicies = 0
  let renamedPolicies = 0
  const organizationDetails: BackfillOrganizationPreview[] = []

  for (const [organizationId, members] of [...memberIdsByOrg.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    const memberIds = [...members].sort()
    const result = await runOrganizationBackfill(organizationId, memberIds, now, dryRun)
    deletedAssignments += result.deletedAssignments
    archivedPolicies += result.archivedPolicies.length
    renamedPolicies += result.renamedPolicies.length
    organizationDetails.push({
      organizationId,
      staleMembers: memberIds.length,
      deletedAssignments: result.deletedAssignments,
      archivedPolicies: result.archivedPolicies,
      renamedPolicies: result.renamedPolicies,
    })
  }

  return {
    dryRun,
    organizations: memberIdsByOrg.size,
    staleMembers,
    staleAssignments: staleRows.length,
    deletedAssignments,
    archivedPolicies,
    renamedPolicies,
    organizationDetails,
  }
}

export function parseBackfillArgs(args: readonly string[]): { apply: boolean } {
  const flags = args[0] === "--" ? args.slice(1) : args
  if (flags.length === 0 || (flags.length === 1 && flags[0] === "--dry-run")) return { apply: false }
  if (flags.length === 1 && flags[0] === "--apply") return { apply: true }
  throw new Error("Expected no flags, --dry-run, or --apply.")
}

export function formatBackfillReport(result: BackfillGatewayUsageRemovedMembersResult): string {
  const mode = result.dryRun ? "DRY RUN — no changes committed" : "APPLIED"
  if (result.staleAssignments === 0) {
    return `${mode}\nNo stale Gateway usage limit member assignments found.\n`
  }
  const verb = result.dryRun ? "Would clean up" : "Cleaned up"
  const lines = [
    mode,
    `${verb} ${result.deletedAssignments} stale assignments for ${result.staleMembers} removed/deleted members across ${result.organizations} organizations (archive ${result.archivedPolicies} policies, rename ${result.renamedPolicies} policies).`,
  ]
  for (const org of result.organizationDetails) {
    lines.push(
      `  org ${org.organizationId}: ${org.deletedAssignments} assignments, ${org.staleMembers} members, ${org.archivedPolicies.length} archived, ${org.renamedPolicies.length} renamed`,
    )
    for (const archived of org.archivedPolicies) {
      lines.push(`    archive ${archived.policyId} (${archived.name})`)
    }
    for (const renamed of org.renamedPolicies) {
      lines.push(`    rename ${renamed.policyId}: ${renamed.previousName} -> ${renamed.nextName}`)
    }
  }
  return `${lines.join("\n")}\n`
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url

if (invokedDirectly) {
  const result = await backfillGatewayUsageRemovedMembers(parseBackfillArgs(process.argv.slice(2)))
  process.stdout.write(formatBackfillReport(result))
  process.exit(0)
}
