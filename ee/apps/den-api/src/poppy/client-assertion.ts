export const JWT_BEARER_ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"

export function isPoppyAssertionValid(claims: Record<string, unknown>, assertionType: unknown, clientId: string, issuer: string) {
  const { aud, iss, sub, iat, exp, jti } = claims
  return assertionType === JWT_BEARER_ASSERTION_TYPE && aud === issuer && iss === clientId && sub === clientId
    && typeof iat === "number" && Number.isFinite(iat) && typeof exp === "number" && Number.isFinite(exp)
    && exp > iat && exp - iat <= 300 && typeof jti === "string" && jti.length > 0
}
