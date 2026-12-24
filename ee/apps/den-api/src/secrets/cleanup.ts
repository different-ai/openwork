import { and, eq } from "@openwork-ee/den-db/drizzle"
import { OrgSecretGrantTable, OrgSecretRuleTable, OrgSecretTable, OrgSecretUseTable } from "@openwork-ee/den-db/schema"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import type { db } from "../db.js"

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

export function orgSecretTableMissing(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const message = "message" in error && typeof error.message === "string" ? error.message : ""
  const missing =
    ("errno" in error && error.errno === 1146) ||
    ("code" in error && error.code === "ER_NO_SUCH_TABLE") ||
    /\(errno 1146\)/.test(message)
  if (missing && /\bTable '(?:[^']+\.)?org_secret(?:_grant|_rule|_use)?' doesn't exist\b/i.test(message)) {
    return true
  }
  return ("cause" in error && orgSecretTableMissing(error.cause)) || ("body" in error && orgSecretTableMissing(error.body))
}

export async function deleteTeamOrgSecretsState(
  tx: Transaction,
  organizationId: DenTypeId<"organization">,
  teamId: DenTypeId<"team">,
) {
  try {
    await tx
      .delete(OrgSecretGrantTable)
      .where(and(eq(OrgSecretGrantTable.organization_id, organizationId), eq(OrgSecretGrantTable.team_id, teamId)))
    await tx
      .delete(OrgSecretRuleTable)
      .where(
        and(
          eq(OrgSecretRuleTable.organization_id, organizationId),
          eq(OrgSecretRuleTable.subject_kind, "team"),
          eq(OrgSecretRuleTable.subject_id, teamId),
        ),
      )
  } catch (error) {
    if (!orgSecretTableMissing(error)) throw error
  }
}

export async function deleteOrganizationOrgSecrets(
  tx: Transaction,
  organizationId: DenTypeId<"organization">,
) {
  try {
    await tx.delete(OrgSecretUseTable).where(eq(OrgSecretUseTable.organization_id, organizationId))
  } catch (error) {
    if (!orgSecretTableMissing(error)) throw error
  }
  try {
    await tx.delete(OrgSecretRuleTable).where(eq(OrgSecretRuleTable.organization_id, organizationId))
    await tx.delete(OrgSecretGrantTable).where(eq(OrgSecretGrantTable.organization_id, organizationId))
    await tx.delete(OrgSecretTable).where(eq(OrgSecretTable.organization_id, organizationId))
  } catch (error) {
    if (!orgSecretTableMissing(error)) throw error
  }
}
