import { and, asc, count, eq, gt, isNotNull, sql } from "@openwork-ee/den-db/drizzle"
import { lockFeatureForMutation } from "@openwork-ee/den-db/organization-features"
import { AuthSessionTable, ExtensionInstallationsTable as installs, ExtensionWriteReservationsTable as reservations, OrganizationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { readOrganizationMetadata } from "@openwork/types/den/managed-models-policy"
import {
  extensionCatalog, extensionManifest, extensionPin, MAX_EXTENSIONS, sha256, verifyExtensionRelease,
  type ExtensionChange, type ExtensionInvocation, type ExtensionManifest, type ExtensionPin, type ExtensionSnapshot,
} from "@openwork/types/extensions"
import { db } from "../db.js"
import { env } from "../env.js"
import { ORGANIZATION_DELETION_METADATA_KEY } from "../organization-metadata.js"
import { checkMemberPermission } from "../permissions/check.js"
import { resolvePermissionsForMember, type MemberPermissions } from "../permissions/resolve.js"
import { checkFreshPrivilegedSession } from "../privileged-session.js"
import { withPrimaryReads } from "../read-routing.js"
import { adminReauthMaxAgeMs } from "../session-security-settings.js"
import { sessionTokenMatches } from "../session-token.js"
import { backendActions, invokeBackend, validateBackend } from "./extension-backend.js"
import { lockModuleAdministrator, moduleAccess, normalizeActor, type Actor } from "./registry.js"

export type Principal = { actor: Actor; sessionId: string; sessionToken: string }
type Reference = Pick<ExtensionPin, "id" | "digest" | "revision">
type Transaction = Parameters<typeof lockFeatureForMutation>[0]

export class InstallationError extends Error {
  constructor(readonly status: 400 | 403 | 409 | 502 | 503, readonly code: string) {
    super(code)
  }
}

async function activeSession(principal: Principal, tx?: Transaction) {
  const { organizationId, userId } = normalizeActor(principal.actor)
  const query = (tx ?? db.$primary).select({ createdAt: AuthSessionTable.createdAt, metadata: OrganizationTable.metadata })
    .from(AuthSessionTable).innerJoin(OrganizationTable, eq(OrganizationTable.id, organizationId))
    .where(and(
      eq(AuthSessionTable.id, normalizeDenTypeId("session", principal.sessionId)),
      eq(AuthSessionTable.userId, userId), sessionTokenMatches(principal.sessionToken),
      gt(AuthSessionTable.expiresAt, new Date()),
    )).limit(1)
  const [session] = await (tx ? query.for("share") : query)
  if (!session || ORGANIZATION_DELETION_METADATA_KEY in readOrganizationMetadata(session.metadata)) {
    throw new InstallationError(403, "forbidden")
  }
  return { session, apiKey: null, maxAgeMs: adminReauthMaxAgeMs(session.metadata) }
}

async function access(principal: Principal, source = false) {
  const session = await activeSession(principal)
  if (!await moduleAccess(principal.actor, source ? "source" : "use")) throw new InstallationError(403, "forbidden")
  const { maxAgeMs } = session
  if (source) {
    if (!checkFreshPrivilegedSession(session, maxAgeMs).ok) throw new InstallationError(403, "forbidden")
    return () => true
  }
  let granted: MemberPermissions | undefined
  return async (release: ExtensionManifest) => {
    if (release.requiredPermissions.length === 0) return true
    const permissions = granted ??= await withPrimaryReads(() => resolvePermissionsForMember(normalizeActor(principal.actor)))
    return release.requiredPermissions.every(key => checkMemberPermission(session, permissions, key, { maxAgeMs }).ok)
  }
}

function pinFor(organizationId: string, reference: Reference, manifest: ExtensionManifest, client: boolean, source = false) {
  if (reference.id !== manifest.id || (!client && !manifest.backend)) throw new InstallationError(503, "invalid_installation")
  let actions: string[] = []
  try {
    actions = backendActions(manifest, organizationId)
  } catch {
    if (!source) throw new InstallationError(403, "forbidden")
  }
  const pin = extensionPin.safeParse({ ...reference, name: manifest.name, version: manifest.version, client, actions })
  if (!pin.success) throw new InstallationError(503, "invalid_installation")
  return pin.data
}

export async function listInstallations(principal: Principal, source = false) {
  const { actor } = principal
  const allowed = await access(principal, source)
  const rows = await db.$primary.select({
    id: installs.extensionId, digest: installs.digest, revision: installs.revision, manifest: installs.manifest,
    client: sql<number>`${installs.client} IS NOT NULL`.mapWith(Number),
  }).from(installs).where(and(
    eq(installs.organizationId, normalizeActor(actor).organizationId), isNotNull(installs.digest),
  )).orderBy(asc(installs.extensionId)).limit(MAX_EXTENSIONS)
  const installations: ExtensionPin[] = []
  for (const { id, digest, revision, manifest, client } of rows) {
    const parsed = extensionManifest.safeParse(manifest)
    if (!digest || !parsed.success || !await allowed(parsed.data)) continue
    try {
      installations.push(pinFor(actor.organizationId, { id, digest, revision }, parsed.data, Boolean(client), source))
    } catch (error) {
      if (!(error instanceof InstallationError)) throw error
    }
  }
  return extensionCatalog.parse({ ...actor, installations })
}

function atPin(actor: Actor, ref: Reference) {
  return and(
    eq(installs.organizationId, normalizeActor(actor).organizationId), eq(installs.extensionId, ref.id),
    eq(installs.revision, ref.revision), eq(installs.digest, ref.digest),
  )
}

async function currentPin(actor: Actor, ref: Reference) {
  const [row] = await db.$primary.select({ revision: installs.revision }).from(installs).where(atPin(actor, ref)).limit(1)
  return Boolean(row)
}

async function loadInstallation(principal: Principal, ref: Reference, activate?: AbortSignal): Promise<ExtensionSnapshot> {
  const { actor } = principal
  const allowed = await access(principal)
  const [row] = await db.$primary.select({ manifest: installs.manifest, client: installs.client })
    .from(installs).where(atPin(actor, ref)).limit(1)
  if (!row) throw new InstallationError(409, "revision_conflict")
  const manifest = extensionManifest.parse(row.manifest)
  if (!await allowed(manifest)) throw new InstallationError(403, "forbidden")
  const release = await verifyExtensionRelease({ ...manifest, client: row.client ?? undefined }, ref.digest)
  const pin = pinFor(actor.organizationId, ref, release, Boolean(release.client))
  if (activate && release.client && release.backend) {
    await validateBackend(release, actor.organizationId, activate).catch(() => {
      throw new InstallationError(502, "backend_unavailable")
    })
    const authorized = await access(principal)
    if (!await authorized(release)) throw new InstallationError(403, "forbidden")
  }
  if (!await currentPin(actor, ref)) throw new InstallationError(409, "revision_conflict")
  return { ...actor, release, pin }
}

export function readInstallation(principal: Principal, ref: Reference, signal: AbortSignal) {
  return loadInstallation(principal, ref, signal)
}

async function reserveWrite(principal: Principal, ref: Reference, call: ExtensionInvocation) {
  const { organizationId, memberId } = normalizeActor(principal.actor)
  const requestHash = await sha256(call.request)
  try {
    await db.transaction(async tx => {
      await activeSession(principal, tx)
      const [pin] = await tx.select({ revision: installs.revision }).from(installs)
        .where(atPin(principal.actor, ref)).limit(1).for("share")
      if (!pin) throw new InstallationError(409, "revision_conflict")
      await tx.insert(reservations).values({
        organizationId, extensionId: ref.id, memberId, requestHash,
        revision: ref.revision, digest: ref.digest, action: call.action,
      })
    })
  } catch (error) {
    if (error instanceof InstallationError) throw error
    const [existing] = await db.$primary.select({ revision: reservations.revision }).from(reservations).where(and(
      eq(reservations.organizationId, organizationId), eq(reservations.extensionId, ref.id),
      eq(reservations.memberId, memberId), eq(reservations.requestHash, requestHash),
    )).limit(1)
    if (existing) throw new InstallationError(409, "request_already_reserved")
    throw new InstallationError(503, "reservation_unavailable")
  }
}

export async function callInstallation(principal: Principal, ref: Reference, call: ExtensionInvocation, signal: AbortSignal) {
  const { release, pin } = await loadInstallation(principal, ref)
  if (!pin.actions.includes(call.action)) throw new InstallationError(403, "forbidden")
  const { actor } = principal
  const recheck = async () => {
    if (signal.aborted) return false
    const allowed = await access(principal)
    if (!await allowed(release) || !backendActions(release, actor.organizationId).includes(call.action)) return false
    return await currentPin(actor, ref) && !signal.aborted
  }
  const active = () => recheck().catch(() => false)
  const reserve = () => reserveWrite(principal, ref, call)
  const result = await invokeBackend({ release, pin, actor, call, signal, recheck: active, reserve }).catch(async error => {
    if (!await active()) throw new InstallationError(403, "forbidden")
    if (error instanceof InstallationError) throw error
    throw new InstallationError(502, "backend_unavailable")
  })
  if (!await active()) throw new InstallationError(403, "forbidden")
  return { result }
}

async function reviewedRelease(input: ExtensionChange, signal: AbortSignal) {
  if (!input.release) return null
  const release = await verifyExtensionRelease(input.release, input.approvedDigest).catch(() => {
    throw new InstallationError(400, "invalid_release")
  })
  try {
    extensionPin.shape.actions.parse(backendActions(release, input.organizationId))
    if (release.backend) await validateBackend(release, input.organizationId, signal)
  } catch {
    throw new InstallationError(400, "invalid_backend")
  }
  return release
}

export async function changeInstallation(principal: Principal, input: ExtensionChange, signal: AbortSignal) {
  const subject = normalizeActor(principal.actor)
  const { organizationId, userId, memberId } = subject
  if (input.organizationId !== organizationId) throw new InstallationError(403, "forbidden")
  await access(principal, true)
  const key = and(eq(installs.organizationId, organizationId), eq(installs.extensionId, input.id))
  if (input.release?.backend) {
    const [active] = await db.$primary.select({ revision: installs.revision }).from(installs)
      .where(and(key, isNotNull(installs.digest))).limit(1)
    if ((active?.revision ?? 0) !== input.expectedRevision) throw new InstallationError(409, "revision_conflict")
  }
  const release = await reviewedRelease(input, signal)
  signal.throwIfAborted()
  return db.transaction(async tx => {
    await lockModuleAdministrator(tx, subject)
    const session = await activeSession(principal, tx)
    if (!checkFreshPrivilegedSession(session, session.maxAgeMs).ok) throw new InstallationError(403, "forbidden")
    const [previous] = await tx.select({ revision: installs.revision, digest: installs.digest }).from(installs)
      .where(key).limit(1).for("update")
    if ((previous?.digest ? previous.revision : 0) !== input.expectedRevision || (!release && previous?.digest !== input.approvedDigest)) {
      throw new InstallationError(409, "revision_conflict")
    }
    if (release && !previous?.digest) {
      const [current] = await tx.select({ total: count() }).from(installs)
        .where(and(eq(installs.organizationId, organizationId), isNotNull(installs.digest)))
      if (!current || current.total >= MAX_EXTENSIONS) throw new InstallationError(409, "extension_limit")
    }
    if (!await lockFeatureForMutation(tx, organizationId, userId, "openworkModules", env.features)) {
      throw new InstallationError(403, "forbidden")
    }
    const revision = (previous?.revision ?? 0) + 1
    if (revision > 0xffff_ffff) throw new InstallationError(409, "revision_limit")
    const { client, ...manifest } = release ?? { client: null }
    const values = {
      revision, updatedBy: memberId, digest: release ? input.approvedDigest : null,
      manifest: release ? manifest : null, client: client ?? null,
    }
    signal.throwIfAborted()
    if (previous) await tx.update(installs).set(values).where(key)
    else await tx.insert(installs).values({ ...values, organizationId, extensionId: input.id })
    return { revision }
  })
}
