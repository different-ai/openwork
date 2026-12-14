import { createHash } from "node:crypto"
import { and, eq, sql } from "@openwork-ee/den-db/drizzle"
import { OAuthRefreshTokenTable as refresh } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { stripAccessTokenAuthorizationScheme } from "better-auth/oauth2"
import { decodeJwt } from "jose"
import { cache, type ActiveSignIn } from "../cache.js"
import { db } from "../db.js"
import { isPoppyClientId } from "../poppy/client-profile.js"

const domain = "den:mcp:sign-in:v1:"
export function signInId(authorizationCodeId: string) {
  return createHash("sha256").update(domain).update(authorizationCodeId).digest("hex")
}

type Identity = { id: string; clientId: string; userId: string }
type Select = (identity: Identity, primary: boolean) => Promise<ActiveSignIn | null>

function matchesLineage({ id, clientId, userId }: Identity) {
  return and(
    eq(refresh.userId, normalizeDenTypeId("user", userId)), eq(refresh.clientId, clientId),
    sql`sha2(concat(${domain}, ${refresh.authorizationCodeId}), 256) = ${id}`,
  )
}

const selectLineage: Select = async (identity, primary) => {
  const [row] = await (primary ? db.$primary : db).select({
    explicitlyRevoked: sql<number | null>`max(${refresh.revoked} is not null and ${refresh.rotatedAt} is null)`,
    // Rotation retains the original authentication time. Incomplete lineage stays unknown.
    authTimeMs: sql<string | number | null>`case when count(${refresh.authTime}) = count(*)
      then unix_timestamp(min(${refresh.authTime})) * 1000 end`,
  }).from(refresh).where(matchesLineage(identity))
  if (row?.explicitlyRevoked == null || Number(row.explicitlyRevoked) !== 0) return null
  const authTimeMs = Number(row.authTimeMs)
  return { authTimeMs: Number.isSafeInteger(authTimeMs) && authTimeMs > 0 ? authTimeMs : null }
}

let select = selectLineage
export function setMcpSignInLivenessDependenciesForTest(input: { select: Select }) {
  const previous = select
  select = input.select
  return () => { select = previous }
}

export async function getMcpSignIn(identity: Identity) {
  if (!/^[0-9a-f]{64}$/.test(identity.id) || !identity.clientId) return "missing"
  try {
    return await cache.auth.signIn(identity, async (primaryOnly) =>
      (!primaryOnly ? await select(identity, false) : null) ?? await select(identity, true)) ?? "missing"
  } catch (error) {
    // Driver messages can include SQL and parameters. Log only the error code or class.
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error
    const code = cause instanceof Error && "code" in cause ? cause.code : undefined
    const detail = typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code) ? code
      : cause instanceof Error && /^[\w.]{1,64}$/.test(cause.name) ? cause.name : "unknown"
    console.error("mcp_sign_in_liveness_check_failed", { error: detail })
    return "check_failed"
  }
}

type TokenHelpers = { hash: (value: string) => string; strip: (value: string) => string | null }
type TokenRequest = { body?: Record<string, unknown> }
async function refreshLineage(helpers: TokenHelpers, token: unknown, clientId: string) {
  const secret = typeof token === "string" && helpers.strip(token)
  if (!secret) return null
  const [row] = await db.$primary.select({ authorizationCodeId: refresh.authorizationCodeId, revoked: refresh.revoked, rotatedAt: refresh.rotatedAt, userId: refresh.userId, clientId: refresh.clientId })
    .from(refresh).where(and(eq(refresh.token, helpers.hash(secret)), eq(refresh.clientId, clientId))).limit(1)
  return row?.clientId === clientId ? row : null
}

export async function issuedSignInId(input: TokenRequest & TokenHelpers & { clientId: string; userId?: string; grantType?: string }) {
  if (!isPoppyClientId(input.clientId) || !input.userId) return null
  if (input.grantType === "authorization_code" && typeof input.body?.code === "string" && input.body.code) {
    return signInId(input.hash(input.body.code))
  }
  if (input.grantType !== "refresh_token") return null
  const row = await refreshLineage(input, input.body?.refresh_token, input.clientId)
  return row?.authorizationCodeId && row.userId === input.userId ? signInId(row.authorizationCodeId) : null
}

export async function tombstoneRevokedSignIn(input: TokenRequest & TokenHelpers) {
  const assertion = input.body?.client_assertion
  if (typeof assertion !== "string" || input.body?.client_assertion_type !== "urn:ietf:params:oauth:client-assertion-type:jwt-bearer") return
  const clientId = decodeJwt(assertion).sub
  if (!isPoppyClientId(clientId)) return
  const token = input.body?.token
  if (typeof token !== "string") return
  const row = await refreshLineage(input, stripAccessTokenAuthorizationScheme(token), clientId)
  if (row?.authorizationCodeId && row.revoked && !row.rotatedAt) await cache.auth.revokeSignIn(signInId(row.authorizationCodeId))
}
