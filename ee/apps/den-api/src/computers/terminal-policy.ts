import { eq } from "@openwork-ee/den-db/drizzle"
import { OrganizationTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { resolveSandboxRequirement } from "@openwork/types/den/agent-permissions"
import { readOrganizationComputerRules } from "@openwork/types/den/computer-inventory"
import { readAgentPermissionRulesForMember } from "../agent-permissions.js"
import { db } from "../db.js"

export async function terminalAllowed(organizationId: string): Promise<boolean> {
  if (!isDenTypeId("organization", organizationId)) return false
  const [organization] = await db.$primary.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable)
    .where(eq(OrganizationTable.id, organizationId)).limit(1)
  if (!organization) return false
  const { rules } = readOrganizationComputerRules(organization.metadata)
  return rules.nativeTerminals === true && rules.runCode
}

export async function nativeChatAllowed({ organizationId, memberId }: {
  organizationId: DenTypeId<"organization">
  memberId: DenTypeId<"member">
}): Promise<boolean> {
  const rules = await readAgentPermissionRulesForMember({ organizationId, orgMemberId: memberId })
  return !resolveSandboxRequirement(rules).use
}
