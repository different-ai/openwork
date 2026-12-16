import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose"

type Pin = { issuer: string; clientId: string; subject: string }

export async function verifyBootstrapIdentity(pin: Pin, idToken: string, email: string, key?: JWTVerifyGetKey) {
  try {
    const issuer = new URL(pin.issuer)
    if (issuer.protocol !== "https:" || issuer.username || issuer.password || issuer.search || issuer.hash ||
      !/^(?:\/|\/oauth2\/[\w-]+)$/.test(issuer.pathname)) return false
    const endpoint = issuer.pathname === "/" ? `${issuer.origin}/oauth2/v1/keys` : `${pin.issuer}/v1/keys`
    const keys = key ?? createRemoteJWKSet(new URL(endpoint), { timeoutDuration: 5000 })
    const { payload } = await jwtVerify(idToken, keys, {
      algorithms: ["RS256"], issuer: pin.issuer, audience: pin.clientId, subject: pin.subject,
      requiredClaims: ["exp", "iat"], maxTokenAge: "5m",
    })
    return payload.aud === pin.clientId && (payload.email === undefined ||
      (typeof payload.email === "string" && payload.email.toLowerCase() === email.toLowerCase()))
  } catch {
    return false
  }
}
