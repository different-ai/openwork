import type { SchemaClient } from "@better-auth/oauth-provider"

type ClientMetadata = Pick<SchemaClient, "name" | "tokenEndpointAuthMethod" | "jwksUri" | "jwks" | "redirectUris" | "icon">

function httpUrl(value: unknown) {
  if (typeof value !== "string" || /[\s\\]/u.test(value)) return null
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1]
  if (!authority || !URL.canParse(value)) return null
  return { url: new URL(value), authority }
}

function isKeyOrRedirectUri(value: unknown, clientHost: string, allowLoopback: boolean) {
  const parsed = httpUrl(value)
  if (!parsed || typeof value !== "string" || value.includes("#") || parsed.authority.includes("@")) return false
  if (parsed.url.protocol === "https:") return parsed.url.host === clientHost
  // Compare the literal authority: URL.hostname canonicalizes non-literal forms of the loopback address.
  return allowLoopback && /^(?:127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(parsed.authority)
}

export function isPoppyClientMetadataValid(clientId: string, client: ClientMetadata): boolean {
  const document = httpUrl(clientId)
  if (document?.url.protocol !== "https:") return false
  const host = document.url.host
  return typeof client.name === "string" && client.name.trim().length > 0
    && client.tokenEndpointAuthMethod === "private_key_jwt"
    && client.jwks == null && isKeyOrRedirectUri(client.jwksUri, host, false)
    && Array.isArray(client.redirectUris) && client.redirectUris.length > 0
    && client.redirectUris.every((uri) => isKeyOrRedirectUri(uri, host, true))
    && (client.icon == null || httpUrl(client.icon)?.url.protocol === "https:")
}
