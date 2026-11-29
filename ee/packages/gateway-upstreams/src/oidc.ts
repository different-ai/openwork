import { inferenceEgressAllowedOrigins } from "@openwork-ee/gateway-upstreams/egress"

/** OIDC access tokens usually last minutes to hours; anything far longer is not a token we asked for. */
export const OIDC_MAX_EXPIRES_IN_SECONDS = 86_400
const DISCOVERY_TTL_MS = 10 * 60_000
const REQUEST_TIMEOUT_MS = 10_000
const tokenMaterial = /^[\x21-\x7e]+$/

export type OidcFetch = (input: string, init: RequestInit) => Promise<Response>

export type OidcDiscovery = {
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  jwksUri: string
}

export class OidcDiscoveryError extends Error {
  readonly code: "oidc_discovery_unreachable" | "oidc_discovery_invalid"
  constructor(code: "oidc_discovery_unreachable" | "oidc_discovery_invalid", message: string) {
    super(message)
    this.code = code
    this.name = "OidcDiscoveryError"
  }
}

/** The issuer's discovery document, per OpenID Connect Discovery 1.0 §4. */
export function oidcDiscoveryUrl(issuer: string) {
  return `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`
}

function allowedOrigins(): ReadonlySet<string> {
  try { return inferenceEgressAllowedOrigins() } catch { return new Set() }
}

/** An https URL without credentials or fragment, or an http one on an operator-allowlisted origin. */
export function oidcUrlAllowed(value: unknown, origins: ReadonlySet<string> = allowedOrigins()): value is string {
  if (typeof value !== "string" || value.length > 2048) return false
  try {
    const url = new URL(value)
    return (url.protocol === "https:" || (url.protocol === "http:" && origins.has(url.origin))) && !url.username && !url.password && !url.hash
  } catch { return false }
}

/** A discovery document for exactly `issuer` (no trailing-slash or case aliasing), with allowed endpoints. */
export function readOidcDiscovery(body: unknown, issuer: string, origins: ReadonlySet<string> = allowedOrigins()): OidcDiscovery | null {
  if (typeof body !== "object" || body === null) return null
  const record: Record<string, unknown> = { ...body }
  if (record.issuer !== issuer) return null
  const url = (value: unknown) => oidcUrlAllowed(value, origins) ? value : null
  const authorizationEndpoint = url(record.authorization_endpoint)
  const tokenEndpoint = url(record.token_endpoint)
  const jwksUri = url(record.jwks_uri)
  if (!authorizationEndpoint || !tokenEndpoint || !jwksUri) return null
  return { issuer, authorizationEndpoint, tokenEndpoint, jwksUri }
}

const discoveries = new Map<string, { value: OidcDiscovery; expiresAt: number }>()

/** Test seam: forget cached discovery documents. */
export function clearOidcDiscoveryCache() {
  discoveries.clear()
}

export async function fetchOidcDiscovery(issuer: string, fetchImpl: OidcFetch, now = Date.now()): Promise<OidcDiscovery> {
  const cached = discoveries.get(issuer)
  if (cached && cached.expiresAt > now) return cached.value
  if (!oidcUrlAllowed(issuer)) throw new OidcDiscoveryError("oidc_discovery_invalid", "The identity provider's issuer must be an https URL.")
  let response: Response
  try {
    response = await fetchImpl(oidcDiscoveryUrl(issuer), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), redirect: "error" })
  } catch {
    throw new OidcDiscoveryError("oidc_discovery_unreachable", "The identity provider could not be reached.")
  }
  const body: unknown = response.ok ? await response.json().catch(() => null) : null
  if (!response.ok && (response.status === 429 || response.status >= 500)) throw new OidcDiscoveryError("oidc_discovery_unreachable", "The identity provider is temporarily unavailable.")
  const discovery = readOidcDiscovery(body, issuer)
  if (!discovery) throw new OidcDiscoveryError("oidc_discovery_invalid", "The identity provider's discovery document does not match this issuer. Check the issuer URL.")
  discoveries.set(issuer, { value: discovery, expiresAt: now + DISCOVERY_TTL_MS })
  return discovery
}

/** Requested at sign-in: the API scope, an ID token naming the person and a refresh token. */
export function oidcSignInScopes(apiScope: string) {
  return `openid profile offline_access ${apiScope.trim()}`
}

export function isOidcTokenMaterial(value: unknown, max = 16_384): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && tokenMaterial.test(value)
}

export type OidcTokenError = "invalid_client" | "invalid_grant" | "token_endpoint_unavailable" | "token_exchange_failed"

/** Token endpoint errors, by what the person or an administrator must do. */
export function classifyOidcTokenError(status: number, body: unknown): OidcTokenError {
  if (status === 429 || status >= 500) return "token_endpoint_unavailable"
  const error = typeof body === "object" && body !== null && "error" in body && typeof body.error === "string" ? body.error : null
  if (error === "invalid_client" || error === "unauthorized_client") return "invalid_client"
  if (error === "invalid_grant" || error === "interaction_required" || error === "consent_required" || error === "login_required") return "invalid_grant"
  return "token_exchange_failed"
}

/** Authorization errors a `prompt=none` attempt answers with when the person must sign in or consent themselves. */
export function isOidcInteractionRequired(error: unknown) {
  return error === "login_required" || error === "interaction_required" || error === "consent_required" || error === "account_selection_required"
}

export type OidcTokens = { accessToken: string; refreshToken: string | null; expiresIn: number; idToken: string | null; scope: string | null }

/**
 * A token response for `apiScope`. When the identity provider names the granted
 * scopes, every requested API scope must be among them. This is response
 * metadata, not JWT validation: the receiving LiteLLM proxy validates the token.
 */
export function readOidcTokens(body: unknown, apiScope: string): OidcTokens | null {
  if (typeof body !== "object" || body === null) return null
  const record: Record<string, unknown> = { ...body }
  const accessToken = isOidcTokenMaterial(record.access_token) && /^[A-Za-z0-9._~+/-]+=*$/.test(record.access_token) ? record.access_token : null
  const refreshToken = record.refresh_token === undefined ? null : isOidcTokenMaterial(record.refresh_token, 32_768) ? record.refresh_token : undefined
  const idToken = record.id_token === undefined ? null : isOidcTokenMaterial(record.id_token) ? record.id_token : undefined
  const expiresIn = typeof record.expires_in === "number" ? record.expires_in : typeof record.expires_in === "string" && /^\d+$/.test(record.expires_in) ? Number(record.expires_in) : null
  const tokenType = record.token_type
  if (!accessToken || refreshToken === undefined || idToken === undefined || expiresIn === null || !Number.isInteger(expiresIn)
    || expiresIn <= 0 || expiresIn > OIDC_MAX_EXPIRES_IN_SECONDS || typeof tokenType !== "string" || tokenType.toLowerCase() !== "bearer") return null
  if (record.scope !== undefined) {
    if (typeof record.scope !== "string") return null
    const granted = new Set(record.scope.split(/\s+/).filter(Boolean))
    if (!apiScope.trim().split(/\s+/).every((scope) => granted.has(scope))) return null
  }
  return { accessToken, refreshToken, expiresIn, idToken, scope: typeof record.scope === "string" ? record.scope : null }
}

function decodeJwtClaims(token: string): Record<string, unknown> | null {
  const parts = token.split(".")
  if (parts.length !== 3 || !parts[1]) return null
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/")
    const claims: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (char) => char.charCodeAt(0))))
    return typeof claims === "object" && claims !== null && !Array.isArray(claims) ? { ...claims } : null
  } catch { return null }
}

/**
 * Whether an access token is a JWT from this issuer, which is the only kind a
 * LiteLLM proxy can validate. Opaque tokens, or tokens from another issuer (for
 * example Okta's org authorization server when a custom one was configured), are
 * never kept. The token comes straight from the token endpoint over TLS, so this
 * reads its claims and does not verify the signature: the proxy does that.
 */
export function isOidcAccessTokenFromIssuer(accessToken: string, issuer: string) {
  const claims = decodeJwtClaims(accessToken)
  return claims !== null && claims.iss === issuer
}
