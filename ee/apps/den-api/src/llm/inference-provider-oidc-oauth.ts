import { createHmac } from "node:crypto"
import { createLocalJWKSet, errors, jwtVerify, type JSONWebKeySet, type JWTVerifyGetKey } from "jose"
import { classifyOidcTokenError, createInferenceEgressFetch, fetchOidcDiscovery, isOidcAccessTokenFromIssuer, OidcDiscoveryError, oidcDiscoveryUrl, oidcSignInScopes, readOidcTokens, type OidcDiscovery, type OidcFetch, type OidcTokens } from "@openwork-ee/gateway-upstreams"
import { OAuthTokenExchangeError } from "../capability-sources/generic-oauth.js"
import { appLogger } from "../observability/logger.js"

const TOKEN_REQUEST_TIMEOUT_MS = 15_000
const JWKS_TTL_MS = 10 * 60_000
const ID_TOKEN_ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512"]

let egressFetch: OidcFetch | null = null
function defaultFetch(): OidcFetch {
  egressFetch ??= createInferenceEgressFetch()
  return egressFetch
}

const keySets = new Map<string, { keys: JWTVerifyGetKey; expiresAt: number }>()

export function oidcOAuthNonce(verifier: string, state: string) {
  return createHmac("sha256", verifier).update(`gateway-oidc-v1:${state}`).digest("base64url")
}

export async function discoverOidcIssuer(issuer: string, fetchImpl: OidcFetch = defaultFetch()): Promise<OidcDiscovery> {
  try {
    return await fetchOidcDiscovery(issuer, fetchImpl)
  } catch (error) {
    if (error instanceof OidcDiscoveryError) {
      throw new OAuthTokenExchangeError(error.code === "oidc_discovery_unreachable"
        ? "Your company sign-in could not be reached. Try Connect again later."
        : "An administrator must repair this provider's company sign-in: its issuer URL does not match the identity provider.",
      error.code === "oidc_discovery_unreachable" ? "oauth_provider_unavailable" : "oauth_issuer_mismatch")
    }
    throw error
  }
}

export function buildOidcAuthorizeUrl(input: { discovery: OidcDiscovery; clientId: string; redirectUri: string; state: string; codeChallenge: string; nonce: string; apiScope: string }) {
  const url = new URL(input.discovery.authorizationEndpoint)
  url.searchParams.set("client_id", input.clientId)
  url.searchParams.set("redirect_uri", input.redirectUri)
  url.searchParams.set("response_type", "code")
  url.searchParams.set("response_mode", "query")
  url.searchParams.set("scope", oidcSignInScopes(input.apiScope))
  url.searchParams.set("code_challenge", input.codeChallenge)
  url.searchParams.set("code_challenge_method", "S256")
  url.searchParams.set("state", input.state)
  url.searchParams.set("nonce", input.nonce)
  return url.toString()
}

export type OidcAuthorizationTokens = OidcTokens & { refreshToken: string; idToken: string }

export async function exchangeOidcAuthorizationCode(input: {
  discovery: OidcDiscovery
  clientId: string
  clientSecret: string
  code: string
  codeVerifier: string
  redirectUri: string
  apiScope: string
  fetchImpl?: OidcFetch
}): Promise<OidcAuthorizationTokens> {
  const params = new URLSearchParams({ grant_type: "authorization_code", code: input.code, redirect_uri: input.redirectUri,
    client_id: input.clientId, client_secret: input.clientSecret, code_verifier: input.codeVerifier })
  let response: Response
  try {
    response = await (input.fetchImpl ?? defaultFetch())(input.discovery.tokenEndpoint, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: params,
      signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS), redirect: "error",
    })
  } catch {
    throw new OAuthTokenExchangeError("Your company sign-in's token endpoint could not be reached.", "oauth_token_endpoint_unreachable")
  }
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const kind = classifyOidcTokenError(response.status, body)
    const code = kind === "invalid_client" ? "oauth_invalid_client" : kind === "invalid_grant" ? "oauth_invalid_grant" : kind === "token_endpoint_unavailable" ? "oauth_token_endpoint_unavailable" : "oauth_token_exchange_failed"
    throw new OAuthTokenExchangeError(kind === "invalid_client"
      ? "An administrator must repair this provider's company sign-in: check the client ID and that the client secret has not expired."
      : kind === "token_exchange_failed"
      ? "Your company sign-in refused to issue tokens. An administrator must check that the app allows the authorization code and refresh token grants, then you can Connect again."
      : kind === "token_endpoint_unavailable"
      ? "Your company sign-in is having trouble right now. Try Connect again later."
      : "Your company sign-in could not complete. Start Connect again.", code, { httpStatus: response.status })
  }
  const tokens = readOidcTokens(body, input.apiScope)
  if (!tokens || !tokens.idToken) throw new OAuthTokenExchangeError("Your company sign-in did not grant the access OpenWork asked for. An administrator must allow the API scope and openid for this app, then you can Connect again.", "oauth_token_response_invalid")
  if (!isOidcAccessTokenFromIssuer(tokens.accessToken, input.discovery.issuer)) {
    throw new OAuthTokenExchangeError("Your company sign-in issued a token LiteLLM cannot check. An administrator must use an authorization server that issues signed access tokens (JWTs) for this issuer, then Connect again.", "oauth_access_token_not_jwt")
  }
  if (!tokens.refreshToken) throw new OAuthTokenExchangeError("Your company sign-in did not grant offline access. Ask your administrator to allow refresh tokens (offline_access) for this app, then Connect again.", "oauth_refresh_token_required")
  return { ...tokens, refreshToken: tokens.refreshToken, idToken: tokens.idToken }
}

async function loadKeySet(jwksUri: string, fetchImpl: OidcFetch): Promise<JWTVerifyGetKey> {
  let response: Response
  try {
    response = await fetchImpl(jwksUri, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5_000), redirect: "error" })
  } catch {
    throw new OAuthTokenExchangeError("Account verification is temporarily unavailable. Try Connect again later.", "oauth_identity_unavailable")
  }
  const body: unknown = response.ok ? await response.json().catch(() => null) : null
  if (!isJsonWebKeySet(body)) throw new OAuthTokenExchangeError("Account verification is temporarily unavailable. Try Connect again later.", "oauth_identity_unavailable")
  return createLocalJWKSet(body)
}

function isJsonWebKeySet(value: unknown): value is JSONWebKeySet {
  return typeof value === "object" && value !== null && "keys" in value && Array.isArray(value.keys)
    && value.keys.every((key: unknown) => typeof key === "object" && key !== null && !Array.isArray(key))
}

function issuerKeys(jwksUri: string, fetchImpl: OidcFetch): JWTVerifyGetKey {
  return async (header, token) => {
    const cached = keySets.get(jwksUri)
    if (cached && cached.expiresAt > Date.now()) {
      try { return await cached.keys(header, token) } catch (error) {
        if (!(error instanceof errors.JWKSNoMatchingKey)) throw error
      }
    }
    const keys = await loadKeySet(jwksUri, fetchImpl)
    keySets.set(jwksUri, { keys, expiresAt: Date.now() + JWKS_TTL_MS })
    return keys(header, token)
  }
}

export type OidcIdentity = { issuer: string; subject: string; userName: string | null; clientId: string }

export async function verifyOidcIdentity(input: { idToken: string; discovery: OidcDiscovery; clientId: string; nonce: string; keyResolver?: JWTVerifyGetKey; fetchImpl?: OidcFetch }): Promise<OidcIdentity> {
  const resolveKey = input.keyResolver ?? issuerKeys(input.discovery.jwksUri, input.fetchImpl ?? defaultFetch())
  try {
    const { payload } = await jwtVerify(input.idToken, resolveKey, {
      algorithms: ID_TOKEN_ALGORITHMS,
      issuer: input.discovery.issuer,
      audience: input.clientId,
      requiredClaims: ["sub", "iss", "aud", "exp", "iat", "nonce"],
      maxTokenAge: "1h",
    })
    const audiences = typeof payload.aud === "string" ? [payload.aud] : payload.aud ?? []
    if (payload.nonce !== input.nonce || typeof payload.sub !== "string" || !payload.sub.trim() || payload.sub.length > 255
      || ((audiences.length > 1 || payload.azp !== undefined) && payload.azp !== input.clientId)) throw new Error("invalid_claims")
    const name = [payload.preferred_username, payload.email, payload.name].find((value): value is string => typeof value === "string" && value.length > 0 && value.length <= 320)
    return { issuer: input.discovery.issuer, subject: payload.sub, userName: name ?? null, clientId: input.clientId }
  } catch (error) {
    if (error instanceof OAuthTokenExchangeError && error.code === "oauth_identity_unavailable") throw error
    appLogger.warn("gateway_sign_in_id_token_rejected", {
      reason: error instanceof errors.JOSEError ? error.code : error instanceof Error ? error.message : "unknown",
      claim: error instanceof errors.JWTClaimValidationFailed ? error.claim : undefined,
    })
    throw new OAuthTokenExchangeError("Account verification failed. Start Connect again.", "oauth_identity_invalid")
  }
}

export async function oidcIssuerSetupError(issuer: string, fetchImpl: OidcFetch = defaultFetch()): Promise<{ code: "oidc_issuer_unreachable" | "oidc_issuer_invalid"; message: string } | null> {
  try {
    await fetchOidcDiscovery(issuer, fetchImpl)
    return null
  } catch (error) {
    if (!(error instanceof OidcDiscoveryError)) throw error
    return error.code === "oidc_discovery_unreachable"
      ? { code: "oidc_issuer_unreachable", message: `OpenWork could not read ${oidcDiscoveryUrl(issuer)}. Check the issuer URL and that it can be reached from the internet.` }
      : { code: "oidc_issuer_invalid", message: "The identity provider's discovery document does not name exactly this issuer, or its endpoints are not https. Copy the issuer URL from your authorization server's settings." }
  }
}
