import { Buffer } from "node:buffer"
import { createHash, timingSafeEqual } from "node:crypto"
import { isDenTypeId } from "@openwork-ee/utils/typeid"

export const SCIM_TOKEN_STORAGE_STRATEGY = "hashed"

export function hashScimToken(scimToken: string) {
  return createHash("sha256").update(scimToken).digest("base64url")
}

export function verifyStoredScimToken(input: {
  storedToken: string
  rawToken: string
}) {
  const expectedToken = hashScimToken(input.rawToken)
  const storedBytes = Uint8Array.from(Buffer.from(input.storedToken))
  const expectedBytes = Uint8Array.from(Buffer.from(expectedToken))
  return storedBytes.length === expectedBytes.length && timingSafeEqual(storedBytes, expectedBytes)
}

function decodeScimBearerToken(bearerToken: string): { rawToken: string; providerId: string; organizationId: string } | null {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(bearerToken) || bearerToken.length % 4 === 1) return null
  const decoded = Buffer.from(bearerToken, "base64").toString("utf8")
  const [rawToken, providerId, organizationId, extra] = decoded.split(":")
  return rawToken && providerId && extra === undefined && isDenTypeId("organization", organizationId)
    ? { rawToken, providerId, organizationId }
    : null
}

export function isWellFormedScimBearerToken(bearerToken: string) {
  return decodeScimBearerToken(bearerToken) !== null
}

export function scimTokenOrganizationId(bearerToken: string): string | null {
  return decodeScimBearerToken(bearerToken)?.organizationId ?? null
}

export async function resolveStoredScimProvider<Provider extends { scimToken: string }>(
  bearerToken: string,
  lookup: (providerId: string, organizationId: string) => Promise<Provider | null>,
): Promise<Provider | null> {
  const decoded = decodeScimBearerToken(bearerToken)
  if (!decoded) return null
  const provider = await lookup(decoded.providerId, decoded.organizationId)
  return provider && verifyStoredScimToken({ storedToken: provider.scimToken, rawToken: decoded.rawToken }) ? provider : null
}
