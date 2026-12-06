import { eq } from "@openwork-ee/den-db/drizzle"
import { OrganizationTable } from "@openwork-ee/den-db/schema"
import { assertManagedModelsAllowed, ManagedModelsPolicyError, readOrganizationMetadata } from "@openwork/types/den/managed-models-policy"
import { cache } from "./cache.js"
import { db } from "./db.js"
import { readOrganizationForAuthorization } from "./features.js"
import { shouldReadFromPrimary } from "./read-routing.js"
import { requestRead } from "./request-reads.js"

type OrganizationId = typeof OrganizationTable.$inferSelect.id

export const ORGANIZATION_DELETION_METADATA_KEY = "deletionInProgress"

export async function updateOrganizationMetadata(
  organizationId: OrganizationId,
  transform: (metadata: Record<string, unknown>) => Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const metadata = await db.transaction(async (tx) => {
    const [organization] = await tx
      .select({ metadata: OrganizationTable.metadata })
      .from(OrganizationTable)
      .where(eq(OrganizationTable.id, organizationId))
      .limit(1)
      .for("update")
    if (!organization) throw new ManagedModelsPolicyError("managed_models_policy_unavailable")

    const next = readOrganizationMetadata(transform(readOrganizationMetadata(organization.metadata)))
    await tx.update(OrganizationTable).set({ metadata: next }).where(eq(OrganizationTable.id, organizationId))
    return next
  })
  await cache.inventory.bump([organizationId])
  return metadata
}

export function readOrganizationMetadataColumn(organizationId: OrganizationId): Promise<{ metadata: typeof OrganizationTable.$inferSelect.metadata } | null> {
  const primary = shouldReadFromPrimary()
  return requestRead(`organization-metadata:${primary ? "primary" : "cached"}:${organizationId}`, async () => {
    if (!primary) {
      const read = await readOrganizationForAuthorization(organizationId)
      return read ? { metadata: read.organization.metadata } : null
    }
    const [organization] = await db
      .select({ metadata: OrganizationTable.metadata })
      .from(OrganizationTable)
      .where(eq(OrganizationTable.id, organizationId))
      .limit(1)
    return organization ?? null
  })
}

export async function assertOrganizationManagedModelsAllowed(organizationId: OrganizationId): Promise<void> {
  let metadata: unknown
  try {
    const organization = await readOrganizationMetadataColumn(organizationId)
    if (!organization) throw new ManagedModelsPolicyError("managed_models_policy_unavailable")
    metadata = organization.metadata
  } catch {
    throw new ManagedModelsPolicyError("managed_models_policy_unavailable")
  }
  assertManagedModelsAllowed(metadata)
}
