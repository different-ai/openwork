import { and, eq, gt, lt } from "@openwork-ee/den-db/drizzle"
import { AuthVerificationTable } from "@openwork-ee/den-db/schema"
import { db } from "../db.js"

const identifier = "external-mcp-oauth-state"

export const externalMcpOAuthStateStore = {
  async save(id: string, value: string, expiresAt: Date): Promise<void> {
    await db.delete(AuthVerificationTable).where(and(eq(AuthVerificationTable.identifier, identifier), lt(AuthVerificationTable.expiresAt, new Date())))
    await db.insert(AuthVerificationTable).values({ id, identifier, value, expiresAt })
  },
  async read(id: string, now: Date): Promise<string | null> {
    const [row] = await db.$primary.select({ value: AuthVerificationTable.value }).from(AuthVerificationTable)
      .where(and(eq(AuthVerificationTable.id, id), eq(AuthVerificationTable.identifier, identifier), gt(AuthVerificationTable.expiresAt, now)))
      .limit(1)
    return row?.value ?? null
  },
}
