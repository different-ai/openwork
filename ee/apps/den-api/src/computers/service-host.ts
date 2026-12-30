import { timingSafeEqual } from "node:crypto"
import { and, eq, isNotNull, isNull } from "@openwork-ee/den-db/drizzle"
import { readFeatures } from "@openwork-ee/den-db/organization-features"
import { ExtensionInstallationsTable as installs, MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { permitsStandardProcessing, readOrganizationMetadata } from "@openwork/types/den/managed-models-policy"
import { extensionManifest, extensionPin } from "@openwork/types/extensions"
import { db } from "../db.js"
import { env } from "../env.js"
import { ORGANIZATION_DELETION_METADATA_KEY } from "../organization-metadata.js"
import { computerBinding, isComputerBinding, type ComputerScope } from "./service-protocol.js"

function activeOrganization(metadata: unknown) {
  return !process.env.OPENWORK_RESTRICTED_ORGANIZATION_ID && permitsStandardProcessing(metadata) &&
    !(ORGANIZATION_DELETION_METADATA_KEY in readOrganizationMetadata(metadata))
}

async function serviceFeaturesEnabled(organizationId: string, userId?: string) {
  const features = await readFeatures(db.$primary, organizationId, env.features, { userId })
  return features.openworkModules && features.computers
}

export async function authorizeServiceHost(scope: ComputerScope, token: string): Promise<boolean> {
  const { organizationId, extensionId, digest } = scope
  if (!isDenTypeId("organization", organizationId) || !extensionPin.shape.id.safeParse(extensionId).success ||
      !extensionPin.shape.digest.safeParse(digest).success || !/^[a-f0-9]{64}$/.test(token)) return false

  const [pin] = await db.$primary.select({ digest: installs.digest, manifest: installs.manifest, metadata: OrganizationTable.metadata })
    .from(installs).innerJoin(OrganizationTable, eq(OrganizationTable.id, installs.organizationId))
    .where(and(eq(installs.organizationId, organizationId), eq(installs.extensionId, extensionId),
      eq(installs.digest, digest), isNotNull(installs.client))).limit(1)
  if (!pin || pin.digest !== digest || !activeOrganization(pin.metadata)) return false
  const manifest = extensionManifest.safeParse(pin.manifest)
  if (!manifest.success || manifest.data.id !== extensionId) return false
  const binding = manifest.data.backend?.binding
  if (!binding || !isComputerBinding(binding) ||
      !timingSafeEqual(Buffer.from(binding), Buffer.from(computerBinding(organizationId, extensionId, token)))) return false
  return serviceFeaturesEnabled(organizationId)
}

export async function serviceMemberEnabled(actor: { organizationId: string; userId: string }): Promise<boolean> {
  const { organizationId, userId } = actor
  if (!isDenTypeId("organization", organizationId) || !isDenTypeId("user", userId)) return false
  const [member] = await db.$primary.select({ metadata: OrganizationTable.metadata })
    .from(MemberTable).innerJoin(OrganizationTable, eq(OrganizationTable.id, MemberTable.organizationId))
    .where(and(eq(MemberTable.organizationId, organizationId), eq(MemberTable.userId, userId),
      isNotNull(MemberTable.joinedAt), isNull(MemberTable.removedAt), eq(MemberTable.isSetupAgent, false))).limit(1)
  return !!member && activeOrganization(member.metadata) && serviceFeaturesEnabled(organizationId, userId)
}
