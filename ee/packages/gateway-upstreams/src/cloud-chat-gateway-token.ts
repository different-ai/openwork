import { createHmac, timingSafeEqual } from "node:crypto"

export const CLOUD_CHAT_GATEWAY_TOKEN_PREFIX = "ow_gw_cc_"
export const CLOUD_CHAT_GATEWAY_TOKEN_TTL_SECONDS = 300
export const CLOUD_CHAT_GATEWAY_TOKEN_MAX_TTL_SECONDS = 900

const orgIdPattern = /^org_[0-9a-z]{26}$/
const memberIdPattern = /^om_[0-9a-z]{26}$/
const tokenPattern = /^ow_gw_cc_([A-Za-z0-9_-]{16,512})\.([A-Za-z0-9_-]{43})$/

export type CloudChatGatewayTokenScope = {
  organizationId: string
  memberId: string
}

export type VerifiedCloudChatGatewayToken = CloudChatGatewayTokenScope & {
  expiresAt: number
}

function signingKey(sharedSecret: string) {
  return createHmac("sha256", sharedSecret).update("openwork-cloud-chat-gateway-token-v1").digest()
}

function signPayload(sharedSecret: string, encodedPayload: string) {
  return createHmac("sha256", new Uint8Array(signingKey(sharedSecret)))
    .update(`openwork-cloud-chat-gateway-token-v1:${encodedPayload}`)
    .digest("base64url")
}

export function isCloudChatGatewayToken(value: string): boolean {
  return value.startsWith(CLOUD_CHAT_GATEWAY_TOKEN_PREFIX)
}

/** Issue a short-lived HMAC-signed gateway token scoped to one organization member for Cloud chat inference. */
export function signCloudChatGatewayToken(
  sharedSecret: string,
  scope: CloudChatGatewayTokenScope,
  options?: { now?: number; ttlSeconds?: number },
): { token: string; expiresAt: number } {
  if (!sharedSecret || sharedSecret.length < 16) throw new Error("Cloud chat gateway signing secret is required.")
  if (!orgIdPattern.test(scope.organizationId) || !memberIdPattern.test(scope.memberId)) {
    throw new Error("Invalid Cloud chat gateway token scope.")
  }
  const now = options?.now ?? Date.now()
  const ttlSeconds = options?.ttlSeconds ?? CLOUD_CHAT_GATEWAY_TOKEN_TTL_SECONDS
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > CLOUD_CHAT_GATEWAY_TOKEN_MAX_TTL_SECONDS) {
    throw new Error("Invalid Cloud chat gateway token TTL.")
  }
  const exp = Math.floor(now / 1000) + ttlSeconds
  const encodedPayload = Buffer.from(JSON.stringify({
    v: 1,
    org: scope.organizationId,
    mem: scope.memberId,
    exp,
  }), "utf8").toString("base64url")
  const signature = signPayload(sharedSecret, encodedPayload)
  return {
    token: `${CLOUD_CHAT_GATEWAY_TOKEN_PREFIX}${encodedPayload}.${signature}`,
    expiresAt: exp * 1000,
  }
}

/** Verify signature, structure, and expiry of a short-lived Cloud chat gateway token. */
export function verifyCloudChatGatewayToken(
  sharedSecret: string | undefined,
  token: string,
  now = Date.now(),
): VerifiedCloudChatGatewayToken | null {
  if (!sharedSecret || sharedSecret.length < 16) return null
  const match = tokenPattern.exec(token)
  if (!match?.[1] || !match[2]) return null
  const [, encodedPayload, signature] = match
  const expected = Buffer.from(signPayload(sharedSecret, encodedPayload))
  const actual = Buffer.from(signature)
  if (expected.length !== actual.length || !timingSafeEqual(new Uint8Array(expected), new Uint8Array(actual))) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null
  const fields = new Map<string, unknown>(Object.entries(parsed))
  if (fields.size !== 4 || fields.get("v") !== 1) return null
  const org = fields.get("org")
  const mem = fields.get("mem")
  const exp = fields.get("exp")
  if (typeof org !== "string" || !orgIdPattern.test(org)) return null
  if (typeof mem !== "string" || !memberIdPattern.test(mem)) return null
  if (typeof exp !== "number" || !Number.isInteger(exp)) return null
  const nowSeconds = Math.floor(now / 1000)
  if (exp <= nowSeconds || exp - nowSeconds > CLOUD_CHAT_GATEWAY_TOKEN_MAX_TTL_SECONDS + 60) return null
  return { organizationId: org, memberId: mem, expiresAt: exp * 1000 }
}
