import { createHash } from "node:crypto"
import type { ConnectedAccountTable, ExternalMcpConnectionTable } from "@openwork-ee/den-db/schema"
import { fingerprintReadinessIdentity } from "./external-mcp-readiness-identity.js"

export function externalMcpWriteIdentity(connection: typeof ExternalMcpConnectionTable.$inferSelect, account: typeof ConnectedAccountTable.$inferSelect | null) {
  const credential = connection.credentialMode === "per_member" ? account?.accessToken
    : connection.authType === "oauth" ? connection.accessToken : connection.apiKey
  return createHash("sha256").update(JSON.stringify([
    fingerprintReadinessIdentity(connection, account), connection.requestHeaders, credential,
  ])).digest("hex")
}
