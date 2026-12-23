import { createRemoteJWKSet, customFetch, jwtVerify } from "jose"

const issuer = "https://api.botframework.com"
const keysUrl = new URL("https://login.botframework.com/v1/.well-known/keys")
const serviceHosts = new Set(["smba.trafficmanager.net", "api.botframework.com"])

const teamsKeys = createRemoteJWKSet(keysUrl, {
  [customFetch]: async (input, init) => {
    const response = await fetch(input, { ...init, redirect: "error" })
    if (response.status !== 200) return response

    const data: unknown = await response.json()
    if (!data || typeof data !== "object" || !("keys" in data) || !Array.isArray(data.keys)) {
      throw new Error("Invalid Bot Framework key set")
    }
    return Response.json({
      keys: data.keys.filter((key: unknown) => key && typeof key === "object" && "endorsements" in key
        && Array.isArray(key.endorsements) && key.endorsements.includes("msteams")),
    })
  },
})

export function validTeamsServiceUrl(url: string): boolean {
  if (typeof url !== "string" || /[\s\x00-\x1f\x7f\\?#]/.test(url)) return false
  const authority = /^https:\/\/([a-z\d.-]+)(?::443)?(?:\/|$)/i.exec(url)?.[1]
  return authority !== undefined && serviceHosts.has(authority.toLowerCase())
}

export async function verifyTeamsRequest(
  authorization: string | undefined,
  serviceUrl: string,
  appId: string,
): Promise<boolean> {
  const token = typeof authorization === "string"
    ? /^Bearer +([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(authorization)?.[1]
    : undefined
  if (!token || !appId.trim() || !validTeamsServiceUrl(serviceUrl)) return false

  try {
    const { payload } = await jwtVerify(token, (header, jws) => {
      if (typeof header.kid !== "string" || !header.kid) throw new Error("Missing Bot Framework key ID")
      return teamsKeys(header, jws)
    }, {
      algorithms: ["RS256"],
      issuer,
      audience: appId,
      requiredClaims: ["exp", "serviceurl"],
      clockTolerance: 300,
    })
    return payload.aud === appId && Number.isFinite(payload.exp) && payload.serviceurl === serviceUrl
  } catch {
    return false
  }
}
