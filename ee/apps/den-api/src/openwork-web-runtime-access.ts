import { and, eq, isNotNull, isNull } from "@openwork-ee/den-db/drizzle"
import { MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { freeInferenceOrganizationAllowed } from "@openwork/types/den/inference"
import { evaluateManagedModelsPolicy } from "@openwork/types/den/managed-models-policy"
import { db } from "./db.js"
import { isOpenWorkWebAvailable } from "./openwork-web-availability.js"
import { OpenWorkWebAccessRequiredError } from "./openwork-web-access-error.js"
import { withPrimaryReads } from "./read-routing.js"
import { getOpenWorkWebAccess } from "./stripe-billing.js"

export {
  OPENWORK_WEB_ACCESS_REQUIRED_CODE,
  OPENWORK_WEB_ACCESS_REQUIRED_MESSAGE,
  OpenWorkWebAccessRequiredError,
  openWorkWebAccessRequiredPayload,
} from "./openwork-web-access-error.js"

export type OpenWorkWebRuntimeAccess = {
  hasAccess: boolean
}

export type OpenWorkWebMember = { userId: string } | { memberId: string }

export type OpenWorkWebRuntimeAccessResolver = (
  organizationId: string,
  member?: OpenWorkWebMember,
) => Promise<OpenWorkWebRuntimeAccess>

function memberFilter(organizationId: string, member: OpenWorkWebMember) {
  return and(eq(MemberTable.organizationId, normalizeDenTypeId("organization", organizationId)), isNull(MemberTable.removedAt), "memberId" in member
    ? eq(MemberTable.id, normalizeDenTypeId("member", member.memberId))
    : eq(MemberTable.userId, normalizeDenTypeId("user", member.userId)))
}

export async function memberHasOpenWorkWeb(organizationId: string, member: OpenWorkWebMember) {
  const rows = await db
    .select({ openworkWeb: MemberTable.openworkWeb })
    .from(MemberTable)
    .where(memberFilter(organizationId, member))
    .limit(1)
  return rows[0]?.openworkWeb === true
}

export function allowsChatWithoutWebSubscription(metadata: unknown) {
  return isOpenWorkWebAvailable() && evaluateManagedModelsPolicy(metadata).allowed
    && freeInferenceOrganizationAllowed(metadata)
}

export const getCloudChatAccess: OpenWorkWebRuntimeAccessResolver = async (organizationId, member) => {
  if (!member) return { hasAccess: false }
  const [row] = await db.$primary.select({ metadata: OrganizationTable.metadata })
    .from(MemberTable).innerJoin(OrganizationTable, eq(OrganizationTable.id, MemberTable.organizationId))
    .where(and(memberFilter(organizationId, member), isNotNull(MemberTable.joinedAt),
      eq(MemberTable.isSetupAgent, false), eq(MemberTable.openworkWeb, true))).limit(1)
  if (!row) return { hasAccess: false }
  if (allowsChatWithoutWebSubscription(row.metadata)) return { hasAccess: true }
  return withPrimaryReads(() => getOpenWorkWebAccess(normalizeDenTypeId("organization", organizationId)))
}

export const getOpenWorkWebRuntimeAccess: OpenWorkWebRuntimeAccessResolver = async (organizationId, member) => {
  const [access, assigned] = await Promise.all([
    getOpenWorkWebAccess(normalizeDenTypeId("organization", organizationId)),
    member ? memberHasOpenWorkWeb(organizationId, member) : Promise.resolve(true),
  ])
  return { hasAccess: access.hasAccess && assigned }
}

export async function requireOpenWorkWebRuntimeAccess(
  organizationId: string,
  resolveAccess: OpenWorkWebRuntimeAccessResolver = getOpenWorkWebRuntimeAccess,
  member?: OpenWorkWebMember,
) {
  const access = await resolveAccess(organizationId, member)
  if (!access.hasAccess) {
    throw new OpenWorkWebAccessRequiredError()
  }
  return access
}
