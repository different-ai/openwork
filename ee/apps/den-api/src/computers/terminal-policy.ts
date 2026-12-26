import { eq } from "@openwork-ee/den-db/drizzle"
import { OrganizationTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { readOrganizationComputerRules } from "@openwork/types/den/computer-inventory"
import { db } from "../db.js"

export async function terminalAllowed(organizationId: string): Promise<boolean> {
  if (!isDenTypeId("organization", organizationId)) return false
  const [organization] = await db.$primary.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable)
    .where(eq(OrganizationTable.id, organizationId)).limit(1)
  if (!organization) return false
  const { rules } = readOrganizationComputerRules(organization.metadata)
  return rules.nativeTerminals === true && rules.runCode
}
