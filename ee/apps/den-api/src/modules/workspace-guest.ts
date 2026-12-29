import { createHash } from "node:crypto"
import { and, eq, gt, isNotNull, isNull } from "@openwork-ee/den-db/drizzle"
import {
  AuthSessionTable, AuthUserTable, ExtensionInstallationsTable as installs, ExtensionWorkspaceTable as spaces,
  ExtensionWorkspaceGuestTable as guests, ExtensionWorkspaceMemberTable as members, MemberTable, OrganizationTable,
} from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { permitsStandardProcessing, readOrganizationMetadata } from "@openwork/types/den/managed-models-policy"
import { workspaceGuestView, workspaceState } from "@openwork/types/extension-workspace"
import { extensionAssigned, extensionManifest } from "@openwork/types/extensions"
import { db } from "../db.js"
import { organizationFeatureEnabled } from "../features.js"
import { roleIncludesPrivileged } from "../organization-member-guards.js"
import { ORGANIZATION_DELETION_METADATA_KEY } from "../organization-metadata.js"
import { resolvePermissionsForMember } from "../permissions/resolve.js"
import { createSignalWaiter, onWorkspaceChange } from "../remote-sessions/work-signal.js"
import { sessionTokenMatches } from "../session-token.js"
import { withDeadlockRetry } from "../utils/deadlock-retry.js"
import { denied, requireBindings, scoped, type Scope, type Tx } from "./workspace-access.js"

async function activeSponsor(tx: Tx, scope: Scope, releaseRevision: number) {
  const { organizationId, extensionId } = scope
  const [owner] = await tx.select({
    memberId: MemberTable.id, userId: MemberTable.userId, role: MemberTable.role, metadata: OrganizationTable.metadata,
  }).from(members).innerJoin(MemberTable, and(eq(MemberTable.id, members.memberId),
    eq(MemberTable.organizationId, organizationId), isNotNull(MemberTable.joinedAt), isNull(MemberTable.removedAt), eq(MemberTable.isSetupAgent, false)))
    .innerJoin(OrganizationTable, eq(OrganizationTable.id, organizationId))
    .where(and(scoped(members, scope), eq(members.role, "admin"))).limit(1).for("share")
  if (!owner?.userId || !roleIncludesPrivileged(owner.role) || !permitsStandardProcessing(owner.metadata) ||
    ORGANIZATION_DELETION_METADATA_KEY in readOrganizationMetadata(owner.metadata)) denied()
  const options = { database: tx, lock: "share" } as const
  if (!await organizationFeatureEnabled(organizationId, "openworkModules", options) ||
    !await organizationFeatureEnabled(organizationId, "openworkModules", { ...options, userId: owner.userId })) denied()
  const [install] = await tx.select({ audience: installs.audience, manifest: installs.manifest })
    .from(installs).where(and(eq(installs.organizationId, organizationId), eq(installs.extensionId, extensionId),
      isNotNull(installs.digest), isNotNull(installs.client), eq(installs.revision, releaseRevision))).limit(1).for("share")
  if (!install || !extensionAssigned(install.audience, owner.memberId)) denied()
  const manifest = extensionManifest.parse(install.manifest)
  if (manifest.id !== extensionId || !manifest.workspacePermissions?.includes("workspace.guests")) denied()
  requireBindings(manifest, organizationId)
  const permissions = await resolvePermissionsForMember({ database: tx, organizationId, memberId: owner.memberId })
  if (!permissions.has("agent_permissions.manage") || manifest.requiredPermissions.some(key => !permissions.has(key))) denied()
}

export async function guestView(id: string, principal: { userId: string; sessionId: string; token: string },
  beforeRead: (scope: Scope) => Promise<void>, signal: AbortSignal, after?: string) {
  const userId = normalizeDenTypeId("user", principal.userId)
  if (process.env.OPENWORK_RESTRICTED_ORGANIZATION_ID) denied()
  const [target] = await db.$primary.select({ organizationId: guests.organizationId, extensionId: guests.extensionId,
    workspaceId: guests.workspaceId, releaseRevision: guests.releaseRevision, email: guests.email, userId: guests.userId })
    .from(guests).where(and(eq(guests.id, id), gt(guests.expiresAt, new Date()))).limit(1)
  if (!target) denied()
  const [recipient] = await db.$primary.select({ email: AuthUserTable.email }).from(AuthUserTable).where(and(
    eq(AuthUserTable.id, userId), eq(AuthUserTable.emailVerified, true),
  )).limit(1)
  if (!recipient || target.email !== recipient.email.toLowerCase() || target.userId && target.userId !== userId) denied()
  await beforeRead(target)
  const read = () => withDeadlockRetry(() => db.transaction(async tx => {
    signal.throwIfAborted()
    const [account] = await tx.select({ email: AuthUserTable.email }).from(AuthSessionTable)
      .innerJoin(AuthUserTable, eq(AuthUserTable.id, AuthSessionTable.userId)).where(and(
        eq(AuthSessionTable.id, normalizeDenTypeId("session", principal.sessionId)), eq(AuthSessionTable.userId, userId),
        sessionTokenMatches(principal.token), gt(AuthSessionTable.expiresAt, new Date()), eq(AuthUserTable.emailVerified, true),
      )).limit(1).for("share")
    if (!account) denied()
    if (target.email !== account.email.toLowerCase() || target.userId && target.userId !== userId) denied()
    const [member] = await tx.select({ id: MemberTable.id }).from(MemberTable).where(and(
      eq(MemberTable.organizationId, target.organizationId), eq(MemberTable.userId, userId),
    )).limit(1).for("share")
    if (member) denied()
    await activeSponsor(tx, target, target.releaseRevision)
    const [space] = await tx.select().from(spaces).where(scoped(spaces, target)).limit(1).for("share")
    const [grant] = await tx.select().from(guests).where(and(scoped(guests, target), eq(guests.id, id),
      gt(guests.expiresAt, new Date()))).limit(1).for("update")
    if (!space || !grant || grant.email !== target.email || grant.releaseRevision !== target.releaseRevision || grant.userId && grant.userId !== userId) denied()
    if (!grant.userId) await tx.update(guests).set({ userId }).where(eq(guests.id, id))
    const rows = workspaceState.parse(space.state).rows.filter(row => row.collection === grant.collection)
    const visible = { name: space.name, collection: grant.collection, rows: rows.map(({ id, data }) => ({ id, data })) }
    const cursor = createHash("sha256").update(JSON.stringify(visible)).digest("hex")
    return cursor === after ? { cursor } : workspaceGuestView.parse({ ...visible, cursor })
  }))
  if (!after) return read()
  const waiter = createSignalWaiter(wake => onWorkspaceChange(target, wake))
  try {
    const initial = await read()
    if (initial.cursor !== after) return initial
    await waiter.wait(5000, signal)
    return await read()
  } finally {
    waiter.dispose()
  }
}
