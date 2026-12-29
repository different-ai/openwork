import { and, eq, isNotNull, isNull, sql } from "drizzle-orm"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { FeatureEnvironment } from "@openwork/features"
import { readOrganizationMetadata } from "@openwork/types/den/managed-models-policy"
import { extensionAssigned, MAX_EXTENSIONS, sha256, verifyExtensionRelease } from "@openwork/types/extensions"
import type { DenDb } from "./client"
import { readFeatures } from "./organization-features"
import { AuthUserTable } from "./schema/auth"
import { MemberTable, OrganizationTable } from "./schema/org"
import { ExtensionInstallationsTable as installs } from "./schema/organization-extensions"

export { persistentGatewayRoute, type PersistentGatewayRoute } from "./persistent-routes"

export async function persistentApproval(
  db: Pick<DenDb, "$primary">,
  features: FeatureEnvironment,
  actor: { organizationId: string; orgMembershipId: string; userId?: string },
): Promise<{ pin: string; variant: string } | undefined> {
  try {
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
    const pin = [row.id, row.revision, row.digest].join(":")
    const hash = await sha256([organizationId, memberId, pin].join(":"))
    return { pin, variant: "ow_persist_" + hash.slice(0, 24) }
  } catch {
    return undefined
  }
}
