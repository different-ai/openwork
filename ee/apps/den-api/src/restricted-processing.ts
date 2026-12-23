import { eq } from "@openwork-ee/den-db/drizzle"
import { OrganizationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { permitsStandardProcessing } from "@openwork/types/den/managed-models-policy"
import { db } from "./db.js"

export const processingPolicy = { standardProcessingAllowed }

export async function standardProcessingAllowed(organizationId: string): Promise<boolean> {
  if (process.env.OPENWORK_RESTRICTED_ORGANIZATION_ID) return false
  const id = normalizeDenTypeId("organization", organizationId)
  const [org] = await db.$primary.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable)
    .where(eq(OrganizationTable.id, id)).limit(1)
  return permitsStandardProcessing(org?.metadata)
}
