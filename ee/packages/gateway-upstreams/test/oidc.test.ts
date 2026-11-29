import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import { classifyOidcTokenError, clearOidcDiscoveryCache, fetchOidcDiscovery, isOidcAccessTokenFromIssuer, isOidcInteractionRequired, OidcDiscoveryError, oidcSignInScopes, oidcUrlAllowed, readOidcDiscovery, readOidcTokens } from "../src/oidc.js"

const ISSUER = "https://idp.example.test/oauth2/default"
const none: ReadonlySet<string> = new Set()

function discovery(overrides: Record<string, unknown> = {}) {
  return { issuer: ISSUER, authorization_endpoint: `${ISSUER}/v1/authorize`, token_endpoint: `${ISSUER}/v1/token`, jwks_uri: `${ISSUER}/v1/keys`, ...overrides }
}

function jwt(claims: Record<string, unknown>) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${part({ alg: "RS256" })}.${part(claims)}.signature`
}

beforeEach(() => clearOidcDiscoveryCache())

test("only https URLs, or http on an allowlisted origin, without credentials or fragments", () => {
  assert.equal(oidcUrlAllowed(ISSUER, none), true)
  assert.equal(oidcUrlAllowed("http://idp.example.test/oauth2/default", none), false)
  assert.equal(oidcUrlAllowed("http://127.0.0.1:9000/oauth2/default", new Set(["http://127.0.0.1:9000"])), true)
  assert.equal(oidcUrlAllowed("http://127.0.0.1:9001/oauth2/default", new Set(["http://127.0.0.1:9000"])), false)
  assert.equal(oidcUrlAllowed("https://user:pass@idp.example.test", none), false)
  assert.equal(oidcUrlAllowed(`${ISSUER}#x`, none), false)
  assert.equal(oidcUrlAllowed(`https://idp.example.test/${"a".repeat(2050)}`, none), false)
  assert.equal(oidcUrlAllowed(42, none), false)
})

test("a discovery document must name exactly the issuer, with allowed endpoints", () => {
  assert.deepEqual(readOidcDiscovery(discovery(), ISSUER, none), { issuer: ISSUER, authorizationEndpoint: `${ISSUER}/v1/authorize`, tokenEndpoint: `${ISSUER}/v1/token`, jwksUri: `${ISSUER}/v1/keys` })
  // Okta's org authorization server is a different issuer than its default custom one.
  assert.equal(readOidcDiscovery(discovery({ issuer: "https://idp.example.test" }), ISSUER, none), null)
  assert.equal(readOidcDiscovery(discovery({ issuer: `${ISSUER}/` }), ISSUER, none), null)
  assert.equal(readOidcDiscovery(discovery({ token_endpoint: "http://idp.example.test/token" }), ISSUER, none), null)
  assert.equal(readOidcDiscovery(discovery({ jwks_uri: undefined }), ISSUER, none), null)
  assert.equal(readOidcDiscovery(null, ISSUER, none), null)
})

test("discovery is fetched once, cached, and errors say whether to retry or fix the issuer", async () => {
  let calls = 0
  const ok = async (url: string) => { calls += 1; assert.equal(url, `${ISSUER}/.well-known/openid-configuration`); return Response.json(discovery()) }
  await fetchOidcDiscovery(ISSUER, ok)
  await fetchOidcDiscovery(ISSUER, ok)
  assert.equal(calls, 1)

  const code = (promise: Promise<unknown>) => promise.then(() => "ok", (error: unknown) => error instanceof OidcDiscoveryError ? error.code : "other")
  clearOidcDiscoveryCache()
  assert.equal(await code(fetchOidcDiscovery(ISSUER, async () => { throw new Error("offline") })), "oidc_discovery_unreachable")
  assert.equal(await code(fetchOidcDiscovery(ISSUER, async () => new Response("busy", { status: 503 }))), "oidc_discovery_unreachable")
  assert.equal(await code(fetchOidcDiscovery(ISSUER, async () => new Response("nope", { status: 404 }))), "oidc_discovery_invalid")
  assert.equal(await code(fetchOidcDiscovery(ISSUER, async () => Response.json(discovery({ issuer: "https://other.example.test" })))), "oidc_discovery_invalid")
  assert.equal(await code(fetchOidcDiscovery("http://idp.example.test", async () => Response.json(discovery()))), "oidc_discovery_invalid")
})

test("sign-in asks for the API scope, an ID token and a refresh token", () => {
  assert.equal(oidcSignInScopes(" litellm.access "), "openid profile offline_access litellm.access")
})

test("a silent attempt falls back to a screen only for interaction errors", () => {
  for (const error of ["login_required", "interaction_required", "consent_required", "account_selection_required"]) assert.equal(isOidcInteractionRequired(error), true)
  for (const error of ["access_denied", "invalid_scope", "server_error", undefined]) assert.equal(isOidcInteractionRequired(error), false)
})

test("token endpoint errors are sorted by who must act", () => {
  assert.equal(classifyOidcTokenError(401, { error: "invalid_client" }), "invalid_client")
  assert.equal(classifyOidcTokenError(400, { error: "unauthorized_client" }), "invalid_client")
  assert.equal(classifyOidcTokenError(400, { error: "invalid_grant" }), "invalid_grant")
  assert.equal(classifyOidcTokenError(400, { error: "login_required" }), "invalid_grant")
  assert.equal(classifyOidcTokenError(503, null), "token_endpoint_unavailable")
  assert.equal(classifyOidcTokenError(429, null), "token_endpoint_unavailable")
  assert.equal(classifyOidcTokenError(400, { error: "invalid_request" }), "token_exchange_failed")
})

test("a token response is read only when it carries the API scope", () => {
  const base = { access_token: "access.token.value", token_type: "Bearer", expires_in: 3600, refresh_token: "refresh-value", id_token: "id.token.value" }
  assert.deepEqual(readOidcTokens({ ...base, scope: "openid litellm.access" }, "litellm.access"), { accessToken: "access.token.value", refreshToken: "refresh-value", expiresIn: 3600, idToken: "id.token.value", scope: "openid litellm.access" })
  // No scope in the answer means the requested scopes were granted.
  assert.equal(readOidcTokens(base, "litellm.access")?.scope, null)
  assert.equal(readOidcTokens({ ...base, scope: "openid profile" }, "litellm.access"), null)
  assert.equal(readOidcTokens({ ...base, expires_in: "3600" }, "litellm.access")?.expiresIn, 3600)
  assert.equal(readOidcTokens({ ...base, refresh_token: undefined }, "litellm.access")?.refreshToken, null)
  assert.equal(readOidcTokens({ ...base, token_type: "mac" }, "litellm.access"), null)
  assert.equal(readOidcTokens({ ...base, expires_in: 0 }, "litellm.access"), null)
  assert.equal(readOidcTokens({ ...base, expires_in: 10 ** 7 }, "litellm.access"), null)
  assert.equal(readOidcTokens({ ...base, access_token: "has space" }, "litellm.access"), null)
  assert.equal(readOidcTokens({ ...base, refresh_token: 5 }, "litellm.access"), null)
})

test("only a JWT access token from the configured issuer is kept", () => {
  assert.equal(isOidcAccessTokenFromIssuer(jwt({ iss: ISSUER }), ISSUER), true)
  assert.equal(isOidcAccessTokenFromIssuer(jwt({ iss: "https://idp.example.test" }), ISSUER), false)
  assert.equal(isOidcAccessTokenFromIssuer(jwt({}), ISSUER), false)
  assert.equal(isOidcAccessTokenFromIssuer("opaque-access-token", ISSUER), false)
  assert.equal(isOidcAccessTokenFromIssuer("a.!!!.c", ISSUER), false)
})
