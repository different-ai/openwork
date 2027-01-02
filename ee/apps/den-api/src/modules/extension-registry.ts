import { and, asc, count, eq, gt, inArray, isNotNull, isNull, or, sql } from "@openwork-ee/den-db/drizzle"
import {
  customerModelRoute, MAX_REQUEST_BEHAVIORS, persistentApproval, requestBehaviorApprovals, requestBehaviorInstallations,
} from "@openwork-ee/den-db/persistent-approval"
import { lockFeatureForMutation } from "@openwork-ee/den-db/organization-features"
import { AuthSessionTable, ExtensionInstallationsTable as installs, ExtensionWriteReservationsTable as reservations, MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { readOrganizationMetadata } from "@openwork/types/den/managed-models-policy"
import {
  extensionAssigned, extensionAudience, extensionCatalog, extensionGuideResponse, extensionManifest, extensionPin, extensionSourceCatalog, extensionStatus,
  MAX_EXTENSIONS, modelBehaviorCatalog, nativeGatewayEffort, sha256, verifyExtensionRelease, type ExtensionAudience, type ExtensionAudienceChange,
  type ExtensionChange, type ExtensionGuideQuery, type ExtensionImpactRequest, type ExtensionInvocation, type ExtensionManifest, type ExtensionPin, type ExtensionSnapshot,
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
import { reviewImpact } from "./extension-impact.js"
import { InvalidExtensionInput } from "./extension-service.js"
import { enqueueWake, flushWakes } from "./workspace-wakes.js"
import { activeMember, lockModuleAdministrator, moduleAccess, normalizeActor, type Actor } from "./registry.js"

export type Principal = { actor: Actor; sessionId: string; sessionToken: string }
export type Reference = Pick<ExtensionPin, "id" | "digest" | "revision">
type Transaction = Parameters<typeof lockFeatureForMutation>[0]

export class InstallationError extends Error {
  constructor(readonly status: 400 | 403 | 409 | 502 | 503, readonly code: string) {
    super(code)
  }
}

export async function activeSession(principal: Principal, tx?: Transaction) {
  const { organizationId, userId } = normalizeActor(principal.actor)
  const query = (tx ?? db.$primary).select({ createdAt: AuthSessionTable.createdAt, expiresAt: AuthSessionTable.expiresAt, metadata: OrganizationTable.metadata })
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

async function access(principal: Principal, source = false, write = false) {
  const session = await activeSession(principal)
  if (!await moduleAccess(principal.actor, source ? "source" : "use")) throw new InstallationError(403, "forbidden")
  const { maxAgeMs } = session
  if (source) {
    if (write && !checkFreshPrivilegedSession(session, maxAgeMs).ok) throw new InstallationError(403, "forbidden")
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
  if (reference.id !== manifest.id || (!client && !manifest.backend && !manifest.variants && !manifest.behaviors)) throw new InstallationError(503, "invalid_installation")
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

export async function listInstallations(principal: Principal, source = false, guidesOnly = false) {
  const { actor } = principal
  const allowed = await access(principal, source)
  const rows = await db.$primary.select({
    id: installs.extensionId, digest: installs.digest, revision: installs.revision, manifest: installs.manifest,
    audience: installs.audience, audienceRevision: installs.audienceRevision,
    client: sql<number>`${installs.client} IS NOT NULL`.mapWith(Number),
  }).from(installs).where(and(
    eq(installs.organizationId, normalizeActor(actor).organizationId), isNotNull(installs.digest),
  )).orderBy(asc(installs.extensionId)).limit(MAX_EXTENSIONS)
  const installations: ExtensionPin[] = []
  for (const { id, digest, revision, manifest, client, audience, audienceRevision } of rows) {
    if (!source && !extensionAssigned(audience, actor.memberId)) continue
    const parsed = extensionManifest.safeParse(manifest)
    if (!digest || !parsed.success || (guidesOnly && !parsed.data.guide) || !await allowed(parsed.data)) continue
    try {
      const pin = pinFor(actor.organizationId, { id, digest, revision }, parsed.data, Boolean(client), source)
      const { permissions, requiredPermissions, workspacePermissions } = parsed.data
      const entry = source ? { ...pin, audience, audienceRevision, permissions, requiredPermissions, workspacePermissions,
        media: parsed.data.media, systemPermissions: parsed.data.systemPermissions, sessions: parsed.data.sessions, servicePermissions: parsed.data.servicePermissions, provides: parsed.data.backend?.provides } : pin
      installations.push(entry)
    } catch (error) {
      if (!(error instanceof InstallationError)) throw error
    }
  }
  return (source ? extensionSourceCatalog : extensionCatalog).parse({ ...actor, installations })
}

export async function installationImpact(principal: Principal, id: string, input: ExtensionImpactRequest, signal: AbortSignal) {
  if (principal.actor.organizationId !== input.organizationId) throw new InstallationError(403, "forbidden")
  await access(principal, true)
  const report = await reviewImpact(principal.actor, id, input, signal)
  if (!report) throw new InstallationError(409, "revision_conflict")
  await access(principal, true)
  return report
}

export async function modelBehaviors(principal: Principal, signal: AbortSignal, native = false) {
  const actor = normalizeActor(principal.actor)
  const checkMember = async () => {
    await activeSession(principal)
    if (!await activeMember(db.$primary, actor)) throw new InstallationError(403, "forbidden")
  }
  await checkMember()
  const extensions = await moduleAccess(actor)
  if (!native && !extensions) throw new InstallationError(403, "forbidden")
  const { organizationId, userId, memberId } = actor
  const approve = () => persistentApproval(db, env.features, { organizationId, orgMembershipId: memberId, userId })
  const ordinary = () => requestBehaviorApprovals(db, env.features, { organizationId, orgMembershipId: memberId, userId })
  const [selected, plans] = await Promise.all([extensions ? approve() : undefined, extensions ? ordinary() : []])
  if (!native && !selected && !plans.length) return modelBehaviorCatalog.parse(actor)
  const { cloudAgentGatewayCatalogModels } = await import("../workbot/gateway-model.js")
  const models = env.gatewayEnabled
    ? await withPrimaryReads(() => cloudAgentGatewayCatalogModels({ organizationId, userId })).catch(() => [])
    : []
  signal.throwIfAborted()
  const behaviors = plans.map(({ pin, variant, plan }) => ({
    pin, variant, plan,
    gateways: models.flatMap(model => model.behaviors?.some(entry => entry.pin === pin && entry.variant === variant)
      ? [{ providerID: model.gatewayProviderId, modelID: model.id }] : []),
  })).filter(item => item.gateways.length)
  const effort = native ? await nativeGatewayEffort(organizationId, memberId) : undefined
  const nativeGateways = models.flatMap(model => effort && model.persistent?.pin === effort.pin && model.persistent.variant === effort.variant
    ? [{ providerID: model.gatewayProviderId, modelID: model.id }] : [])
  const result = { ...actor, ...(behaviors.length && { behaviors }), ...(nativeGateways.length && { nativeGateways }) }
  if (extensions) await access(principal)
  else await checkMember()
  if (behaviors.length && JSON.stringify(await ordinary()) !== JSON.stringify(plans)) throw new InstallationError(403, "forbidden")
  if (!selected) return modelBehaviorCatalog.parse(result)
  const gateways = models.flatMap(model => model.protocol === "openai-responses" &&
    model.persistent?.pin === selected.pin && model.persistent.variant === selected.variant
    ? [{ providerID: model.gatewayProviderId, modelID: model.id }] : [])
  if ((await approve())?.pin !== selected.pin) throw new InstallationError(403, "forbidden")
  const { pin, variant, modelRoute, scheduled } = selected
  return modelBehaviorCatalog.parse({ ...result, persistent: { pin, variant, gateways, ...(scheduled && { scheduled }), ...(modelRoute ? { gatewayOnly: true } : {}) } })
}

export function atPin(actor: Actor, ref: Reference) {
  return and(
    eq(installs.organizationId, normalizeActor(actor).organizationId), eq(installs.extensionId, ref.id),
    eq(installs.revision, ref.revision), eq(installs.digest, ref.digest),
  )
}

export async function currentPin(actor: Actor, first: Reference, second?: Reference) {
  const refs = second ? [first, second] : [first]
  const rows = await db.$primary.select({ audience: installs.audience }).from(installs)
    .where(or(...refs.map(ref => atPin(actor, ref))))
  if (rows.some(row => !extensionAssigned(row.audience, actor.memberId))) throw new InstallationError(403, "forbidden")
  return rows.length === refs.length
}

async function snapshots(principal: Principal, first: Reference, second?: Reference) {
  const refs = second ? [first, second] : [first]
  const { actor } = principal
  const allowed = await access(principal)
  const rows = await db.$primary.select({
    id: installs.extensionId, manifest: installs.manifest, client: installs.client, audience: installs.audience,
  }).from(installs).where(or(...refs.map(ref => atPin(actor, ref))))
  if (rows.length !== refs.length) throw new InstallationError(409, "revision_conflict")
  return async (ref: Reference): Promise<ExtensionSnapshot> => {
    const row = rows.find(item => item.id === ref.id)
    if (!row || !extensionAssigned(row.audience, actor.memberId)) throw new InstallationError(403, "forbidden")
    const manifest = extensionManifest.parse(row.manifest)
    if (!await allowed(manifest)) throw new InstallationError(403, "forbidden")
    const release = await verifyExtensionRelease({ ...manifest, client: row.client ?? undefined }, ref.digest)
    const pin = pinFor(actor.organizationId, ref, release, Boolean(release.client))
    return { ...actor, release, pin }
  }
}

async function loadInstallation(principal: Principal, ref: Reference, activate?: AbortSignal) {
  const { actor } = principal
  const load = await snapshots(principal, ref)
  const snapshot = await load(ref)
  const { release } = snapshot
  if (activate) {
    if (release.client && release.backend) {
      await validateBackend(release, actor.organizationId, activate).catch(() => {
        throw new InstallationError(502, "backend_unavailable")
      })
    }
    const authorized = await access(principal)
    if (!await authorized(release)) throw new InstallationError(403, "forbidden")
  }
  if (!await currentPin(actor, ref)) throw new InstallationError(409, "revision_conflict")
  return snapshot
}

export async function readGuide(principal: Principal, input: ExtensionGuideQuery, signal: AbortSignal) {
  const { installations } = await listInstallations(principal, false, true)
  signal.throwIfAborted()
  const summary = ({ id, name, version, revision, digest }: ExtensionPin) => ({ id, name, version, revision, digest })
  const response = (result: unknown) => extensionGuideResponse.parse({ ...principal.actor, result })
  if (!input.extensionId) return response({ kind: "list", guides: installations.map(summary) })
  const pin = installations.find(item => item.id === input.extensionId)
  if (!pin) throw new InstallationError(403, "forbidden")
  if (input.digest && input.digest !== pin.digest) throw new InstallationError(409, "revision_conflict")
  const snapshot = await loadInstallation(principal, pin)
  signal.throwIfAborted()
  const guide = snapshot.release.guide
  if (!guide) throw new InstallationError(403, "forbidden")
  const source = summary(snapshot.pin)
  const memberActions = snapshot.pin.actions
  if (!input.section) return response({ kind: "outline", source, memberActions,
    sections: guide.sections.map(({ id, title }) => ({ id, title })) })
  const section = guide.sections.find(item => item.id === input.section)
  if (!section) throw new InstallationError(400, "invalid_request")
  return response({ kind: "section", source, memberActions, section })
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
      const [pin] = await tx.select({ audience: installs.audience }).from(installs)
        .where(atPin(principal.actor, ref)).limit(1).for("share")
      if (!pin) throw new InstallationError(409, "revision_conflict")
      if (!extensionAssigned(pin.audience, memberId)) throw new InstallationError(403, "forbidden")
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

export async function linkedInstallations(principal: Principal, ref: Reference, target: Reference) {
  const load = await snapshots(principal, ref, target)
  const consumer = await load(ref)
  const provider = await load(target)
  return {
    consumer, provider,
    async current() {
      const allowed = await access(principal)
      return await allowed(consumer.release) && await allowed(provider.release) && await currentPin(principal.actor, ref, target)
    },
    invoke(call: ExtensionInvocation, signal: AbortSignal, recheck: () => Promise<boolean>) {
      return dispatch(principal, provider, call, signal, recheck)
    },
  }
}

export async function callInstallation(principal: Principal, ref: Reference, call: ExtensionInvocation, signal: AbortSignal) {
  const snapshot = await loadInstallation(principal, ref)
  const { actor } = principal
  const { release } = snapshot
  return dispatch(principal, snapshot, call, signal, async () => {
    if (signal.aborted) return false
    const allowed = await access(principal)
    if (!await allowed(release) || !backendActions(release, actor.organizationId).includes(call.action)) return false
    return await currentPin(actor, ref) && !signal.aborted
  })
}

async function dispatch(principal: Principal, { release, pin }: ExtensionSnapshot, call: ExtensionInvocation,
  signal: AbortSignal, recheck: () => Promise<boolean>) {
  if (!pin.actions.includes(call.action)) throw new InstallationError(403, "forbidden")
  const { actor } = principal
  const active = () => recheck().catch(error => {
    if (error instanceof InstallationError) throw error
    throw new InstallationError(503, "extension_unavailable")
  })
  const reserve = () => reserveWrite(principal, pin, call)
  const result = await invokeBackend({
    release, pin, actor, call, signal, recheck: active, reserve,
    async openWorkspace(id, policy, deadline) {
      const { openWorkspace } = await import("./backend-workspace.js")
      return openWorkspace(principal, pin, id, policy, deadline)
    },
  }).catch(async error => {
    if (error instanceof InstallationError) throw error
    if (error instanceof InvalidExtensionInput) throw new InstallationError(400, "invalid_request")
    if (!await active()) throw new InstallationError(403, "forbidden")
    throw new InstallationError(502, "backend_unavailable")
  })
  return { result }
}

export async function installationStatus(principal: Principal, id: string, signal: AbortSignal) {
  const { organizationId, memberId } = normalizeActor(principal.actor)
  const allowed = await access(principal)
  const [row] = await db.$primary.select({
    digest: installs.digest, revision: installs.revision, audience: installs.audience, manifest: installs.manifest,
  }).from(installs).where(and(eq(installs.organizationId, organizationId), eq(installs.extensionId, id))).limit(1)
  if (!row?.digest || !extensionAssigned(row.audience, memberId)) return extensionStatus.parse({ id, status: "not_assigned" })
  const manifest = extensionManifest.safeParse(row.manifest)
  if (!manifest.success) return extensionStatus.parse({ id, status: "invalid_release" })
  if (!await allowed(manifest.data)) return extensionStatus.parse({ id, status: "permission_required" })
  const ref = { id, revision: row.revision, digest: row.digest }
  try {
    const { release } = await loadInstallation(principal, ref)
    if (release.backend) await validateBackend(release, organizationId, signal)
    const eligible = await access(principal)
    if (!await eligible(release) || !await currentPin(principal.actor, ref)) throw new InstallationError(403, "forbidden")
    return extensionStatus.parse({ id, status: "available", version: release.version,
      client: Boolean(release.client), backend: Boolean(release.backend) })
  } catch {
    const eligible = await access(principal)
    if (!await currentPin(principal.actor, ref)) throw new InstallationError(409, "revision_conflict")
    if (!await eligible(manifest.data)) return extensionStatus.parse({ id, status: "permission_required" })
    return extensionStatus.parse({ id, status: manifest.data.backend ? "service_unavailable" : "invalid_release" })
  }
}

async function reviewedRelease(input: ExtensionChange, signal: AbortSignal, existing?: string | null) {
  if (!input.release) return null
  const release = await verifyExtensionRelease(input.release, input.approvedDigest).catch(() => {
    throw new InstallationError(400, "invalid_release")
  })
  if (existing === input.approvedDigest) return release
  try {
    extensionPin.shape.actions.parse(backendActions(release, input.organizationId))
    if (release.backend) await validateBackend(release, input.organizationId, signal)
  } catch {
    throw new InstallationError(400, "invalid_backend")
  }
  return release
}

async function lockAccess(tx: Transaction, principal: Principal) {
  const subject = normalizeActor(principal.actor)
  await lockModuleAdministrator(tx, subject)
  const session = await activeSession(principal, tx)
  if (!checkFreshPrivilegedSession(session, session.maxAgeMs).ok ||
      !await lockFeatureForMutation(tx, subject.organizationId, subject.userId, "openworkModules", env.features)) {
    throw new InstallationError(403, "forbidden")
  }
}

async function approveModelRoute(tx: Transaction, principal: Principal, route: NonNullable<ExtensionManifest["modelRoute"]>) {
  const subject = normalizeActor(principal.actor)
  const grants = await resolvePermissionsForMember({ ...subject, database: tx })
  if (!env.gatewayEnabled || !grants.has("gateway_providers.manage")) throw new InstallationError(403, "forbidden")
  const { supportsGatewayPersistentResponses } = await import("@openwork-ee/gateway-upstreams/upstream")
  const current = await customerModelRoute(tx, subject.organizationId, route)
  if (!current || !supportsGatewayPersistentResponses(current, route.endpoint)) {
    throw new InstallationError(400, "invalid_model_route")
  }
}

async function checkBehaviorLimit(
  tx: Transaction, organizationId: ReturnType<typeof normalizeActor>["organizationId"],
  release: ExtensionManifest, audience: ExtensionAudience, retained?: Set<string>,
) {
  if (release.variants || !release.behaviors || (audience.mode === "members" && !audience.members.length)) return
  const rows = await tx.select({
    id: installs.extensionId, audience: installs.audience,
    plans: sql<number>`JSON_LENGTH(${installs.manifest}, '$.behaviors')`.mapWith(Number),
  }).from(installs).where(requestBehaviorInstallations(organizationId)).for("share")
  const proposed = release.behaviors.length
  const previous = rows.find(row => row.id === release.id)
  if (!retained && previous && previous.plans >= proposed) return

  const targets = audience.mode === "members" ? new Set(audience.members) : undefined
  const individual = new Map<string, number>()
  let mostIndividual = 0
  let shared = 0
  for (const row of rows) {
    if (row.id === release.id) continue
    const assigned = extensionAudience.parse(row.audience)
    if (assigned.mode === "everyone") {
      shared += row.plans
    } else {
      for (const id of assigned.members) {
        if (retained?.has(id) || (targets && !targets.has(id))) continue
        const total = (individual.get(id) ?? 0) + row.plans
        individual.set(id, total)
        mostIndividual = Math.max(mostIndividual, total)
      }
    }
  }
  if (proposed + shared + mostIndividual > MAX_REQUEST_BEHAVIORS) {
    throw new InstallationError(409, "custom_model_behavior_limit")
  }
}

async function checkedAudience(tx: Transaction, organizationId: ReturnType<typeof normalizeActor>["organizationId"], audience: ExtensionAudience, previous?: unknown) {
  if (audience.mode === "everyone" || !audience.members.length) return audience
  const ids = audience.members.map(id => normalizeDenTypeId("member", id)).sort()
  const members = await tx.select({ id: MemberTable.id }).from(MemberTable).where(and(
    eq(MemberTable.organizationId, organizationId), inArray(MemberTable.id, ids),
    isNull(MemberTable.removedAt), isNotNull(MemberTable.userId), isNotNull(MemberTable.joinedAt), eq(MemberTable.isSetupAgent, false),
  )).for("share")
  if (members.length !== ids.length) {
    const last = extensionAudience.safeParse(previous)
    const retained = new Set(last.success && last.data.mode === "members" ? last.data.members : [])
    const active = new Set(members.map(member => member.id))
    if (ids.some(id => !active.has(id) && !retained.has(id))) throw new InstallationError(400, "invalid_members")
    return { mode: "members", members: ids.filter(id => active.has(id)) } as const
  }
  return { mode: "members", members: ids } as const
}

export async function changeAudience(principal: Principal, id: string, input: ExtensionAudienceChange, signal: AbortSignal) {
  const { organizationId, memberId } = normalizeActor(principal.actor)
  if (input.organizationId !== organizationId) throw new InstallationError(403, "forbidden")
  await access(principal, true, true)
  const key = and(eq(installs.organizationId, organizationId), eq(installs.extensionId, id))
  const result = await db.transaction(async tx => {
    await lockAccess(tx, principal)
    const [current] = await tx.select({
      revision: installs.revision, digest: installs.digest, manifest: installs.manifest, audience: installs.audience, audienceRevision: installs.audienceRevision,
    }).from(installs).where(key).limit(1).for("update")
    if (!current || current.digest !== input.approvedDigest || current.revision !== input.expectedRevision ||
        current.audienceRevision !== input.expectedAudienceRevision) throw new InstallationError(409, "revision_conflict")
    const audience = await checkedAudience(tx, organizationId, input.audience, current.audience)
    const { revision, audienceRevision } = current
    const previous = extensionAudience.parse(current.audience)
    if (JSON.stringify(previous) === JSON.stringify(audience)) {
      return { revision, audienceRevision, unchanged: true }
    }
    const assigned = previous.mode === "members" ? new Set(previous.members) : undefined
    if (assigned && (audience.mode === "everyone" || audience.members.some(id => !assigned.has(id)))) {
      const manifest = extensionManifest.parse(current.manifest)
      if (manifest.modelRoute) await approveModelRoute(tx, principal, manifest.modelRoute)
      await checkBehaviorLimit(tx, organizationId, manifest, audience, assigned)
    }
    if (audienceRevision >= 0xffff_ffff) throw new InstallationError(409, "revision_limit")
    signal.throwIfAborted()
    await tx.update(installs).set({ audience, audienceRevision: audienceRevision + 1, updatedBy: memberId }).where(key)
    await enqueueWake(tx, { organizationId, extensionId: id })
    return { revision, audienceRevision: audienceRevision + 1 }
  })
  flushWakes()
  return result
}

const installationVersion = {
  revision: installs.revision, digest: installs.digest, audienceRevision: installs.audienceRevision,
}

function checkVersion(input: ExtensionChange, row?: { revision: number; digest: string | null; audienceRevision: number }) {
  const active = row?.digest ? row : undefined
  if ((active?.revision ?? 0) !== input.expectedRevision ||
      (input.release ? active?.audienceRevision !== input.expectedAudienceRevision : active?.digest !== input.approvedDigest)) {
    throw new InstallationError(409, "revision_conflict")
  }
}

export async function changeInstallation(principal: Principal, input: ExtensionChange, signal: AbortSignal) {
  const subject = normalizeActor(principal.actor)
  const { organizationId, memberId } = subject
  if (input.organizationId !== organizationId) throw new InstallationError(403, "forbidden")
  await access(principal, true, true)
  const key = and(eq(installs.organizationId, organizationId), eq(installs.extensionId, input.id))
  let existing: string | null | undefined
  if (input.release?.backend) {
    const [active] = await db.$primary.select(installationVersion).from(installs)
      .where(and(key, isNotNull(installs.digest))).limit(1)
    checkVersion(input, active)
    existing = active?.digest
  }
  const release = await reviewedRelease(input, signal, existing)
  signal.throwIfAborted()
  const result = await db.transaction(async tx => {
    await lockAccess(tx, principal)
    const [previous] = await tx.select({ ...installationVersion, audience: installs.audience }).from(installs)
      .where(key).limit(1).for("update")
    checkVersion(input, previous)
    if (release && !previous?.digest) {
      const [current] = await tx.select({ total: count() }).from(installs)
        .where(and(eq(installs.organizationId, organizationId), isNotNull(installs.digest)))
      if (!current || current.total >= MAX_EXTENSIONS) throw new InstallationError(409, "extension_limit")
    }
    if (release && previous?.digest === input.approvedDigest) return { revision: previous.revision, unchanged: true }
    if (release?.modelRoute) await approveModelRoute(tx, principal, release.modelRoute)
    const selected = input.audience ? await checkedAudience(tx, organizationId, input.audience) : undefined
    if (release && !previous?.digest && !selected) throw new InstallationError(400, "audience_required")
    if (release?.behaviors && !release.variants) {
      await checkBehaviorLimit(tx, organizationId, release, selected ?? extensionAudience.parse(previous?.audience))
    }
    const revision = (previous?.revision ?? 0) + 1
    if (revision > 0xffff_ffff) throw new InstallationError(409, "revision_limit")
    const { client, ...manifest } = release ?? { client: null }
    const values = {
      revision, updatedBy: memberId, digest: release ? input.approvedDigest : null,
      manifest: release ? manifest : null, client: client ?? null,
      ...(!release || selected ? { audience: selected ?? null, audienceRevision: 1 } : {}),
    }
    signal.throwIfAborted()
    if (previous) await tx.update(installs).set(values).where(key)
    else await tx.insert(installs).values({ ...values, organizationId, extensionId: input.id })
    await enqueueWake(tx, { organizationId, extensionId: input.id })
    return { revision }
  })
  flushWakes()
  return result
}
