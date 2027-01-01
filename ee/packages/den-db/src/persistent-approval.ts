import { and, eq, isNotNull, isNull, sql } from "drizzle-orm"
import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import type { FeatureEnvironment } from "@openwork/features"
import { readOrganizationMetadata } from "@openwork/types/den/managed-models-policy"
import { modelRoute, nativeGatewayEffort, behaviorLabelKey, extensionAssigned, MAX_EXTENSIONS, sha256, verifyExtensionRelease, type ExtensionManifest } from "@openwork/types/extensions"
import type { DenDb } from "./client"
import { readFeatures } from "./organization-features"
import { AuthUserTable } from "./schema/auth"
import { MemberTable, OrganizationTable } from "./schema/org"
import { ExtensionInstallationsTable as installs } from "./schema/organization-extensions"
import { customerModelRoute } from "./customer-model-route"
export { customerModelRoute } from "./customer-model-route"
export { persistentGatewayRoute, type PersistentGatewayRoute } from "./persistent-routes"

type Approval = { pin: string; variant: string; scheduled?: RequestBehavior["plan"]; modelRoute?: ExtensionManifest["modelRoute"] }

type GrantInput = [db: Pick<DenDb, "$primary">, features: FeatureEnvironment,
  actor: { organizationId: string; orgMembershipId: string; userId?: string }]

async function behaviorMember(...[db, features, actor]: GrantInput) {
  const organizationId = normalizeDenTypeId("organization", actor.organizationId)
  const memberId = normalizeDenTypeId("member", actor.orgMembershipId)
  const primary = db.$primary
  const [member] = await primary.select({ userId: AuthUserTable.id, metadata: OrganizationTable.metadata })
    .from(MemberTable)
    .innerJoin(OrganizationTable, eq(OrganizationTable.id, MemberTable.organizationId))
    .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(eq(MemberTable.organizationId, organizationId), eq(MemberTable.id, memberId),
      isNull(MemberTable.removedAt), eq(MemberTable.isSetupAgent, false))).limit(1)
  if (!member?.userId || (actor.userId !== undefined && actor.userId !== member.userId)
    || "deletionInProgress" in readOrganizationMetadata(member.metadata)) return undefined
  const granted = await readFeatures(primary, organizationId, features, { userId: member.userId })
  if (granted.openworkModules !== true) return undefined
  return { primary, organizationId, memberId }
}

export type RequestBehavior = {
  pin: string
  variant: string
  label: string
  description?: string
  behaviorId: string
  plan: NonNullable<ExtensionManifest["behaviors"]>[number]
}

export const MAX_REQUEST_BEHAVIORS = 32

export function requestBehaviorInstallations(organizationId: DenTypeId<"organization">) {
  return and(eq(installs.organizationId, organizationId), isNotNull(installs.digest),
    isNull(installs.client), sql`JSON_EXTRACT(${installs.manifest}, '$.behaviors') IS NOT NULL`,
    sql`JSON_EXTRACT(${installs.manifest}, '$.variants') IS NULL`)
}

export async function requestBehaviorApprovals(...args: GrantInput): Promise<RequestBehavior[]> {
  try {
    const scope = await behaviorMember(...args)
    if (!scope) return []
    const { primary, organizationId, memberId } = scope
    const rows = await primary.select({
      id: installs.extensionId, revision: installs.revision, digest: installs.digest,
      manifest: installs.manifest, audience: installs.audience,
    }).from(installs).where(requestBehaviorInstallations(organizationId)).limit(MAX_EXTENSIONS + 1)
    if (rows.length > MAX_EXTENSIONS) return []
    const grants: RequestBehavior[] = []
    for (const row of rows) {
      if (!row.digest || !extensionAssigned(row.audience, memberId)) continue
      const release = await verifyExtensionRelease(row.manifest, row.digest)
      if (release.id !== row.id || release.variants || !release.behaviors || !Number.isInteger(row.revision)
        || row.revision < 1 || row.revision > 0xffffffff) return []
      const pin = [row.id, row.revision, row.digest].join(":")
      for (const plan of release.behaviors) {
        const hash = await sha256([organizationId, memberId, pin, plan.id].join(":"))
        grants.push({ pin, variant: "ow_behavior_" + hash.slice(0, 24),
          behaviorId: plan.id, label: plan.label, ...(plan.description && { description: plan.description }), plan })
      }
    }
    if (grants.length > MAX_REQUEST_BEHAVIORS) return []
    const keys = grants.map(grant => behaviorLabelKey(grant.label))
    return grants.filter((_, index) => keys.indexOf(keys[index]) === keys.lastIndexOf(keys[index]))
      .sort((a, b) => a.variant.localeCompare(b.variant))
  } catch {
    return []
  }
}

export async function nativePersistentApproval(
  db: Pick<DenDb, "$primary">,
  actor: { organizationId: string; orgMembershipId: string },
  route: { gatewayProviderId: string; modelGroupId: string; credentialSetId: string; modelId: string; endpoint: string },
) {
  if (!["false", "0"].includes(process.env.OPENWORK_DISABLE_PERSISTENT ?? "false")) return
  const { gatewayProviderId, modelGroupId, credentialSetId, modelId, endpoint } = route
  const parsed = modelRoute.safeParse({ gatewayProviderId, modelGroupId, credentialSetId, modelId, endpoint })
  if (!parsed.success) return
  const current = await customerModelRoute(db.$primary, actor.organizationId, parsed.data)
  if (current?.provider.settings.persistentReasoning !== "enabled") return
  return nativeGatewayEffort(actor.organizationId, actor.orgMembershipId)
}

export async function persistentApproval(
  db: Pick<DenDb, "$primary">,
  features: FeatureEnvironment,
  actor: { organizationId: string; orgMembershipId: string; userId?: string },
): Promise<Approval | undefined> {
  if (!["false", "0"].includes(process.env.OPENWORK_DISABLE_PERSISTENT ?? "false")) return undefined
  try {
    const scope = await behaviorMember(db, features, actor)
    if (!scope) return undefined
    const { primary, organizationId, memberId } = scope
    const rows = await primary.select({
      id: installs.extensionId, revision: installs.revision, digest: installs.digest, manifest: installs.manifest, audience: installs.audience,
      hasClient: sql<number>`${installs.client} IS NOT NULL`.mapWith(Number),
    }).from(installs).where(and(eq(installs.organizationId, organizationId), isNotNull(installs.digest),
      sql`JSON_EXTRACT(${installs.manifest}, '$.variants') IS NOT NULL`)).limit(MAX_EXTENSIONS + 1)
    if (rows.length > MAX_EXTENSIONS) return undefined
    const assigned = rows.filter(row => extensionAssigned(row.audience, memberId))
    const row = assigned[0]
    if (assigned.length !== 1 || !row?.digest || row.hasClient !== 0
      || !Number.isInteger(row.revision) || row.revision < 1 || row.revision > 0xffffffff) return undefined
    const release = await verifyExtensionRelease(row.manifest, row.digest)
    if (release.id !== row.id || release.client || release.backend || release.permissions.length || release.requiredPermissions.length
      || release.variants?.length !== 1) return undefined
    const variant = release.variants[0]
    if (variant.id !== "persistent" || variant.behavior !== "openai.responses.persistent"
      || variant.model !== "gpt-6.3-astra" || variant.deadline !== "24h") return undefined
    const { modelRoute } = release
    if (modelRoute && !await customerModelRoute(primary, organizationId, modelRoute)) return undefined
    const pin = [row.id, row.revision, row.digest].join(":")
    const hash = await sha256([organizationId, memberId, pin].join(":"))
    const scheduled = release.behaviors?.[0]
    return { pin, variant: "ow_persist_" + hash.slice(0, 24),
      ...(scheduled && { scheduled }), ...(modelRoute ? { modelRoute } : {}) }
  } catch {
    return undefined
  }
}
