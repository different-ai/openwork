import { createHash } from "node:crypto"
import { and, eq, gt, isNotNull, isNull } from "@openwork-ee/den-db/drizzle"
import {
  AuthSessionTable, AuthUserTable, ExtensionInstallationsTable as installs, ExtensionWorkspaceTable as spaces,
  ExtensionWorkspaceGuestTable as guests, ExtensionWorkspaceMemberTable as members, MemberTable, OrganizationTable,
} from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { permitsStandardProcessing, readOrganizationMetadata } from "@openwork/types/den/managed-models-policy"
import { appGrant, guestOpen, workspaceGuestView, workspaceState, type GuestWrite } from "@openwork/types/extension-workspace"
import { extensionAssigned, extensionManifest, verifyExtensionRelease } from "@openwork/types/extensions"
import { db } from "../db.js"
import { organizationFeatureEnabled } from "../features.js"
import { roleIncludesPrivileged } from "../organization-member-guards.js"
import { ORGANIZATION_DELETION_METADATA_KEY } from "../organization-metadata.js"
import { resolvePermissionsForMember } from "../permissions/resolve.js"
import { workspaceProvider } from "./workspace-provider.js"
import { committed } from "./workspace-wakes.js"
import { createSignalWaiter, onWorkspaceChange } from "../remote-sessions/work-signal.js"
import { sessionTokenMatches } from "../session-token.js"
import { withDeadlockRetry } from "../utils/deadlock-retry.js"
import { writeGuestRecord } from "./workspace-app-page.js"
import { appPage, collectionPage } from "./workspace-projection.js"
import { denied, requireBindings, scoped, type Scope, type Tx } from "./workspace-access.js"

async function activeSponsor(tx: Tx, scope: Scope, releaseRevision: number, bundle: boolean) {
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
  const [install] = await tx.select({ audience: installs.audience, manifest: installs.manifest, digest: installs.digest,
    ...(bundle && { client: installs.client }) })
    .from(installs).where(and(eq(installs.organizationId, organizationId), eq(installs.extensionId, extensionId),
      isNotNull(installs.digest), isNotNull(installs.client), eq(installs.revision, releaseRevision))).limit(1).for("share")
  if (!install?.digest || !extensionAssigned(install.audience, owner.memberId)) denied()
  const manifest = extensionManifest.parse(install.manifest)
  if (manifest.id !== extensionId || !manifest.workspacePermissions?.includes("workspace.guests")) denied()
  requireBindings(manifest, organizationId)
  const permissions = await resolvePermissionsForMember({ database: tx, organizationId, memberId: owner.memberId })
  if (!permissions.has("agent_permissions.manage") || manifest.requiredPermissions.some(key => !permissions.has(key))) denied()
  return { manifest, digest: install.digest, client: install.client }
}

export type GuestOperation =
  | { op: "view" | "read"; after?: string; live?: "1"; challenge?: string }
  | { op: "open" }
  | { op: "change"; change: GuestWrite }

export async function guestRequest(id: string, principal: { userId: string; sessionId: string; token: string },
  beforeRead: (scope: Scope) => Promise<void>, signal: AbortSignal, input: GuestOperation) {
  const after = "after" in input ? input.after : undefined
  const provider = "live" in input && input.live === "1" ? workspaceProvider() : undefined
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
  const scope = { organizationId: target.organizationId, extensionId: target.extensionId, workspaceId: target.workspaceId }
  const write = input.op === "change"
  const read = () => withDeadlockRetry(() => db.transaction(async tx => {
    signal.throwIfAborted()
    const [account] = await tx.select({ email: AuthUserTable.email, expiresAt: AuthSessionTable.expiresAt }).from(AuthSessionTable)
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
    const install = await activeSponsor(tx, target, target.releaseRevision, input.op !== "view")
    const query = tx.select().from(spaces).where(scoped(spaces, target)).limit(1)
    const [space] = await (write ? query.for("update") : query.for("share"))
    const [grant] = await tx.select().from(guests).where(and(scoped(guests, target), eq(guests.id, id),
      gt(guests.expiresAt, new Date()))).limit(1).for("update")
    if (!space || !grant || grant.email !== target.email || grant.releaseRevision !== target.releaseRevision || grant.userId && grant.userId !== userId) denied()
    if ((input.op === "view") !== (grant.application === null)) denied()
    if (!grant.userId) await tx.update(guests).set({ userId }).where(eq(guests.id, id))
    signal.throwIfAborted()
    const state = workspaceState.parse(space.state)
    async function watch<T extends { cursor: string }>(value: T) {
      if (!provider || !("live" in input)) return value
      const actor = {
        memberId: grant.id, sessionId: principal.sessionId, revision: grant.releaseRevision, digest: install.digest,
        audience: "guest" as const, until: Math.min(grant.expiresAt.getTime(), account.expiresAt.getTime()),
      }
      const { live } = await provider.subscribe(scope, actor, { v: 1, challenge: input.challenge })
      return { ...value, live }
    }
    if (input.op === "view") {
      const { rows } = collectionPage(space.name, grant.collection, state)
      const visible = { name: space.name, collection: grant.collection, rows: rows.map(({ id, data }) => ({ id, data })) }
      const cursor = createHash("sha256").update(JSON.stringify(visible)).digest("hex")
      return watch(cursor === after ? { cursor } : workspaceGuestView.parse({ ...visible, cursor }))
    }
    if (!install.manifest.workspacePermissions?.includes("workspace.app") || grant.collection !== "@app") denied()
    const link = appGrant.parse(grant.application)
    if (link.digest !== install.digest) denied()
    const release = await verifyExtensionRelease({ ...install.manifest, client: install.client }, link.digest).catch(denied)
    if (!release.client?.guest) denied()
    if (input.op === "open") {
      return guestOpen.parse({ name: release.name, version: release.version, program: release.client.guest })
    }
    const writable = install.manifest.workspacePermissions.includes("workspace.write")
    if (input.op === "change") {
      if (!writable) denied()
      return writeGuestRecord(tx, { space, scope }, link, state, input.change)
    }
    const page = appPage(space.name, link.resources, state, writable)
    const cursor = createHash("sha256").update(JSON.stringify(page)).digest("hex")
    return watch(cursor === after ? { cursor } : { cursor, page })
  }))
  if (!after || provider) {
    const result = await read()
    if (write) committed(scope)
    return result
  }
  const waiter = createSignalWaiter(wake => onWorkspaceChange(scope, wake))
  try {
    const initial = await read()
    if (!("cursor" in initial) || initial.cursor !== after) return initial
    await waiter.wait(5000, signal)
    return await read()
  } finally {
    waiter.dispose()
  }
}
