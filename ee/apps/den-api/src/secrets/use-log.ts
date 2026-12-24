import {
  type OrgSecretType,
  type OrgSecretUseOutcome,
  type OrgSecretUseSurface,
  OrgSecretUseTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "../db.js"
import { orgSecretTableMissing } from "./cleanup.js"

type OrganizationId = DenTypeId<"organization">
type SecretId = DenTypeId<"orgSecret">
type MemberId = DenTypeId<"member">
type AgentId = DenTypeId<"personalAgent">

export async function recordOrgSecretUse(input: {
  organizationId: OrganizationId
  secretId: SecretId
  secretName: string
  secretType: OrgSecretType
  memberId: MemberId
  agentId?: AgentId | null
  surface: OrgSecretUseSurface
  target: string
  outcome: OrgSecretUseOutcome
  approval?: "once" | "always" | null
}): Promise<void> {
  try {
    await db.insert(OrgSecretUseTable).values({
      id: createDenTypeId("orgSecretUse"),
      organization_id: input.organizationId,
      secret_id: input.secretId,
      secret_name: input.secretName,
      secret_type: input.secretType,
      member_id: input.memberId,
      agent_id: input.agentId ?? null,
      surface: input.surface,
      target: input.target.slice(0, 255),
      outcome: input.outcome,
      approval: input.approval ?? null,
    })
  } catch (error) {
    if (!orgSecretTableMissing(error)) throw error
  }
}
