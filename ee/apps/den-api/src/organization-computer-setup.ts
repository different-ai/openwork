import { and, eq, inArray } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, MemberTable } from "@openwork-ee/den-db/schema"
import { MAX_EXTRA_RESOURCES } from "./audit/request-capture.js"
import { db } from "./db.js"
import { getOpenWorkWebRuntimeAccess } from "./openwork-web-runtime-access.js"
import { ensureMemberCloudWorker, findMemberCloudWorker, memberCloudComputersAvailable } from "./routes/cloud/index.js"
import { peopleMemberCondition } from "./setup-agent-members.js"

type OrgId = typeof MemberTable.$inferSelect.organizationId
type MemberId = typeof MemberTable.$inferSelect.id

export const MAX_COMPUTER_SETUP_MEMBERS = MAX_EXTRA_RESOURCES

export type ComputerSetupResult =
  | { memberId: string; result: "created" | "exists"; name: string; email: string; computerId: string; status: string }
  | { memberId: string; result: "skipped"; reason: "no_openwork_web"; name: string; email: string }
  | { memberId: string; result: "not_joined" | "not_found" }

export type ComputerSetupOutcome =
  | { ok: true; results: ComputerSetupResult[] }
  | { ok: false; reason: "cloud_unavailable" | "openwork_web_access_required" }

let availabilityOverride: (() => boolean) | null = null

export function setCloudComputersAvailableForTest(available: (() => boolean) | null) {
  availabilityOverride = available
}

export async function setUpMemberCloudComputers(input: { organizationId: OrgId; memberIds: readonly MemberId[] }): Promise<ComputerSetupOutcome> {
  if (!(availabilityOverride ?? memberCloudComputersAvailable)()) return { ok: false, reason: "cloud_unavailable" }
  const access = await getOpenWorkWebRuntimeAccess(input.organizationId)
  if (!access.hasAccess) return { ok: false, reason: "openwork_web_access_required" }

  const memberIds = [...new Set(input.memberIds)]
  const rows = memberIds.length === 0 ? [] : await db.$primary
    .select({
      memberId: MemberTable.id,
      userId: MemberTable.userId,
      openworkWeb: MemberTable.openworkWeb,
      name: AuthUserTable.name,
      email: AuthUserTable.email,
    })
    .from(MemberTable)
    .leftJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(
      eq(MemberTable.organizationId, input.organizationId),
      inArray(MemberTable.id, memberIds),
      peopleMemberCondition(),
    ))
  const members = new Map(rows.map((row) => [row.memberId, row]))

  const results: ComputerSetupResult[] = []
  for (const memberId of memberIds) {
    const member = members.get(memberId)
    if (!member) {
      results.push({ memberId, result: "not_found" })
      continue
    }
    if (!member.userId || member.name === null || member.email === null) {
      results.push({ memberId, result: "not_joined" })
      continue
    }
    const person = { memberId, name: member.name, email: member.email }
    if (!member.openworkWeb) {
      results.push({ ...person, result: "skipped", reason: "no_openwork_web" })
      continue
    }
    const existing = await findMemberCloudWorker({ orgId: input.organizationId, userId: member.userId })
    if (existing) {
      results.push({ ...person, result: "exists", computerId: existing.id, status: existing.status })
      continue
    }
    const created = await ensureMemberCloudWorker({ orgId: input.organizationId, createdByUserId: member.userId })
    results.push({ ...person, result: "created", computerId: created.id, status: created.status })
  }
  return { ok: true, results }
}
