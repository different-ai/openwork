import { and, eq } from "@openwork-ee/den-db/drizzle"
import { CloudComputerTeamGrantTable as Grant } from "@openwork-ee/den-db/schema"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import type { db } from "./db.js"

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

export function teamGrantTableMissing(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const message = "message" in error && typeof error.message === "string" ? error.message : ""
  const missing = ("errno" in error && error.errno === 1146) || ("code" in error && error.code === "ER_NO_SUCH_TABLE") || /\(errno 1146\)/.test(message)
  if (missing && /\bTable '(?:[^']+\.)?cloud_computer_team_grant' doesn't exist\b/i.test(message)) return true
  return ("cause" in error && teamGrantTableMissing(error.cause)) || ("body" in error && teamGrantTableMissing(error.body))
}

export async function deleteComputerTeamGrants(tx: Transaction, organizationId: DenTypeId<"organization">, teamId?: DenTypeId<"team">) {
  try {
    await tx.delete(Grant).where(and(eq(Grant.organization_id, organizationId), teamId ? eq(Grant.team_id, teamId) : undefined))
  } catch (error) {
    if (!teamGrantTableMissing(error)) throw error
  }
}
