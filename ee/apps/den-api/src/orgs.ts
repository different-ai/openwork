import type { DesktopUpdateMode } from "@openwork/types/den/desktop-policies"
import { deleteCloudCodingMemberData, revokeCloudCodingTokens } from "./cloud-coding/links.js"
import { suspendDepartedOwnerRoutines } from "./automations/repository.js"
import { removeMemberPersonalAgentShares } from "./personal-agents/share-cleanup.js"
import { recordFreeAutoFounder } from "@openwork-ee/den-db"
import { assertWorkspaceCreateAllowed } from "./workspace-create-limit.js"
import { peopleMemberCondition } from "./setup-agent-members.js"
import { and, asc, count, eq, gt, inArray, isNotNull, isNull, or, sql } from "@openwork-ee/den-db/drizzle"
import { listAuthoritativeTeamMemberships } from "@openwork-ee/den-db/permissions"
import {
  AuthAccountTable,
  AuthSessionTable,
  AuthUserTable,
  ConfigObjectAccessGrantTable,
  ConnectedAccountTable,
  ConnectorInstanceAccessGrantTable,
  CloudComputerGrantTable,
  DesktopPolicyMemberTable,
  ExternalMcpConnectionAccessGrantTable,
  AutomationShareTable,
  AutomationTable,
  InvitationTable,
  LlmProviderAccessTable,
  LlmProviderMemberCredentialTable,
  MarketplaceAccessGrantTable,
  MemberTable,
  OrganizationTable,
  PluginAccessGrantTable,
  SandboxOrganizationTable,
  ScimGroupMemberTable,
  ScimProviderTable,
  ScimUserTombstoneTable,
  SsoConnectionTable,
  SsoProviderTable,
  PermissionSetMemberTable,
  TeamMemberTable,
  TeamTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { isDeploymentPrincipalEmail } from "./deployment-principal.js"
import { revokeOrganizationApiKeysForMember } from "./api-keys.js"
import { appendDomainChanges, writeLegacyOrChangesInTx } from "./audit/domain/legacy.js"
import { ORGANIZATION_AUDIT_ACTIONS } from "./audit-events.js"
import { memberOwnershipTransferredEvent, memberRemovedEvent, memberRoleUpdatedEvent } from "./audit/domain/members.js"
import { currentAuditChangeCapture } from "./audit/request-capture.js"
import { cache } from "./cache.js"
import { deleteMemberManagedOpencodeConfig } from "./managed-opencode-configs.js"
import { deleteMemberListeners } from "./listeners/repository.js"
import { revokeMembershipSessionCredentials } from "./credential-revocation.js"
import { revokeUpstreamCredentials, revokeInferenceCredentialsForMembers } from "./llm/inference-provider-lifecycle.js"
import { ensureMemberGatewayKey } from "./gateway-keys.js"
import { db } from "./db.js"
import { env } from "./env.js"
import { parseOrganizationPlan, type PlanTier } from "./entitlements.js"
import { getOrganizationFeatures, readOrganizationForAuthorization, type FeatureMap } from "./features.js"
import { shouldReadFromPrimary } from "./read-routing.js"
import {
  getRoleValueAfterOwnershipTransfer,
  roleIncludesAdmin,
  roleIncludesOwner as guardRoleIncludesOwner,
  validateOrganizationMemberRemoval,
  validateOrganizationMemberRoleChange,
  type MemberLifecycleValidation,
} from "./organization-member-guards.js"
import { ORGANIZATION_DELETION_METADATA_KEY } from "./organization-metadata.js"
import { runPostOrganizationMemberChangeHooks } from "./organization-member-hooks.js"
import { isScimDeprovisionedIdentity } from "./scim-deprovisioning.js"
import { getScimManagedTeamIds } from "./scim-groups.js"
import { moveUsageMemberAssignments, removeMemberUsageAssignments } from "@openwork-ee/den-db/gateway-usage-limits"
import { effectiveOrganizationRole, listMemberAdminTeams, listOrganizationAdminTeamGrants, withOrganizationMembershipUsageMutation, withOrganizationTeamMutation, type OrganizationAdminTeam } from "./organization-team-roles.js"
import {
  DEFAULT_ORGANIZATION_LIMITS,
  normalizeOrganizationMetadata,
  serializeOrganizationMetadata,
  type ManagedBrandAssetMetadata,
} from "./organization-limits.js"
import { rememberMemberTeamMembershipRevision } from "./member-teams.js"
import { ensureDefaultDesktopPolicyForOrganization } from "./desktop-policies.js"
import {
  ASSIGNABLE_ORGANIZATION_ROLES,
  ORGANIZATION_ADMIN_ROLE,
  ORGANIZATION_MEMBER_ROLE,
  ORGANIZATION_SUPER_ADMIN_ROLE,
  assignableOrganizationRole,
  organizationRoleValueIncludes,
  shouldRevokeSessionsForRoleChange,
} from "./organization-role-hierarchy.js"
import { resolvePermissionsForMember } from "./permissions/resolve.js"
import { decideActorlessSuperAdminRemoval, decideMemberRemoval, decideRequiredPermission, type RoleAssignmentDenial } from "./permissions/role-assignment.js"
import { permissionDeniedMessage } from "./permissions/effective.js"
import type { PermissionDatabase } from "@openwork-ee/den-db/permissions"
import type { PermissionKey } from "@openwork/types/den/permissions"
import { appLogger } from "./observability/logger.js"
import { captureProductEvent, inviteRoleForAnalytics, type ProductEvents } from "./product-analytics.js"
import { isPreclaimAgentEmail } from "./preclaim-identity.js"
import { isSingleOrgOwnerEmailEligible, resolveSingleOrgMembershipRole } from "./single-org-policy.js"
import type { AdminReauthMinutes, MaxSessionLengthDays, SessionLengthHours } from "./session-security-settings.js"

const logger = appLogger.child({ component: "organizations" })

type UserId = typeof AuthUserTable.$inferSelect.id
type SessionId = typeof AuthSessionTable.$inferSelect.id
type OrgId = typeof OrganizationTable.$inferSelect.id
type MemberRow = typeof MemberTable.$inferSelect
type MemberId = MemberRow["id"]
type InvitationRow = typeof InvitationTable.$inferSelect
export type AllowedEmailDomains = string[] | null
type OrganizationMetadataInput = Record<string, unknown> | string | null | undefined

export type AcceptInvitationForUserResult = {
  status: "accepted"
  invitation: InvitationRow
  member: MemberRow
} | {
  status: "membership_removed"
  invitation: InvitationRow
} | {
  status: "scim_deprovisioned"
  invitation: InvitationRow
} | {
  status: "blocked"
  invitation: InvitationRow
}

type MemberLifecycleValidationFailure = Extract<MemberLifecycleValidation, { ok: false }>

type MemberMutationFailure = {
  ok: false
  error: "member_not_found" | "forbidden" | MemberLifecycleValidationFailure["error"]
  message: string
}

type MemberMutationResult = {
  ok: true
  member: MemberRow
  auditEventIds?: string[]
} | MemberMutationFailure

type MemberRoleUpdateResult = {
  ok: true
  member: MemberRow
  previousRole: string
  nextRole: string
  changed: boolean
  auditEventIds?: string[]
} | MemberMutationFailure | {
  ok: false
  error: "role_assignment_denied"
  denial: RoleAssignmentDenial
  message: string
}

type OwnershipTransferFailure = {
  ok: false
  error: "owner_not_found" | "target_member_not_found" | "owner_transfer_invalid"
  message: string
}

type OwnershipTransferResult = {
  ok: true
  previousOwner: MemberRow
  newOwner: MemberRow
  previousOwnerRole: string
  newOwnerRole: string
  previousOwnerCount: number
  auditEventIds: string[]
} | OwnershipTransferFailure

type OwnershipTransferCommitResult = {
  ok: true
  previousOwner: MemberRow
  newOwner: MemberRow
  previousOwnerRole: string
  newOwnerRole: string
  previousOwnerCount: number
  demotedOwners: MemberRow[]
  auditEventIds: string[]
} | OwnershipTransferFailure

export type InvitationStatus = "pending" | "accepted" | "canceled" | "expired"

export type InvitationPreview = {
  invitation: {
    id: string
    email: string
    role: string
    status: InvitationStatus
    expiresAt: Date
    createdAt: Date
  }
  organization: {
    id: OrgId
    name: string
    slug: string
    allowedEmailDomains: AllowedEmailDomains
    branding: {
      appName: string
      logoUrl: string | null
      iconUrl: string | null
    }
  }
}

export type UserOrgSummary = {
  id: OrgId
  name: string
  slug: string
  logo: string | null
  metadata: string | null
  allowedEmailDomains: AllowedEmailDomains
  role: string
  directRole: string
  adminTeams: OrganizationAdminTeam[]
  orgMemberId: string
  membershipId: string
  memberCount: number
  planTier: PlanTier
  isSandbox: boolean
  createdAt: Date
  updatedAt: Date
}

export type OrganizationContext = {
  organization: {
    id: OrgId
    name: string
    slug: string
    logo: string | null
    allowedEmailDomains: AllowedEmailDomains
    metadata: string | null
    createdAt: Date
    updatedAt: Date
  }
  features: FeatureMap
  currentMember: {
    id: MemberId
    userId: UserId
    role: string
    directRole: string
    adminTeams: OrganizationAdminTeam[]
    createdAt: Date
    joinedAt: Date | null
    isOwner: boolean
    openworkWeb: boolean
  }
}

export type OrganizationDirectory = {
  members: Array<{
    id: MemberId
    userId: UserId | null
    inviteId: InvitationRow["id"] | null
    role: string
    effectiveRole: string
    adminTeams: OrganizationAdminTeam[]
    createdAt: Date
    joinedAt: Date | null
    isOwner: boolean
    openworkWeb: boolean
    user: {
      id: UserId | MemberId
      email: string
      name: string
      image: string | null
    }
  }>
  invitations: Array<{
    id: string
    email: string
    role: string
    status: string
    expiresAt: Date
    createdAt: Date
  }>
  teams: Array<{
    id: typeof TeamTable.$inferSelect.id
    name: string
    createdAt: Date
    updatedAt: Date
    memberIds: MemberId[]
    managedByScim: boolean
    grantsOrganizationAdmin: boolean
  }>
}

export type MemberTeamSummary = {
  id: typeof TeamTable.$inferSelect.id
  name: string
  organizationId: typeof TeamTable.$inferSelect.organizationId
  createdAt: Date
  updatedAt: Date
}

export function roleIncludesOwner(roleValue: string) {
  return guardRoleIncludesOwner(roleValue)
}

function titleCase(value: string) {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ")
}

function buildPersonalOrgName(input: {
  name?: string | null
  email?: string | null
}) {
  const normalizedName = input.name?.trim()
  if (normalizedName) {
    return `${normalizedName}'s Org`
  }

  const localPart = input.email?.split("@")[0] ?? "Personal"
  const normalized = titleCase(localPart.replace(/[._-]+/g, " ").trim()) || "Personal"
  const suffix = normalized.endsWith("s") ? "' Org" : "'s Org"
  return `${normalized}${suffix}`
}

function normalizeEmailDomainValue(value: string) {
  const normalized = value.trim().toLowerCase().replace(/^@+/, "")
  if (!normalized) {
    return null
  }

  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(normalized)) {
    return null
  }

  return normalized
}

export function normalizeAllowedEmailDomains(input: readonly string[] | null | undefined): {
  domains: AllowedEmailDomains
  invalidDomains: string[]
} {
  if (!input || input.length === 0) {
    return {
      domains: null,
      invalidDomains: [],
    }
  }

  const normalized = new Set<string>()
  const invalidDomains: string[] = []

  for (const value of input) {
    const nextDomain = normalizeEmailDomainValue(value)
    if (!nextDomain) {
      invalidDomains.push(value)
      continue
    }
    normalized.add(nextDomain)
  }

  return {
    domains: normalized.size > 0 ? [...normalized].sort() : null,
    invalidDomains,
  }
}

function getEmailDomain(email: string) {
  const normalized = email.trim().toLowerCase()
  const atIndex = normalized.lastIndexOf("@")
  if (atIndex === -1 || atIndex + 1 >= normalized.length) {
    return null
  }
  return normalized.slice(atIndex + 1)
}

function getEmailLocalPart(email: string) {
  const atIndex = email.indexOf("@")
  return atIndex > 0 ? email.slice(0, atIndex) : email
}

function getEmailDomainName(email: string) {
  const domain = getEmailDomain(email)
  return domain?.split(".")[0] ?? "invited"
}

function getInvitedMemberName(email: string) {
  return `${getEmailLocalPart(email)} ${getEmailDomainName(email)}`.trim()
}

export function isEmailAllowedForOrganization(allowedEmailDomains: readonly string[] | null | undefined, email: string) {
  if (!allowedEmailDomains || allowedEmailDomains.length === 0) {
    return true
  }

  const emailDomain = getEmailDomain(email)
  if (!emailDomain) {
    return false
  }

  return allowedEmailDomains.includes(emailDomain)
}

function normalizeStoredAllowedEmailDomains(value: unknown): AllowedEmailDomains {
  const values = Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : null
  return normalizeAllowedEmailDomains(values).domains
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function parseMetadataRecord(input: OrganizationMetadataInput): Record<string, unknown> {
  if (!input) {
    return {}
  }

  if (typeof input === "string") {
    try {
      const parsed: unknown = JSON.parse(input)
      return isRecord(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }

  return isRecord(input) ? input : {}
}

function serializeMetadataRecord(metadata: Record<string, unknown>) {
  return Object.keys(metadata).length > 0 ? JSON.stringify(metadata) : null
}

export function serializeMemberFacingOrganizationMetadata(input: OrganizationMetadataInput) {
  const metadata = parseMetadataRecord(input)
  if (!("capabilities" in metadata) && !("gatewayIpContacts" in metadata) && !(ORGANIZATION_DELETION_METADATA_KEY in metadata)) {
    return serializeOrganizationMetadata(input)
  }
  const { capabilities: _platformOnly, gatewayIpContacts: _contacts, [ORGANIZATION_DELETION_METADATA_KEY]: _deletionProgress, ...memberFacing } = metadata
  return serializeMetadataRecord(memberFacing)
}

export class OrganizationEmailDomainRestrictionError extends Error {
  readonly emailDomain: string | null
  readonly allowedEmailDomains: string[]

  constructor(email: string, allowedEmailDomains: string[]) {
    const emailDomain = getEmailDomain(email)
    super(
      allowedEmailDomains.length === 1
        ? `This workspace only allows ${allowedEmailDomains[0]} email addresses.`
        : `This workspace only allows email addresses from these domains: ${allowedEmailDomains.join(", ")}.`,
    )
    this.name = "OrganizationEmailDomainRestrictionError"
    this.emailDomain = emailDomain
    this.allowedEmailDomains = allowedEmailDomains
  }
}

async function listMembershipRows(userId: UserId, reader: Pick<typeof db.$primary, "select"> = db) {
  return reader
    .select()
    .from(MemberTable)
    .where(and(eq(MemberTable.userId, userId), isNull(MemberTable.removedAt)))
    .orderBy(asc(MemberTable.createdAt))
}

function getInvitationStatus(invitation: Pick<InvitationRow, "status" | "expiresAt">): InvitationStatus {
  if (invitation.status !== "pending") {
    return invitation.status as Exclude<InvitationStatus, "expired">
  }

  return invitation.expiresAt > new Date() ? "pending" : "expired"
}

async function getInvitationById(invitationIdRaw: string) {
  const tokenRows = await db
    .select()
    .from(InvitationTable)
    .where(eq(InvitationTable.inviteToken, invitationIdRaw))
    .limit(1)

  if (tokenRows[0]) {
    return tokenRows[0]
  }

  let invitationId
  try {
    invitationId = normalizeDenTypeId("invitation", invitationIdRaw)
  } catch {
    return null
  }

  const rows = await db
    .select()
    .from(InvitationTable)
    .where(eq(InvitationTable.id, invitationId))
    .limit(1)

  return rows[0] ?? null
}

export async function listAssignableRoles(_orgId: OrgId): Promise<ReadonlySet<string>> {
  return new Set<string>(ASSIGNABLE_ORGANIZATION_ROLES)
}

async function insertMemberIfMissing(input: {
  organizationId: OrgId
  userId: UserId
  role: string
  email?: string | null
  inviteToken?: string | null
}) {
  const findActiveMember = async (reader: Pick<typeof db.$primary, "select">) => (await reader
    .select()
    .from(MemberTable)
    .where(and(eq(MemberTable.organizationId, input.organizationId), eq(MemberTable.userId, input.userId), isNull(MemberTable.removedAt)))
    .limit(1))[0] ?? null

  const existingMember = await findActiveMember(db) ?? await findActiveMember(db.$primary)
  if (existingMember) {
    await ensureMemberGatewayKey({ organizationId: input.organizationId, memberId: existingMember.id })
    return existingMember
  }

  const invitedMember = await acceptPendingInvitationForBootstrapMembership({
    organizationId: input.organizationId,
    userId: input.userId,
    email: input.email ?? null,
    inviteToken: input.inviteToken,
    defaultRole: input.role,
  })
  if (invitedMember) {
    await ensureMemberGatewayKey({ organizationId: input.organizationId, memberId: invitedMember.id })
    await cache.org.deleteMemberList(input.organizationId)
    await cache.org.deleteMembership({ organizationId: input.organizationId, userId: input.userId })
    return invitedMember
  }

  const removedMember = await findSoftRemovedMemberForUser({
    organizationId: input.organizationId,
    userId: input.userId,
  })
  if (removedMember) {
    return null
  }

  let inserted = false
  try {
    await db.insert(MemberTable).values({
      id: createDenTypeId("member"),
      organizationId: input.organizationId,
      userId: input.userId,
      role: input.role,
      joinedAt: new Date(),
    })
    inserted = true
    await cache.org.deleteMemberList(input.organizationId)
    await cache.org.deleteMembership({ organizationId: input.organizationId, userId: input.userId })
  } catch {}

  const created = await findActiveMember(db.$primary)

  if (!created) {
    throw new Error("failed_to_create_member")
  }
  if (inserted) {
    await runPostOrganizationMemberChangeHooks({ organizationId: input.organizationId, memberId: created.id, change: "added" })
  } else {
    await ensureMemberGatewayKey({ organizationId: input.organizationId, memberId: created.id })
  }
  return created
}

async function findSoftRemovedMemberForUser(input: {
  organizationId: OrgId
  userId: UserId
}) {
  const rows = await db.$primary
    .select()
    .from(MemberTable)
    .where(and(eq(MemberTable.organizationId, input.organizationId), eq(MemberTable.userId, input.userId), isNotNull(MemberTable.removedAt)))
    .limit(1)

  return rows[0] ?? null
}

export async function ensureBootstrapMembershipForOrganization(input: {
  organizationId: OrgId
  userId: UserId
  role: string
  email?: string | null
  inviteToken?: string | null
}) {
  return insertMemberIfMissing(input)
}

export async function acceptPendingInvitationForBootstrapMembership(input: {
  organizationId: OrgId
  userId: UserId
  email: string | null
  inviteToken?: string | null
  defaultRole: string
}) {
  const email = input.email?.trim().toLowerCase()
  if (!email) {
    return null
  }

  const invitationRows = await db
    .select()
    .from(InvitationTable)
    .where(and(
      eq(InvitationTable.organizationId, input.organizationId),
      eq(InvitationTable.status, "pending"),
      gt(InvitationTable.expiresAt, new Date()),
      sql`lower(${InvitationTable.email}) = ${email}`,
      input.inviteToken ? eq(InvitationTable.inviteToken, input.inviteToken) : undefined,
    ))
    .limit(1)

  const invitation = invitationRows.find((row) => (
    row.organizationId === input.organizationId
    && row.status === "pending"
    && row.expiresAt > new Date()
    && row.email.trim().toLowerCase() === email
  )) ?? null
  if (!invitation) {
    return null
  }

  const accepted = await acceptInvitation(invitation, input.userId, { fallbackRole: input.defaultRole })
  return accepted?.status === "accepted" ? accepted.member : null
}

export type ScimInvitationClaim = { memberId: MemberId; invitationId: InvitationRow["id"] }

export async function claimPendingInvitationForScimUser(input: {
  organizationId: OrgId
  userId: UserId
  email: string
}): Promise<ScimInvitationClaim | null> {
  const email = input.email.trim().toLowerCase()
  if (!email) return null

  const now = new Date()
  const [invitation] = await db.$primary
    .select()
    .from(InvitationTable)
    .where(and(
      eq(InvitationTable.organizationId, input.organizationId),
      eq(InvitationTable.status, "pending"),
      gt(InvitationTable.expiresAt, now),
      sql`lower(${InvitationTable.email}) = ${email}`,
    ))
    .limit(1)
  if (!invitation) return null

  return withOrganizationMembershipUsageMutation(input.organizationId, async (tx) => {
    const [currentInvitation] = await tx
      .select()
      .from(InvitationTable)
      .where(and(eq(InvitationTable.id, invitation.id), eq(InvitationTable.organizationId, input.organizationId)))
      .for("update")
    if (!currentInvitation || getInvitationStatus(currentInvitation) !== "pending") return null

    const [placeholder] = await tx
      .select()
      .from(MemberTable)
      .where(and(
        eq(MemberTable.organizationId, input.organizationId),
        eq(MemberTable.inviteId, currentInvitation.id),
        isNull(MemberTable.userId),
        isNull(MemberTable.removedAt),
      ))
      .limit(1)
      .for("update")
    if (!placeholder) return null

    const [provisioned] = await tx
      .select()
      .from(MemberTable)
      .where(and(eq(MemberTable.organizationId, input.organizationId), eq(MemberTable.userId, input.userId), isNull(MemberTable.removedAt)))
      .limit(1)
      .for("update")
    if (!provisioned || provisioned.id === placeholder.id) return null

    await moveUsageMemberAssignments(tx, input.organizationId, provisioned.id, placeholder.id)
    await tx.delete(MemberTable).where(eq(MemberTable.id, provisioned.id))
    await tx
      .update(MemberTable)
      .set({ userId: input.userId, role: provisioned.role, joinedAt: provisioned.joinedAt ?? now })
      .where(eq(MemberTable.id, placeholder.id))
    await tx
      .update(InvitationTable)
      .set({ status: "accepted" })
      .where(and(eq(InvitationTable.id, currentInvitation.id), eq(InvitationTable.status, "pending")))
    await writeLegacyOrChangesInTx(tx, null, {
      organizationId: input.organizationId,
      actorUserId: input.userId,
      action: ORGANIZATION_AUDIT_ACTIONS.scimMemberClaimed,
      payload: { memberId: placeholder.id, invitationId: currentInvitation.id, replacedMemberId: provisioned.id },
    }, [])
    return { memberId: placeholder.id, invitationId: currentInvitation.id }
  }, async (tx) => (await tx
    .select({ id: MemberTable.id })
    .from(MemberTable)
    .where(and(eq(MemberTable.organizationId, input.organizationId), or(eq(MemberTable.userId, input.userId), eq(MemberTable.inviteId, invitation.id)))))
    .map((row) => row.id))
}

export type InvitationProof = { inviteToken: string | null; ssoOrganizationId: OrgId | null }

function invitationProven(input: { emailVerified: boolean; proof?: InvitationProof; invitation: Pick<InvitationRow, "organizationId" | "inviteToken"> }) {
  return input.emailVerified
    || input.proof?.ssoOrganizationId === input.invitation.organizationId
    || Boolean(input.proof?.inviteToken && input.proof.inviteToken === input.invitation.inviteToken)
}

export async function reconcilePendingInvitationsForUser(userId: UserId, proof?: InvitationProof) {
  const userRows = await db.$primary
    .select({ email: AuthUserTable.email, emailVerified: AuthUserTable.emailVerified })
    .from(AuthUserTable)
    .where(eq(AuthUserTable.id, userId))
    .limit(1)
  const email = userRows[0]?.email.trim().toLowerCase()
  if (!email) {
    return 0
  }

  const now = new Date()
  const invitations = await db.$primary
    .select()
    .from(InvitationTable)
    .where(and(
      eq(InvitationTable.status, "pending"),
      gt(InvitationTable.expiresAt, now),
      sql`lower(${InvitationTable.email}) = ${email}`,
    ))
    .limit(20)

  let acceptedCount = 0
  for (const invitation of invitations) {
    if (invitation.status !== "pending" || invitation.expiresAt <= now || invitation.email.trim().toLowerCase() !== email) {
      continue
    }
    if (!invitationProven({ emailVerified: userRows[0].emailVerified, proof, invitation })) {
      continue
    }

    const existingMemberRows = await db.$primary
      .select({ id: MemberTable.id })
      .from(MemberTable)
      .where(and(eq(MemberTable.organizationId, invitation.organizationId), eq(MemberTable.userId, userId), isNull(MemberTable.removedAt)))
      .limit(1)
    if (!existingMemberRows[0]) {
      continue
    }

    const accepted = await acceptInvitation(invitation, userId)
    if (accepted?.status === "accepted") {
      acceptedCount += 1
    }
  }

  return acceptedCount
}

async function acceptInvitation(invitation: InvitationRow, userId: UserId, options?: { fallbackRole?: string }) {
  const accepted = await acceptInvitationRecord(invitation, userId, options)
  if (accepted?.status === "accepted" && accepted.newlyAccepted) {
    await runPostOrganizationMemberChangeHooks({
      organizationId: accepted.invitation.organizationId,
      memberId: accepted.member.id,
      change: "added",
    })
    captureProductEvent({
      event: "den_invite_accepted",
      organizationId: accepted.invitation.organizationId,
      actor: { userId },
      properties: {
        role: inviteRoleForAnalytics(accepted.invitation.role),
        seconds_since_invite: Math.max(0, Math.round((Date.now() - accepted.invitation.createdAt.getTime()) / 1000)),
      },
    })
  }
  return accepted
}

async function acceptInvitationRecord(invitation: InvitationRow, userId: UserId, options?: { fallbackRole?: string }) {
  const scimConnections = await db
    .select({ id: ScimProviderTable.id })
    .from(ScimProviderTable)
    .where(eq(ScimProviderTable.organizationId, invitation.organizationId))
    .limit(1)
  if (scimConnections[0]) {
    const tombstones = await db
      .select({ id: ScimUserTombstoneTable.id })
      .from(ScimUserTombstoneTable)
      .where(and(
        eq(ScimUserTombstoneTable.organizationId, invitation.organizationId),
        eq(ScimUserTombstoneTable.email, invitation.email.trim().toLowerCase()),
      ))
      .limit(1)
    if (tombstones[0]) {
      logger.info("skipped invitation acceptance for SCIM-deprovisioned member", {
        organization_id: invitation.organizationId,
        invitation_id: invitation.id,
      })
      return { status: "scim_deprovisioned" as const, invitation }
    }
  }

  const inviterMayAssignAdminTeam = invitation.teamId && invitation.orgMemberId
    ? (await resolvePermissionsForMember({ organizationId: invitation.organizationId, memberId: invitation.orgMemberId })).has("teams.manage_admin")
    : false
  return withOrganizationMembershipUsageMutation(invitation.organizationId, async (tx) => {
    const lockedInvitations = await tx
      .select()
      .from(InvitationTable)
      .where(and(
        eq(InvitationTable.id, invitation.id),
        eq(InvitationTable.organizationId, invitation.organizationId),
      ))
      .for("update")
    const currentInvitation = lockedInvitations[0] ?? null
    if (!currentInvitation) {
      return null
    }

    const existingMemberRows = await tx
      .select()
      .from(MemberTable)
      .where(and(eq(MemberTable.organizationId, currentInvitation.organizationId), eq(MemberTable.userId, userId), isNull(MemberTable.removedAt)))
      .limit(1)
      .for("update")
    const existingMember = existingMemberRows[0] ?? null
    const invitationStatus = getInvitationStatus(currentInvitation)
    if (invitationStatus !== "pending") {
      return invitationStatus === "accepted" && existingMember
        ? { status: "accepted" as const, invitation: currentInvitation, member: existingMember, newlyAccepted: false }
        : null
    }

    const role = assignableOrganizationRole(currentInvitation.role)
      ?? (options?.fallbackRole ? assignableOrganizationRole(options.fallbackRole) : null)
      ?? ORGANIZATION_MEMBER_ROLE
    const joinedAt = new Date()
    const invitedMemberRows = await tx
      .select()
      .from(MemberTable)
      .where(and(eq(MemberTable.inviteId, currentInvitation.id), eq(MemberTable.organizationId, currentInvitation.organizationId), isNull(MemberTable.removedAt)))
      .limit(1)
      .for("update")
    const invitedMember = invitedMemberRows[0] ?? null
    const removedMemberRows = existingMember
      ? []
      : await tx
          .select()
          .from(MemberTable)
          .where(and(eq(MemberTable.organizationId, currentInvitation.organizationId), eq(MemberTable.userId, userId), isNotNull(MemberTable.removedAt)))
          .limit(1)
          .for("update")
    const removedMember = removedMemberRows[0] ?? null
    let member = existingMember

    if (existingMember && invitedMember) {
      const existingJoinedAt = existingMember.joinedAt ?? joinedAt
      const existingRole = roleIncludesOwner(existingMember.role) ? existingMember.role : role
      await tx
        .update(MemberTable)
        .set({ role: existingRole, joinedAt: existingJoinedAt })
        .where(eq(MemberTable.id, existingMember.id))
      if (invitedMember.id !== existingMember.id) {
        await moveUsageMemberAssignments(tx, currentInvitation.organizationId, invitedMember.id, existingMember.id)
        await tx.delete(MemberTable).where(eq(MemberTable.id, invitedMember.id))
      }
      member = { ...existingMember, role: existingRole, joinedAt: existingJoinedAt }
    }

    if (!member && removedMember && invitedMember) {
      await tx
        .update(MemberTable)
        .set({ userId: null })
        .where(eq(MemberTable.id, removedMember.id))
      await tx
        .update(MemberTable)
        .set({ userId, role, joinedAt })
        .where(eq(MemberTable.id, invitedMember.id))
      member = {
        ...invitedMember,
        userId,
        role,
        joinedAt,
      }
    }

    if (!member && removedMember) {
      const memberId = createDenTypeId("member")
      await tx
        .update(MemberTable)
        .set({ userId: null })
        .where(eq(MemberTable.id, removedMember.id))
      await tx.insert(MemberTable).values({
        id: memberId,
        organizationId: currentInvitation.organizationId,
        userId,
        role,
        joinedAt,
        inviteId: currentInvitation.id,
        invitedByOrgMember: currentInvitation.orgMemberId,
      })
      const createdMembers = await tx
        .select()
        .from(MemberTable)
        .where(eq(MemberTable.id, memberId))
        .limit(1)
      member = createdMembers[0]
      if (!member) {
        throw new Error("failed_to_create_member")
      }
    }

    if (!member && invitedMember) {
      await tx
        .update(MemberTable)
        .set({ userId, role, joinedAt })
        .where(eq(MemberTable.id, invitedMember.id))
      member = { ...invitedMember, userId, role, joinedAt }
    }

    if (!member) {
      const memberId = createDenTypeId("member")
      await tx.insert(MemberTable).values({
        id: memberId,
        organizationId: currentInvitation.organizationId,
        userId,
        role,
        joinedAt,
        inviteId: currentInvitation.id,
        invitedByOrgMember: currentInvitation.orgMemberId,
      })
      const createdMembers = await tx
        .select()
        .from(MemberTable)
        .where(eq(MemberTable.id, memberId))
        .limit(1)
      member = createdMembers[0]
      if (!member) {
        throw new Error("failed_to_create_member")
      }
    }

    if (currentInvitation.teamId) {
      const teams = await tx
        .select({ id: TeamTable.id, grantsOrganizationAdmin: TeamTable.grantsOrganizationAdmin })
        .from(TeamTable)
        .where(and(
          eq(TeamTable.id, currentInvitation.teamId),
          eq(TeamTable.organizationId, currentInvitation.organizationId),
        ))
        .limit(1)

      if (teams[0]) {
        const existingTeamMember = await tx
          .select({ id: TeamMemberTable.id })
          .from(TeamMemberTable)
          .where(and(eq(TeamMemberTable.teamId, currentInvitation.teamId), eq(TeamMemberTable.orgMembershipId, member.id)))
          .limit(1)

        const inviterId = currentInvitation.orgMemberId
        const mayAssignTeam = !teams[0].grantsOrganizationAdmin || (
          inviterMayAssignAdminTeam
          && inviterId !== null
          && inviterId === invitation.orgMemberId
          && (await resolvePermissionsForMember({ organizationId: currentInvitation.organizationId, memberId: inviterId, database: tx })).has("teams.manage_admin")
        )
        const scimTeams = await getScimManagedTeamIds(currentInvitation.organizationId, tx)
        if (!existingTeamMember[0] && mayAssignTeam && !scimTeams.has(teams[0].id)) {
          await tx.insert(TeamMemberTable).values({
            id: createDenTypeId("teamMember"),
            teamId: currentInvitation.teamId,
            orgMembershipId: member.id,
          })
        }
      }
    }

    await tx
      .update(InvitationTable)
      .set({ status: "accepted" })
      .where(and(eq(InvitationTable.id, currentInvitation.id), eq(InvitationTable.status, "pending")))

    return { status: "accepted" as const, invitation: currentInvitation, member, newlyAccepted: true }
  }, async (tx) => (await tx.select({ id: MemberTable.id }).from(MemberTable).where(and(eq(MemberTable.organizationId, invitation.organizationId), or(eq(MemberTable.userId, userId), eq(MemberTable.inviteId, invitation.id))))).map((row) => row.id))
}

export async function acceptInvitationForUser(input: {
  userId: UserId
  email: string
  emailVerified: boolean
  invitationId: string | null
  beforeEffect?: (invitation: InvitationRow) => Promise<boolean>
}): Promise<AcceptInvitationForUserResult | null> {
  if (!input.invitationId) {
    return null
  }

  const invitation = await getInvitationById(input.invitationId)

  if (!invitation) {
    return null
  }

  if (invitation.email.trim().toLowerCase() !== input.email.trim().toLowerCase()) {
    return null
  }

  if (!invitationProven({ emailVerified: input.emailVerified, proof: { inviteToken: input.invitationId, ssoOrganizationId: null }, invitation })) {
    return null
  }

  if (input.beforeEffect && !(await input.beforeEffect(invitation))) {
    return { status: "blocked", invitation }
  }

  const invitationStatus = getInvitationStatus(invitation)
  if (invitationStatus !== "pending") {
    if (invitationStatus === "accepted") {
      const memberRows = await db
        .select()
        .from(MemberTable)
        .where(and(eq(MemberTable.organizationId, invitation.organizationId), eq(MemberTable.userId, input.userId), isNull(MemberTable.removedAt)))
        .limit(1)
      const member = memberRows[0]
      if (member) {
        return {
          status: "accepted",
          invitation,
          member,
        }
      }

      const removedMember = await findSoftRemovedMemberForUser({
        organizationId: invitation.organizationId,
        userId: input.userId,
      })
      if (removedMember) {
        return {
          status: "membership_removed",
          invitation,
        }
      }
    }

    return null
  }

  const organizationRows = await db
    .select({ allowedEmailDomains: OrganizationTable.allowedEmailDomains })
    .from(OrganizationTable)
    .where(eq(OrganizationTable.id, invitation.organizationId))
    .limit(1)

  const allowedEmailDomains = normalizeStoredAllowedEmailDomains(organizationRows[0]?.allowedEmailDomains)
  if (!isEmailAllowedForOrganization(allowedEmailDomains, input.email)) {
    throw new OrganizationEmailDomainRestrictionError(input.email, allowedEmailDomains ?? [])
  }

  const accepted = await acceptInvitation(invitation, input.userId)
  if (!accepted) {
    const currentInvitation = await getInvitationById(input.invitationId)
    if (currentInvitation && getInvitationStatus(currentInvitation) === "accepted") {
      const removedMember = await findSoftRemovedMemberForUser({
        organizationId: currentInvitation.organizationId,
        userId: input.userId,
      })
      if (removedMember) {
        return {
          status: "membership_removed",
          invitation: currentInvitation,
        }
      }
    }
    return null
  }
  if (accepted.status === "scim_deprovisioned") {
    return accepted
  }
  return {
    status: "accepted",
    invitation: accepted.invitation,
    member: accepted.member,
  }
}

export async function getInvitationPreview(invitationIdRaw: string): Promise<InvitationPreview | null> {
  const invitation = await getInvitationById(invitationIdRaw)
  if (!invitation) {
    return null
  }

  const rows = await db
    .select({
      invitation: {
        id: InvitationTable.id,
        email: InvitationTable.email,
        role: InvitationTable.role,
        status: InvitationTable.status,
        expiresAt: InvitationTable.expiresAt,
        createdAt: InvitationTable.createdAt,
      },
      organization: {
        id: OrganizationTable.id,
        name: OrganizationTable.name,
        slug: OrganizationTable.slug,
        logo: OrganizationTable.logo,
        metadata: OrganizationTable.metadata,
        allowedEmailDomains: OrganizationTable.allowedEmailDomains,
      },
    })
    .from(InvitationTable)
    .innerJoin(OrganizationTable, eq(InvitationTable.organizationId, OrganizationTable.id))
    .where(eq(InvitationTable.id, invitation.id))
    .limit(1)

  const row = rows[0]
  if (!row) {
    return null
  }

  const organizationMetadata = normalizeOrganizationMetadata(row.organization.metadata).metadata

  return {
    invitation: {
      ...row.invitation,
      status: getInvitationStatus(row.invitation),
    },
    organization: {
      id: row.organization.id,
      name: row.organization.name,
      slug: row.organization.slug,
      allowedEmailDomains: normalizeStoredAllowedEmailDomains(row.organization.allowedEmailDomains),
      branding: {
        appName: typeof organizationMetadata.brandAppName === "string" ? organizationMetadata.brandAppName : "OpenWork",
        logoUrl: typeof organizationMetadata.brandLogoUrl === "string" ? organizationMetadata.brandLogoUrl : row.organization.logo,
        iconUrl: typeof organizationMetadata.brandIconUrl === "string" ? organizationMetadata.brandIconUrl : null,
      },
    },
  }
}

async function createOrganizationRecord(input: {
  userId: UserId
  name: string
  slug?: string
  logo?: string | null
  metadata?: Record<string, unknown> | null
  enforceCreateLimit?: boolean
  kind: ProductEvents["den_organization_created"]["kind"]
}) {
  const organizationId = createDenTypeId("organization")
  const metadata =
    input.metadata ?? {
      limits: {
        members: DEFAULT_ORGANIZATION_LIMITS.members,
        workers: DEFAULT_ORGANIZATION_LIMITS.workers,
      },
    }

  const ownerMemberId = createDenTypeId("member")
  await db.transaction(async (tx) => {
    if (input.enforceCreateLimit) await assertWorkspaceCreateAllowed(tx, input.userId)
    await tx.insert(OrganizationTable).values({
      id: organizationId,
      name: input.name,
      slug: input.slug ?? organizationId,
      logo: input.logo ?? null,
      metadata,
    })
    await tx.insert(MemberTable).values({
      id: ownerMemberId,
      organizationId,
      userId: input.userId,
      role: "owner",
    })
    await recordFreeAutoFounder(tx, organizationId, input.userId)
  })
  await ensureMemberGatewayKey({ organizationId, memberId: ownerMemberId })

  await ensureDefaultDesktopPolicyForOrganization({
    organizationId,
    createdByOrgMemberId: ownerMemberId,
  })

  captureProductEvent({
    event: "den_organization_created",
    organizationId,
    actor: { userId: input.userId },
    properties: { kind: input.kind },
  })

  return organizationId
}

export async function getSingletonOrganization(reader: Pick<typeof db.$primary, "select"> = db) {
  const rows = await reader
    .select()
    .from(OrganizationTable)
    .where(eq(OrganizationTable.slug, env.singleOrg.slug))
    .limit(1)

  return rows[0] ?? null
}

export async function singletonHasActiveOwner() {
  const organization = await getSingletonOrganization(db.$primary)
  return organization !== null && await countActiveOwners(organization.id) > 0
}

export async function getSingletonSsoStatus() {
  const organization = await getSingletonOrganization()
  const organizationSlug = organization?.slug || env.singleOrg.slug
  const fallbackSignInPath = `/sso/${encodeURIComponent(organizationSlug)}`

  if (!organization) {
    return {
      configured: false,
      organizationSlug,
      signInPath: fallbackSignInPath,
    }
  }

  const rows = await db
    .select({ signInPath: SsoConnectionTable.signInPath })
    .from(SsoConnectionTable)
    .innerJoin(SsoProviderTable, and(
      eq(SsoConnectionTable.providerId, SsoProviderTable.providerId),
      eq(SsoConnectionTable.organizationId, SsoProviderTable.organizationId),
      eq(SsoProviderTable.domainVerified, true),
    ))
    .where(and(
      eq(SsoConnectionTable.organizationId, organization.id),
      eq(SsoConnectionTable.status, "enabled"),
    ))
    .limit(1)
  const signInPath = rows[0]?.signInPath || fallbackSignInPath

  return {
    configured: Boolean(rows[0]),
    organizationSlug,
    signInPath,
  }
}

async function countActiveOwners(organizationId: OrgId) {
  const rows = await db
    .select({ role: MemberTable.role, email: AuthUserTable.email })
    .from(MemberTable)
    .leftJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(eq(MemberTable.organizationId, organizationId), isNull(MemberTable.removedAt)))

  return rows.filter((row) => roleIncludesOwner(row.role) && !isDeploymentPrincipalEmail(row.email)).length
}

export async function claimFirstDeploymentOwner(organizationId: OrgId, userId: UserId, email: string, verifiedOidc?: { subject: string; providerId: string }) {
  if (env.features.deployment !== "self_hosted" || env.orgMode !== "single_org") return
  if (!env.singleOrg.ownerEmails.includes(email.trim().toLowerCase())) return
  const capture = currentAuditChangeCapture(organizationId)
  const claimed = await withOrganizationTeamMutation(organizationId, async (tx) => {
    const rows = await tx
      .select({ member: MemberTable, email: AuthUserTable.email, verified: AuthUserTable.emailVerified })
      .from(MemberTable)
      .leftJoin(AuthUserTable, eq(MemberTable.userId, AuthUserTable.id))
      .where(and(eq(MemberTable.organizationId, organizationId), isNull(MemberTable.removedAt)))
      .for("update")
    const owners = rows.filter(({ member }) => roleIncludesOwner(member.role))
    if (owners.length !== 1 || !isDeploymentPrincipalEmail(owners[0].email)) return false
    const target = rows.find(({ member }) => member.userId === userId)
    if (!target || target.email?.toLowerCase() !== email.toLowerCase() || !target.member.inviteId || target.member.role !== ORGANIZATION_ADMIN_ROLE) return false
    if (env.bootstrapOidc || !target.verified) {
      if (!verifiedOidc || env.bootstrapOidc?.subject !== verifiedOidc.subject) return false
      const accounts = await tx.select({ subject: AuthAccountTable.accountId, provider: AuthAccountTable.providerId })
        .from(AuthAccountTable).where(eq(AuthAccountTable.userId, userId)).for("update")
      if (accounts.length !== 1 || accounts[0].provider !== verifiedOidc.providerId || accounts[0].subject !== verifiedOidc.subject) return false
    }
    await tx.update(MemberTable).set({ role: "owner" }).where(eq(MemberTable.id, target.member.id))
    await appendDomainChanges(tx, capture, [memberRoleUpdatedEvent(organizationId, target.member, "owner")])
    return target.member.id
  })
  if (!claimed) return
  await cache.org.deleteMemberList(organizationId)
  await cache.org.deleteMembership({ organizationId, userId })
  await revokeOrganizationApiKeysForMember({ organizationId, orgMembershipId: claimed, userId, reason: "member_role_changed" })
}

export async function ensureSingletonOrganizationForUser(userId: UserId, options?: { forceOwner?: boolean; invitationProof?: InvitationProof }) {
  const readUser = async (reader: Pick<typeof db.$primary, "select">) => (await reader
    .select({
      email: AuthUserTable.email,
      emailVerified: AuthUserTable.emailVerified,
    })
    .from(AuthUserTable)
    .where(eq(AuthUserTable.id, userId))
    .limit(1))[0] ?? null
  const replicaUser = await readUser(db)
  const user = replicaUser?.emailVerified ? replicaUser : await readUser(db.$primary)
  const userEmail = user?.email
  if (!userEmail?.trim() || isPreclaimAgentEmail(userEmail)) return null

  let organization = await getSingletonOrganization() ?? await getSingletonOrganization(db.$primary)
  if (!organization) {
    if (env.bootstrapOidc && !isDeploymentPrincipalEmail(userEmail)) return null
    if (!options?.forceOwner && !isSingleOrgOwnerEmailEligible({
      email: userEmail,
      ownerEmails: env.singleOrg.ownerEmails,
    })) {
      return null
    }

    try {
      const organizationId = await createOrganizationRecord({
        userId,
        name: env.singleOrg.name,
        slug: env.singleOrg.slug,
        kind: "singleton",
      })
      return organizationId
    } catch {
      organization = await getSingletonOrganization(db.$primary)
      if (!organization) {
        throw new Error("failed_to_create_single_org")
      }
    }
  }

  if (await isScimDeprovisionedIdentity({ organizationId: organization.id, userId, email: userEmail })) {
    return null
  }

  const activeOwnerCount = await countActiveOwners(organization.id)
  const role = options?.forceOwner && activeOwnerCount === 0
    ? "owner"
    : resolveSingleOrgMembershipRole({
        activeOwnerCount,
        email: userEmail,
        ownerEmails: env.singleOrg.ownerEmails,
      })
  if (!role) {
    return null
  }

  const emailProven = user.emailVerified || options?.invitationProof?.ssoOrganizationId === organization.id
  const inviteToken = emailProven ? null : options?.invitationProof?.inviteToken ?? null
  const member = await ensureBootstrapMembershipForOrganization({
    organizationId: organization.id,
    userId,
    role: env.bootstrapOidc && role === "owner" && !isDeploymentPrincipalEmail(userEmail) ? "member" : role,
    email: emailProven || inviteToken ? userEmail : null,
    inviteToken,
  })
  if (!member) {
    return null
  }

  if (role === "owner" && member.role === ORGANIZATION_ADMIN_ROLE) {
    await claimFirstDeploymentOwner(organization.id, userId, userEmail)
  }

  await ensureDefaultDesktopPolicyForOrganization({
    organizationId: organization.id,
    createdByOrgMemberId: member.id,
  })

  return organization.id
}

export async function ensureUserOrgAccess(input: {
  userId: UserId
  invitationProof?: InvitationProof
}) {
  if (env.orgMode === "single_org") {
    return ensureSingletonOrganizationForUser(input.userId, { invitationProof: input.invitationProof })
  }

  const memberships = await listMembershipRows(input.userId)
  if (memberships.length > 0) {
    return memberships[0].organizationId
  }

  return null
}

export async function ensurePersonalOrganizationForUser(userId: UserId) {
  const existingOrgId = await ensureUserOrgAccess({ userId })
  if (existingOrgId) {
    return existingOrgId
  }

  if (env.orgMode === "single_org") {
    return null
  }

  const [primaryMembership] = await listMembershipRows(userId, db.$primary)
  if (primaryMembership) {
    return primaryMembership.organizationId
  }

  const userRows = await db.$primary
    .select({
      name: AuthUserTable.name,
      email: AuthUserTable.email,
    })
    .from(AuthUserTable)
    .where(eq(AuthUserTable.id, userId))
    .limit(1)

  const user = userRows[0]
  const organizationId = await createOrganizationRecord({
    userId,
    name: buildPersonalOrgName({
      name: user?.name,
      email: user?.email,
    }),
    kind: "personal",
  })

  return organizationId
}

export async function createOrganizationForUser(input: {
  userId: UserId
  name: string
  enforceCreateLimit?: boolean
}) {
  return createOrganizationRecord({
    userId: input.userId,
    name: input.name.trim(),
    enforceCreateLimit: input.enforceCreateLimit,
    kind: "created",
  })
}

export async function updateOrganizationName(input: {
  organizationId: OrgId
  name: string
}) {
  return updateOrganizationSettings({
    organizationId: input.organizationId,
    name: input.name,
  })
}

export async function updateOrganizationSettings(input: {
  organizationId: OrgId
  name?: string
  allowedEmailDomains?: readonly string[] | null
  desktopUpdateMode?: DesktopUpdateMode
  allowedDesktopVersions?: readonly string[] | null
  requireSso?: boolean
  restrictDomainToSso?: boolean
  sessionLengthHours?: SessionLengthHours
  maxSessionLengthDays?: MaxSessionLengthDays
  adminReauthMinutes?: AdminReauthMinutes
  brandAppName?: string | null
  brandLogoUrl?: string | null
  brandIconUrl?: string | null
  brandLogoAsset?: ManagedBrandAssetMetadata | null
  brandIconAsset?: ManagedBrandAssetMetadata | null
  brandAccentColor?: string | null
}) {
  const nextName = typeof input.name === "string" ? input.name.trim() : null
  if (typeof input.name === "string" && !nextName) {
    return null
  }

  const organization = await db.transaction(async (tx) => {
    const updates: Partial<typeof OrganizationTable.$inferInsert> = {}
    if (nextName) {
      updates.name = nextName
    }
    if (input.allowedEmailDomains !== undefined) {
      updates.allowedEmailDomains = normalizeAllowedEmailDomains(input.allowedEmailDomains).domains
    }
    if (input.desktopUpdateMode !== undefined || input.allowedDesktopVersions !== undefined || input.requireSso !== undefined || input.restrictDomainToSso !== undefined || input.sessionLengthHours !== undefined || input.maxSessionLengthDays !== undefined || input.adminReauthMinutes !== undefined || input.brandAppName !== undefined || input.brandLogoUrl !== undefined || input.brandIconUrl !== undefined || input.brandLogoAsset !== undefined || input.brandIconAsset !== undefined || input.brandAccentColor !== undefined) {
      const rows = await tx
        .select({ metadata: OrganizationTable.metadata })
        .from(OrganizationTable)
        .where(eq(OrganizationTable.id, input.organizationId))
        .limit(1)
        .for("update")

      const existingOrganization = rows[0]
      if (!existingOrganization) {
        return null
      }

      const nextMetadata: Record<string, unknown> = {
        ...normalizeOrganizationMetadata(existingOrganization.metadata).metadata,
      }

      if (input.desktopUpdateMode !== undefined) nextMetadata.desktopUpdateMode = input.desktopUpdateMode
      if (input.allowedDesktopVersions !== undefined) {
        if (input.allowedDesktopVersions === null) {
          delete nextMetadata.allowedDesktopVersions
        } else {
          nextMetadata.allowedDesktopVersions = input.allowedDesktopVersions
        }
      }

      if (input.requireSso !== undefined) {
        nextMetadata.requireSso = input.requireSso
      }

      if (input.restrictDomainToSso !== undefined) {
        nextMetadata.restrictDomainToSso = input.restrictDomainToSso
      }

      if (input.sessionLengthHours !== undefined) {
        nextMetadata.sessionLengthHours = input.sessionLengthHours
      }

      if (input.maxSessionLengthDays !== undefined) {
        nextMetadata.maxSessionLengthDays = input.maxSessionLengthDays
      }

      if (input.adminReauthMinutes !== undefined) {
        nextMetadata.adminReauthMinutes = input.adminReauthMinutes
      }

      if (input.brandAppName !== undefined) {
        if (input.brandAppName === null) {
          delete nextMetadata.brandAppName
        } else {
          nextMetadata.brandAppName = input.brandAppName
        }
      }

      if (input.brandLogoUrl !== undefined) {
        if (input.brandLogoUrl === null) {
          delete nextMetadata.brandLogoUrl
        } else {
          nextMetadata.brandLogoUrl = input.brandLogoUrl
        }
        if (input.brandLogoAsset === undefined) {
          delete nextMetadata.brandLogoAsset
        }
      }

      if (input.brandIconUrl !== undefined) {
        if (input.brandIconUrl === null) {
          delete nextMetadata.brandIconUrl
        } else {
          nextMetadata.brandIconUrl = input.brandIconUrl
        }
        if (input.brandIconAsset === undefined) {
          delete nextMetadata.brandIconAsset
        }
      }

      if (input.brandLogoAsset !== undefined) {
        if (input.brandLogoAsset === null) {
          delete nextMetadata.brandLogoAsset
        } else {
          nextMetadata.brandLogoAsset = input.brandLogoAsset
        }
      }

      if (input.brandIconAsset !== undefined) {
        if (input.brandIconAsset === null) {
          delete nextMetadata.brandIconAsset
        } else {
          nextMetadata.brandIconAsset = input.brandIconAsset
        }
      }

      if (input.brandAccentColor !== undefined) {
        if (input.brandAccentColor === null) {
          delete nextMetadata.brandAccentColor
        } else {
          nextMetadata.brandAccentColor = input.brandAccentColor
        }
      }

      updates.metadata = normalizeOrganizationMetadata(nextMetadata).metadata
    }

    if (Object.keys(updates).length === 0) {
      return null
    }

    await tx
      .update(OrganizationTable)
      .set(updates)
      .where(eq(OrganizationTable.id, input.organizationId))

    const rows = await tx
      .select()
      .from(OrganizationTable)
      .where(eq(OrganizationTable.id, input.organizationId))
      .limit(1)

    return rows[0] ?? null
  })
  if (organization) await cache.inventory.bump([input.organizationId])
  return organization
}

export async function setSessionActiveOrganization(sessionId: SessionId, organizationId: OrgId | null) {
  await db
    .update(AuthSessionTable)
    .set({ activeOrganizationId: organizationId })
    .where(eq(AuthSessionTable.id, sessionId))

  const rows = await db.$primary
    .select({ token: AuthSessionTable.token })
    .from(AuthSessionTable)
    .where(eq(AuthSessionTable.id, sessionId))
    .limit(1)
  const session = rows[0]
  if (session) {
    await cache.auth.deleteSession(session.token)
  }
  await cache.auth.deleteSessionId(sessionId)
}

export async function listUserOrgs(userId: UserId, reader: Pick<typeof db.$primary, "select"> = db) {
  const memberships = await reader
    .select({
      membershipId: MemberTable.id,
      role: MemberTable.role,
      sandboxOrganizationId: SandboxOrganizationTable.organizationId,
      organization: {
        id: OrganizationTable.id,
        name: OrganizationTable.name,
        slug: OrganizationTable.slug,
        logo: OrganizationTable.logo,
        allowedEmailDomains: OrganizationTable.allowedEmailDomains,
        metadata: OrganizationTable.metadata,
        createdAt: OrganizationTable.createdAt,
        updatedAt: OrganizationTable.updatedAt,
      },
    })
    .from(MemberTable)
    .innerJoin(OrganizationTable, eq(MemberTable.organizationId, OrganizationTable.id))
    .leftJoin(SandboxOrganizationTable, eq(SandboxOrganizationTable.organizationId, OrganizationTable.id))
    .where(and(eq(MemberTable.userId, userId), isNull(MemberTable.removedAt)))
    .orderBy(asc(MemberTable.createdAt))

  const organizationIds = memberships.map((row) => row.organization.id)
  const memberCounts = new Map<OrgId, number>()
  if (organizationIds.length > 0) {
    const counts = await reader
      .select({
        organizationId: MemberTable.organizationId,
        memberCount: count(),
      })
      .from(MemberTable)
      .where(and(inArray(MemberTable.organizationId, organizationIds), peopleMemberCondition()))
      .groupBy(MemberTable.organizationId)
    for (const row of counts) {
      memberCounts.set(row.organizationId, row.memberCount)
    }
  }

  return Promise.all(memberships.map(async (row) => {
    const adminTeams = await listMemberAdminTeams({ organizationId: row.organization.id, memberId: row.membershipId })
    return {
      id: row.organization.id,
      name: row.organization.name,
      slug: row.organization.slug,
      logo: row.organization.logo,
      allowedEmailDomains: normalizeStoredAllowedEmailDomains(row.organization.allowedEmailDomains),
      metadata: serializeMemberFacingOrganizationMetadata(row.organization.metadata),
      role: effectiveOrganizationRole(row.role, adminTeams),
      directRole: row.role,
      adminTeams,
      orgMemberId: row.membershipId,
      membershipId: row.membershipId,
      memberCount: memberCounts.get(row.organization.id) ?? 0,
      planTier: parseOrganizationPlan(row.organization.metadata).tier,
      isSandbox: row.sandboxOrganizationId !== null,
      createdAt: row.organization.createdAt,
      updatedAt: row.organization.updatedAt,
    } satisfies UserOrgSummary
  }))
}

export async function resolveUserOrganizations(input: {
  activeOrganizationId?: string | null
  userId: UserId
  reader?: Pick<typeof db.$primary, "select">
}) {
  const visibleOrgs = await listUserOrgs(input.userId, input.reader)
  const orgs = env.orgMode === "single_org"
    ? visibleOrgs.filter((org) => org.slug === env.singleOrg.slug)
    : visibleOrgs

  const availableOrgIds = new Set(orgs.map((org) => org.id))

  let activeOrgId: OrgId | null = null
  if (input.activeOrganizationId) {
    try {
      const normalized = normalizeDenTypeId("organization", input.activeOrganizationId)
      if (availableOrgIds.has(normalized)) {
        activeOrgId = normalized
      }
    } catch {
      activeOrgId = null
    }
  }

  if (!activeOrgId && orgs.length === 1) {
    activeOrgId = orgs[0].id
  }

  const activeOrg = orgs.find((org) => org.id === activeOrgId) ?? null

  return {
    orgs,
    activeOrgId,
    activeOrgSlug: activeOrg?.slug ?? null,
  }
}

export async function getOrganizationContextForUser(input: {
  userId: UserId
  organizationId: OrgId
}) {
  const organizationRead = await readOrganizationForAuthorization(input.organizationId)
  if (!organizationRead) {
    return null
  }
  const { organization } = organizationRead

  const loadCurrentMember = async () => {
    if (!shouldReadFromPrimary()) {
      const cached = await cache.org.membership({ organizationId: organization.id, userId: input.userId })
      if (!cached) return null
      if (cached.createdAt !== undefined && cached.joinedAt !== undefined && cached.openworkWeb !== undefined) {
        return {
          id: cached.id,
          userId: input.userId,
          role: cached.role,
          createdAt: cached.createdAt,
          joinedAt: cached.joinedAt,
          openworkWeb: cached.openworkWeb,
        }
      }
    }
    const rows = await db
      .select({
        id: MemberTable.id,
        userId: MemberTable.userId,
        role: MemberTable.role,
        createdAt: MemberTable.createdAt,
        joinedAt: MemberTable.joinedAt,
        openworkWeb: MemberTable.openworkWeb,
      })
      .from(MemberTable)
      .where(and(eq(MemberTable.organizationId, organization.id), eq(MemberTable.userId, input.userId), isNull(MemberTable.removedAt)))
      .limit(1)
    return rows[0] ?? null
  }

  const [currentMember, features] = await Promise.all([
    loadCurrentMember(),
    getOrganizationFeatures(organization.id, { userId: input.userId }),
  ])

  if (!currentMember) {
    return null
  }

  if (!currentMember.userId) {
    return null
  }

  rememberMemberTeamMembershipRevision({
    organizationId: organization.id,
    memberId: currentMember.id,
    revision: organization.teamMembershipRevision,
  })

  const currentAdminTeams = await listMemberAdminTeams({
    organizationId: organization.id,
    memberId: currentMember.id,
    teamMembershipRevision: organization.teamMembershipRevision,
  })

  return {
    organization: {
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      logo: organization.logo,
      allowedEmailDomains: normalizeStoredAllowedEmailDomains(organization.allowedEmailDomains),
      metadata: serializeOrganizationMetadata(organization.metadata),
      createdAt: organization.createdAt,
      updatedAt: organization.updatedAt,
    },
    features,
    currentMember: {
      id: currentMember.id,
      userId: currentMember.userId,
      role: effectiveOrganizationRole(currentMember.role, currentAdminTeams),
      directRole: currentMember.role,
      adminTeams: currentAdminTeams,
      createdAt: currentMember.createdAt,
      joinedAt: currentMember.joinedAt,
      isOwner: roleIncludesOwner(currentMember.role),
      openworkWeb: currentMember.openworkWeb,
    },
  } satisfies OrganizationContext
}

export async function loadOrganizationDirectory(organizationId: OrgId): Promise<OrganizationDirectory> {
  const [members, invitations, teams, adminGrants] = await Promise.all([
    cache.org.members(organizationId),
    db
      .select({
        id: InvitationTable.id,
        email: InvitationTable.email,
        role: InvitationTable.role,
        status: InvitationTable.status,
        expiresAt: InvitationTable.expiresAt,
        createdAt: InvitationTable.createdAt,
      })
      .from(InvitationTable)
      .where(eq(InvitationTable.organizationId, organizationId))
      .orderBy(asc(InvitationTable.createdAt)),
    listOrganizationTeams(organizationId),
    listOrganizationAdminTeamGrants(organizationId),
  ])

  return {
    members: members.map((member) => {
      const adminTeams = adminGrants
        .filter((grant) => grant.memberId === member.id)
        .map(({ id, name }) => ({ id, name }))
      return { ...member, adminTeams, effectiveRole: effectiveOrganizationRole(member.role, adminTeams) }
    }),
    invitations,
    teams,
  }
}

async function listOrganizationTeams(organizationId: OrgId) {
  const teams = await db
    .select({
      id: TeamTable.id,
      name: TeamTable.name,
      createdAt: TeamTable.createdAt,
      updatedAt: TeamTable.updatedAt,
      grantsOrganizationAdmin: TeamTable.grantsOrganizationAdmin,
    })
    .from(TeamTable)
    .where(eq(TeamTable.organizationId, organizationId))
    .orderBy(asc(TeamTable.createdAt))

  if (teams.length === 0) {
    return []
  }

  const [memberships, scimManagedTeamIds] = await Promise.all([
    db
      .select({
        teamId: TeamMemberTable.teamId,
        orgMembershipId: TeamMemberTable.orgMembershipId,
      })
      .from(TeamMemberTable)
      .where(inArray(TeamMemberTable.teamId, teams.map((team) => team.id))),
    getScimManagedTeamIds(organizationId),
  ])

  const memberIdsByTeamId = new Map<typeof TeamTable.$inferSelect.id, MemberId[]>()
  for (const membership of memberships) {
    if (!membership.orgMembershipId) {
      continue
    }
    const existing = memberIdsByTeamId.get(membership.teamId) ?? []
    existing.push(membership.orgMembershipId)
    memberIdsByTeamId.set(membership.teamId, existing)
  }

  return teams.map((team) => ({
    ...team,
    memberIds: memberIdsByTeamId.get(team.id) ?? [],
    managedByScim: scimManagedTeamIds.has(team.id),
  }))
}

export { listTeamsForMember } from "./member-teams.js"

async function listActiveOrganizationMemberGuardRows(organizationId: OrgId) {
  return db.$primary
    .select({
      id: MemberTable.id,
      role: MemberTable.role,
      userId: AuthUserTable.id,
    })
    .from(MemberTable)
    .leftJoin(AuthUserTable, eq(MemberTable.userId, AuthUserTable.id))
    .where(and(eq(MemberTable.organizationId, organizationId), isNull(MemberTable.removedAt)))
}

function memberNotFound(): MemberMutationFailure {
  return {
    ok: false,
    error: "member_not_found",
    message: "The organization member could not be found.",
  }
}

function ownershipTransferFailure(
  error: OwnershipTransferFailure["error"],
  message: string,
): OwnershipTransferFailure {
  return { ok: false, error, message }
}

export async function validateOrganizationMemberRoleUpdate(input: {
  organizationId: OrgId
  memberId: MemberRow["id"]
  nextRole: string
}): Promise<MemberMutationResult> {
  const memberRows = await db.$primary
    .select()
    .from(MemberTable)
    .where(and(eq(MemberTable.id, input.memberId), eq(MemberTable.organizationId, input.organizationId), isNull(MemberTable.removedAt)))
    .limit(1)

  const member = memberRows[0] ?? null
  if (!member) {
    return memberNotFound()
  }

  const activeMembers = await listActiveOrganizationMemberGuardRows(input.organizationId)
  const validation = validateOrganizationMemberRoleChange({
    member,
    activeMembers,
    nextRole: input.nextRole,
  })
  if (!validation.ok) {
    return validation
  }

  return { ok: true, member }
}

export async function updateOrganizationMemberRole(input: {
  organizationId: OrgId
  memberId: MemberRow["id"]
  nextRole: string
  authorize?: (member: MemberRow, tx: PermissionDatabase) => Promise<RoleAssignmentDenial | null>
}): Promise<MemberRoleUpdateResult> {
  const capture = currentAuditChangeCapture(input.organizationId)
  const updated = await withOrganizationTeamMutation(input.organizationId, async (tx): Promise<MemberRoleUpdateResult> => {
    const activeRows = await tx
      .select({ member: MemberTable, userId: AuthUserTable.id })
      .from(MemberTable)
      .leftJoin(AuthUserTable, eq(MemberTable.userId, AuthUserTable.id))
      .where(and(eq(MemberTable.organizationId, input.organizationId), isNull(MemberTable.removedAt)))
      .for("update")

    const memberRow = activeRows.find((row) => row.member.id === input.memberId) ?? null
    if (!memberRow) {
      return memberNotFound()
    }

    const denial = input.authorize ? await input.authorize(memberRow.member, tx) : null
    if (denial) {
      return { ok: false, error: "role_assignment_denied", denial, message: denial.message }
    }

    const validation = validateOrganizationMemberRoleChange({
      member: memberRow.member,
      activeMembers: activeRows.map((row) => ({
        id: row.member.id,
        role: row.member.role,
        userId: row.userId,
      })),
      nextRole: input.nextRole,
    })
    if (!validation.ok) {
      return validation
    }

    if (memberRow.member.role === input.nextRole) {
      return {
        ok: true,
        member: memberRow.member,
        previousRole: memberRow.member.role,
        nextRole: input.nextRole,
        changed: false,
      }
    }

    await tx
      .update(MemberTable)
      .set({ role: input.nextRole })
      .where(and(eq(MemberTable.id, input.memberId), eq(MemberTable.organizationId, input.organizationId), isNull(MemberTable.removedAt)))
    const auditEventIds = await appendDomainChanges(tx, capture, [memberRoleUpdatedEvent(input.organizationId, memberRow.member, input.nextRole)])

    return {
      ok: true,
      member: memberRow.member,
      previousRole: memberRow.member.role,
      nextRole: input.nextRole,
      changed: true,
      auditEventIds,
    }
  })

  if (updated.ok && updated.changed) {
    await cache.org.deleteMemberList(input.organizationId)
    if (updated.member.userId) {
      await cache.org.deleteMembership({ organizationId: input.organizationId, userId: updated.member.userId })
    }
    await revokeOrganizationApiKeysForMember({
      organizationId: input.organizationId,
      orgMembershipId: updated.member.id,
      userId: updated.member.userId,
      reason: "member_role_changed",
    })
    if (shouldRevokeSessionsForRoleChange(updated.previousRole, updated.nextRole)) {
      await revokeMembershipSessionCredentials({
        organizationId: input.organizationId,
        userId: updated.member.userId,
        memberId: updated.member.id,
        reason: "role_changed",
      })
    }
  }

  return updated
}

export async function validateOrganizationMemberRemovalForHook(input: {
  organizationId: OrgId
  memberId: MemberRow["id"]
}): Promise<MemberMutationResult> {
  const memberRows = await db.$primary
    .select()
    .from(MemberTable)
    .where(and(eq(MemberTable.id, input.memberId), eq(MemberTable.organizationId, input.organizationId), isNull(MemberTable.removedAt)))
    .limit(1)

  const member = memberRows[0] ?? null
  if (!member) {
    return memberNotFound()
  }

  const activeMembers = await listActiveOrganizationMemberGuardRows(input.organizationId)
  const validation = validateOrganizationMemberRemoval({ member, activeMembers })
  if (!validation.ok) {
    return validation
  }

  return { ok: true, member }
}

export async function transferOrganizationOwnership(input: {
  organizationId: OrgId
  currentOwnerMemberId: MemberRow["id"]
  targetMemberId: MemberRow["id"]
}): Promise<OwnershipTransferResult> {
  if (input.currentOwnerMemberId === input.targetMemberId) {
    return ownershipTransferFailure(
      "owner_transfer_invalid",
      "Choose a different active member to become workspace owner.",
    )
  }

  const capture = currentAuditChangeCapture(input.organizationId)
  const transfer: OwnershipTransferCommitResult = await withOrganizationTeamMutation(input.organizationId, async (tx): Promise<OwnershipTransferCommitResult> => {
    const memberRows = await tx
      .select({ member: MemberTable, userId: AuthUserTable.id })
      .from(MemberTable)
      .leftJoin(AuthUserTable, eq(MemberTable.userId, AuthUserTable.id))
      .where(and(
        eq(MemberTable.organizationId, input.organizationId),
        isNull(MemberTable.removedAt),
      ))
      .for("update")

    const currentOwnerRow = memberRows.find((row) => row.member.id === input.currentOwnerMemberId) ?? null
    if (!currentOwnerRow || !currentOwnerRow.userId || !roleIncludesOwner(currentOwnerRow.member.role)) {
      return ownershipTransferFailure(
        "owner_not_found",
        "The current workspace owner could not be found.",
      )
    }

    const targetRow = memberRows.find((row) => row.member.id === input.targetMemberId) ?? null
    if (!targetRow || !targetRow.userId) {
      return ownershipTransferFailure(
        "target_member_not_found",
        "Choose an active member to become workspace owner.",
      )
    }

    if (roleIncludesOwner(targetRow.member.role)) {
      return ownershipTransferFailure(
        "owner_transfer_invalid",
        "This member is already a workspace owner.",
      )
    }

    const targetAdminTeams = (await listOrganizationAdminTeamGrants(input.organizationId, tx))
      .filter((grant) => grant.memberId === targetRow.member.id)
    if (!roleIncludesAdmin(targetRow.member.role) && targetAdminTeams.length === 0) {
      return ownershipTransferFailure(
        "owner_transfer_invalid",
        "Choose an active workspace admin to become owner.",
      )
    }

    const roles = getRoleValueAfterOwnershipTransfer({
      currentRole: currentOwnerRow.member.role,
      targetRole: targetRow.member.role,
    })
    const demotedOwnerRows = memberRows.filter((row) => row.member.id !== targetRow.member.id && roleIncludesOwner(row.member.role))
    const demotedRoleByMemberId = new Map<string, string>()

    for (const ownerRow of demotedOwnerRows) {
      const ownerRoles = getRoleValueAfterOwnershipTransfer({
        currentRole: ownerRow.member.role,
        targetRole: targetRow.member.role,
      })
      demotedRoleByMemberId.set(ownerRow.member.id, ownerRoles.previousOwnerRole)
      await tx
        .update(MemberTable)
        .set({ role: ownerRoles.previousOwnerRole })
        .where(eq(MemberTable.id, ownerRow.member.id))
    }

    await tx
      .update(MemberTable)
      .set({ role: roles.newOwnerRole })
      .where(eq(MemberTable.id, targetRow.member.id))
    const auditEventIds = await appendDomainChanges(tx, capture, [memberOwnershipTransferredEvent({
      organizationId: input.organizationId,
      newOwner: targetRow.member,
      newOwnerRole: roles.newOwnerRole,
      demoted: demotedOwnerRows.map((row) => ({ member: row.member, nextRole: demotedRoleByMemberId.get(row.member.id) ?? row.member.role })),
    })])

    return {
      ok: true,
      previousOwner: currentOwnerRow.member,
      newOwner: targetRow.member,
      previousOwnerRole: demotedRoleByMemberId.get(currentOwnerRow.member.id) ?? roles.previousOwnerRole,
      newOwnerRole: roles.newOwnerRole,
      previousOwnerCount: demotedOwnerRows.length,
      demotedOwners: demotedOwnerRows.map((row) => row.member),
      auditEventIds,
    }
  })

  if (!transfer.ok) {
    return transfer
  }

  await cache.org.deleteMembers(input.organizationId)

  for (const ownerRow of transfer.demotedOwners) {
    await revokeOrganizationApiKeysForMember({
      organizationId: input.organizationId,
      orgMembershipId: ownerRow.id,
      userId: ownerRow.userId,
      reason: "ownership_transferred",
    })
    await revokeMembershipSessionCredentials({
      organizationId: input.organizationId,
      userId: ownerRow.userId,
      memberId: ownerRow.id,
      reason: "ownership_transferred",
    })
  }

  await revokeOrganizationApiKeysForMember({
    organizationId: input.organizationId,
    orgMembershipId: transfer.newOwner.id,
    userId: transfer.newOwner.userId,
    reason: "ownership_transferred",
  })
  await revokeMembershipSessionCredentials({
    organizationId: input.organizationId,
    userId: transfer.newOwner.userId,
    memberId: transfer.newOwner.id,
    reason: "ownership_transferred",
  })

  return {
    ok: true,
    previousOwner: transfer.previousOwner,
    newOwner: transfer.newOwner,
    previousOwnerRole: transfer.previousOwnerRole,
    newOwnerRole: transfer.newOwnerRole,
    previousOwnerCount: transfer.previousOwnerCount,
    auditEventIds: transfer.auditEventIds,
  }
}

export async function removeOrganizationMember(input: {
  organizationId: OrgId
  memberId: MemberRow["id"]
  removedByOrgMemberId?: MemberRow["id"]
  requiredPermission?: PermissionKey
  actorlessAuthorityUserId?: typeof AuthUserTable.$inferSelect["id"] | null
}): Promise<MemberMutationResult> {
  let githubTokens: string[] = []
  let gatewayCredentials: Awaited<ReturnType<typeof revokeInferenceCredentialsForMembers>> = []
  const capture = currentAuditChangeCapture(input.organizationId)
  if (input.removedByOrgMemberId) {
    await resolvePermissionsForMember({ organizationId: input.organizationId, memberId: input.removedByOrgMemberId })
  }
  const removed = await withOrganizationMembershipUsageMutation(input.organizationId, async (tx): Promise<MemberMutationResult> => {
    const activeRows = await tx
      .select({ member: MemberTable, userId: AuthUserTable.id })
      .from(MemberTable)
      .leftJoin(AuthUserTable, eq(MemberTable.userId, AuthUserTable.id))
      .where(and(eq(MemberTable.organizationId, input.organizationId), eq(MemberTable.id, input.memberId), isNull(MemberTable.removedAt)))
      .for("update")

    const memberRow = activeRows.find((row) => row.member.id === input.memberId) ?? null
    if (!memberRow) {
      return memberNotFound()
    }

    const validation = validateOrganizationMemberRemoval({
      member: memberRow.member,
      activeMembers: activeRows.map((row) => ({
        id: row.member.id,
        role: row.member.role,
        userId: row.userId,
      })),
    })
    if (!validation.ok) {
      return validation
    }

    const member = memberRow.member
    const removedAt = new Date()

    const actorPermissions = input.removedByOrgMemberId
      ? await resolvePermissionsForMember({ organizationId: input.organizationId, memberId: input.removedByOrgMemberId, database: tx })
      : null
    const actorMayManageAdminTeams = actorPermissions?.has("teams.manage_admin") ?? false
    const permissionDenial = decideRequiredPermission({ actor: actorPermissions, requiredPermission: input.requiredPermission })
    if (permissionDenial) {
      return { ok: false, error: "forbidden", message: permissionDeniedMessage(permissionDenial.requiredPermission) }
    }

    if (actorPermissions) {
      const targetIsDirectAdmin = organizationRoleValueIncludes(member.role, ORGANIZATION_ADMIN_ROLE)
      const targetIsDirectSuperAdmin = organizationRoleValueIncludes(member.role, ORGANIZATION_SUPER_ADMIN_ROLE)
      const targetIsAdminViaTeam = !targetIsDirectAdmin && !actorPermissions.isOwner && !actorPermissions.isAdmin
        && (await listAuthoritativeTeamMemberships(tx, { organizationId: input.organizationId, memberId: member.id, adminTeamsOnly: true, lock: "share" })).length > 0
      const adminRemovalDenial = decideMemberRemoval({
        actor: actorPermissions,
        targetIsDirectSuperAdmin,
        targetIsDirectAdmin,
        targetIsAdminViaTeam,
        targetIsPendingInvitation: member.userId === null,
      })
      if (adminRemovalDenial) {
        return { ok: false, error: "forbidden", message: adminRemovalDenial.message }
      }
    } else if (organizationRoleValueIncludes(member.role, ORGANIZATION_SUPER_ADMIN_ROLE)) {
      const [authorityMember] = input.actorlessAuthorityUserId
        ? await tx.select({ id: MemberTable.id }).from(MemberTable)
          .where(and(eq(MemberTable.organizationId, input.organizationId), eq(MemberTable.userId, input.actorlessAuthorityUserId), isNull(MemberTable.removedAt)))
          .limit(1).for("share")
        : []
      const authority = authorityMember
        ? await resolvePermissionsForMember({ organizationId: input.organizationId, memberId: authorityMember.id, database: tx })
        : null
      const superAdminRemovalDenial = decideActorlessSuperAdminRemoval({
        targetIsDirectSuperAdmin: true,
        targetIsPendingInvitation: member.userId === null,
        authority,
      })
      if (superAdminRemovalDenial) {
        return { ok: false, error: "forbidden", message: superAdminRemovalDenial.message }
      }
    }

    if (input.removedByOrgMemberId) {
      const adminTeams = await tx.select({ id: TeamTable.id }).from(TeamTable)
        .innerJoin(TeamMemberTable, eq(TeamMemberTable.teamId, TeamTable.id))
        .where(and(eq(TeamTable.organizationId, input.organizationId), eq(TeamTable.grantsOrganizationAdmin, true), eq(TeamMemberTable.orgMembershipId, member.id)))
        .limit(1)
      const [actor] = await tx.select({ id: MemberTable.id }).from(MemberTable)
        .where(and(eq(MemberTable.id, input.removedByOrgMemberId), eq(MemberTable.organizationId, input.organizationId), isNull(MemberTable.removedAt), isNotNull(MemberTable.userId))).for("share")
      if (adminTeams.length > 0 && (!actor || !actorMayManageAdminTeams)) {
        return { ok: false, error: "forbidden", message: "You don't have permission to manage Admin teams, so you can't remove a member of one. Ask the organization owner." }
      }
    }

    gatewayCredentials = await revokeInferenceCredentialsForMembers(tx, [member.id])
    githubTokens = await deleteCloudCodingMemberData({ organizationId: input.organizationId, memberId: member.id }, tx)
    await tx
      .delete(ConnectedAccountTable)
      .where(and(
        eq(ConnectedAccountTable.organizationId, input.organizationId),
        eq(ConnectedAccountTable.orgMembershipId, member.id),
      ))

    await tx
      .delete(LlmProviderMemberCredentialTable)
      .where(and(
        eq(LlmProviderMemberCredentialTable.organizationId, input.organizationId),
        eq(LlmProviderMemberCredentialTable.orgMembershipId, member.id),
      ))

    await tx
      .delete(TeamMemberTable)
      .where(eq(TeamMemberTable.orgMembershipId, member.id))

    await tx.update(PermissionSetMemberTable)
      .set({ removedAt: new Date() })
      .where(and(
        eq(PermissionSetMemberTable.organizationId, input.organizationId),
        eq(PermissionSetMemberTable.orgMembershipId, member.id),
        isNull(PermissionSetMemberTable.removedAt),
      ))

    await tx.update(ScimGroupMemberTable)
      .set({ userId: null, orgMembershipId: null, teamMemberId: null, updatedAt: new Date() })
      .where(and(eq(ScimGroupMemberTable.organizationId, input.organizationId), eq(ScimGroupMemberTable.orgMembershipId, member.id)))

    await tx
      .delete(LlmProviderAccessTable)
      .where(eq(LlmProviderAccessTable.orgMembershipId, member.id))

    await removeMemberUsageAssignments(tx, {
      organizationId: input.organizationId,
      memberIds: [member.id],
      actorId: input.removedByOrgMemberId ?? null,
      now: removedAt,
    })

    await tx
      .delete(DesktopPolicyMemberTable)
      .where(and(
        eq(DesktopPolicyMemberTable.organizationId, input.organizationId),
        eq(DesktopPolicyMemberTable.orgMemberId, member.id),
      ))

    await tx.delete(AutomationShareTable).where(and(
      eq(AutomationShareTable.organization_id, input.organizationId),
      or(
        eq(AutomationShareTable.org_membership_id, member.id),
        inArray(AutomationShareTable.automation_id, tx.select({ id: AutomationTable.id }).from(AutomationTable).where(and(
          eq(AutomationTable.organization_id, input.organizationId), eq(AutomationTable.owner_member_id, member.id),
        ))),
      ),
    ))

    await tx
      .delete(ExternalMcpConnectionAccessGrantTable)
      .where(and(
        eq(ExternalMcpConnectionAccessGrantTable.organizationId, input.organizationId),
        eq(ExternalMcpConnectionAccessGrantTable.orgMembershipId, member.id),
      ))

    await tx
      .delete(CloudComputerGrantTable)
      .where(and(
        eq(CloudComputerGrantTable.organization_id, input.organizationId),
        eq(CloudComputerGrantTable.member_id, member.id),
      ))

    await deleteMemberManagedOpencodeConfig(tx, input.organizationId, member.id)
    await deleteMemberListeners(tx, input.organizationId, member.id)

    await tx
      .update(MarketplaceAccessGrantTable)
      .set({ removedAt })
      .where(and(
        eq(MarketplaceAccessGrantTable.organizationId, input.organizationId),
        eq(MarketplaceAccessGrantTable.orgMembershipId, member.id),
        isNull(MarketplaceAccessGrantTable.removedAt),
      ))

    await tx
      .update(ConfigObjectAccessGrantTable)
      .set({ removedAt })
      .where(and(
        eq(ConfigObjectAccessGrantTable.organizationId, input.organizationId),
        eq(ConfigObjectAccessGrantTable.orgMembershipId, member.id),
        isNull(ConfigObjectAccessGrantTable.removedAt),
      ))

    await tx
      .update(PluginAccessGrantTable)
      .set({ removedAt })
      .where(and(
        eq(PluginAccessGrantTable.organizationId, input.organizationId),
        eq(PluginAccessGrantTable.orgMembershipId, member.id),
        isNull(PluginAccessGrantTable.removedAt),
      ))

    await tx
      .update(ConnectorInstanceAccessGrantTable)
      .set({ removedAt })
      .where(and(
        eq(ConnectorInstanceAccessGrantTable.organizationId, input.organizationId),
        eq(ConnectorInstanceAccessGrantTable.orgMembershipId, member.id),
        isNull(ConnectorInstanceAccessGrantTable.removedAt),
      ))

    await tx
      .update(MemberTable)
      .set({ removedAt, removedByOrgMember: input.removedByOrgMemberId ?? null })
      .where(and(eq(MemberTable.id, member.id), eq(MemberTable.organizationId, input.organizationId), isNull(MemberTable.removedAt)))
    if (env.features.deployment === "cloud") {
      await suspendDepartedOwnerRoutines(tx, { organizationId: input.organizationId, ownerMemberId: member.id, now: removedAt })
      await removeMemberPersonalAgentShares(tx, input.organizationId, member.id)
    }
    const auditEventIds = await appendDomainChanges(tx, capture, [memberRemovedEvent({ organizationId: input.organizationId, member, removedByMemberId: input.removedByOrgMemberId })])

    return { ok: true, member, auditEventIds }
  }, [input.memberId])

  if (!removed.ok) {
    return removed
  }

  await revokeUpstreamCredentials(gatewayCredentials)
  await revokeCloudCodingTokens(githubTokens)

  await revokeOrganizationApiKeysForMember({
    organizationId: input.organizationId,
    orgMembershipId: removed.member.id,
    userId: removed.member.userId,
    reason: "member_removed",
  })
  await revokeMembershipSessionCredentials({
    organizationId: input.organizationId,
    userId: removed.member.userId,
    memberId: removed.member.id,
    reason: "member_removed",
  })

  await runPostOrganizationMemberChangeHooks({ organizationId: input.organizationId, memberId: removed.member.id, change: "removed" })

  return removed
}
