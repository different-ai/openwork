import { setTimeout as delay } from "node:timers/promises"
import { and, asc, desc, eq, gt, isNull, isNotNull, lt, ne, or } from "@openwork-ee/den-db/drizzle"
import { OAuthAccessTokenTable as access, OAuthClientTable as client, OAuthConsentTable as consent, OAuthRefreshTokenTable as refresh, OrganizationTable as org } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { DEN_MCP_FIRST_PARTY_CLIENT_ID } from "./auth.js"
import { recordAppDisconnected } from "./audit/domain/oauth-tokens.js"
import { cache } from "./cache.js"
import { db } from "./db.js"
import { keysetPage } from "./list-pagination.js"
import { readStoredScopes } from "./mcp/auth.js"
import { DEN_MCP_HEADLESS_RUN_CLIENT_ID } from "./mcp/headless-run-token.js"
import { signInId } from "./mcp/sign-in-liveness.js"
import { WORKBOT_OAUTH_CLIENT_ID } from "./workbot/config.js"

function ownedExternalConsent(userId: string) {
  return and(eq(consent.userId, normalizeDenTypeId("user", userId)),
    ...[DEN_MCP_FIRST_PARTY_CLIENT_ID, DEN_MCP_HEADLESS_RUN_CLIENT_ID, WORKBOT_OAUTH_CLIENT_ID].map(id => ne(consent.clientId, id)))
}

export async function listConnectedApps(userId: string, { cursor, limit }: {
  cursor?: { at: Date; id: typeof consent.$inferSelect.id }; limit: number
}) {
  const rows = await db.$primary.select({ id: consent.id, clientId: consent.clientId, name: client.name,
    organizationId: consent.referenceId, organizationName: org.name, scopes: consent.scopes, connectedAt: consent.createdAt,
  }).from(consent).leftJoin(client, eq(consent.clientId, client.clientId)).leftJoin(org, eq(consent.referenceId, org.id))
    .where(and(ownedExternalConsent(userId), cursor && or(
      lt(consent.createdAt, cursor.at), and(eq(consent.createdAt, cursor.at), gt(consent.id, cursor.id)),
    )))
    .orderBy(desc(consent.createdAt), asc(consent.id)).limit(limit + 1)
  const { items, nextCursor } = keysetPage(rows, limit, row => ({ at: row.connectedAt, id: row.id }))
  return { items: items.map(row => ({ ...row, scopes: readStoredScopes(row.scopes), connectedAt: row.connectedAt.toISOString() })), nextCursor }
}

function eraseGrant(userId: string, id: ReturnType<typeof normalizeDenTypeId<"oauthConsent">>) {
  return db.transaction(async tx => {
    const [grant] = await tx.select().from(consent).where(and(ownedExternalConsent(userId), eq(consent.id, id))).for("update")
    if (!grant?.userId) return null
    const reference = grant.referenceId
    const owned = (table: typeof access | typeof refresh) => and(eq(table.userId, normalizeDenTypeId("user", userId)),
      eq(table.clientId, grant.clientId), reference === null ? isNull(table.referenceId) : eq(table.referenceId, reference))
    const lineages = await tx.select({ code: refresh.authorizationCodeId, rotatedAt: refresh.rotatedAt,
      replaySaved: isNotNull(refresh.rotationReplayResponse),
    }).from(refresh).where(owned(refresh)).for("update")
    // Rotation is two separate writes. If it already won the CAS, let it
    // insert its child before erasing credentials. If it hasn't, erasing the
    // locked row makes the provider's CAS fail. A saved replay is written
    // only after the child exists.
    const settled = new Set(lineages.flatMap(row => row.code && !row.rotatedAt ? [row.code] : []))
    if (lineages.some(row => row.rotatedAt && !Number(row.replaySaved) && !(row.code && settled.has(row.code)))) return "rotation_pending" as const
    await tx.delete(access).where(owned(access))
    // Erasure also prevents a later replay from reaching the provider's
    // client/user-wide reuse handler and destroying grants in other orgs.
    await tx.delete(refresh).where(owned(refresh))
    await tx.delete(consent).where(eq(consent.id, grant.id))
    return { grant, lineages: new Set(lineages.flatMap(({ code }) => code ? [signInId(code)] : [])) }
  })
}

export async function disconnectApp(userId: string, consentId: string) {
  const id = normalizeDenTypeId("oauthConsent", consentId)
  let disconnected = await eraseGrant(userId, id)
  for (const wait of [20, 80, 200]) {
    if (disconnected !== "rotation_pending") break
    await delay(wait)
    disconnected = await eraseGrant(userId, id)
  }
  if (disconnected === "rotation_pending") return disconnected
  if (!disconnected) return "missing"
  const { grant, lineages } = disconnected
  try {
    await Promise.all([cache.auth.revokeGrant(grant.id), ...Array.from(lineages, lineage => cache.auth.revokeSignIn(lineage))])
  } finally {
    await recordAppDisconnected({ userId, organizationId: grant.referenceId, consentId: grant.id, clientId: grant.clientId, scopes: readStoredScopes(grant.scopes) })
  }
  return "disconnected"
}
