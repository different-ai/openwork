import assert from "node:assert/strict"
import { after, test } from "node:test"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-vertex-consent-encryption-key"
process.env.BETTER_AUTH_SECRET ??= "synthetic-vertex-consent-authentication-secret"
process.env.BETTER_AUTH_URL ??= "https://unit.test"
process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/vertex_consent"

const { buildGoogleAuthorizeUrl, parseGoogleAuthorizationTokens } = await import("../src/llm/inference-provider-google-oauth.js")

const { client, readClient } = await import("../src/db.js")
after(async () => {
  if (client && "end" in client && typeof client.end === "function") await client.end()
  if (readClient && readClient !== client && "end" in readClient && typeof readClient.end === "function") await readClient.end()
})

const { vertexOAuthScope, vertexGrantMatches, vertexScopeSetting, gatewayProviderSettingsSchema } = await import("@openwork/types/den/inference")
const authorize = { clientId: "client", redirectUri: "https://example.test/callback", state: "state", codeChallenge: "challenge", nonce: "nonce" }
const tokens = { access_token: "access", refresh_token: "refresh", id_token: "identity", token_type: "Bearer", expires_in: 3600 }
const cloud = "openid email https://www.googleapis.com/auth/cloud-platform"
const vertex = "openid email https://www.googleapis.com/auth/aiplatform"

test("Vertex member consent keeps the Google Cloud scope while the Vertex AI scope is off", () => {
  const settings = false
  const url = new URL(buildGoogleAuthorizeUrl({ ...authorize, scope: vertexOAuthScope(settings) }))
  assert.equal(url.searchParams.get("scope"), cloud)
  assert.equal(url.searchParams.get("include_granted_scopes"), "true")
  assert.equal(parseGoogleAuthorizationTokens({ ...tokens, scope: cloud + " https://www.googleapis.com/auth/drive.readonly" }, vertexOAuthScope(settings)).scope, cloud + " https://www.googleapis.com/auth/drive.readonly")
  assert.equal(parseGoogleAuthorizationTokens(tokens, vertexOAuthScope(settings)).scope, cloud)
  assert.throws(() => parseGoogleAuthorizationTokens({ ...tokens, scope: vertex }, vertexOAuthScope(settings)))
  assert.equal(vertexGrantMatches(settings, cloud), true)
  assert.equal(vertexGrantMatches(settings, null), true)
  assert.equal(vertexGrantMatches(settings, "openid email"), true)
  assert.equal(vertexGrantMatches(settings, vertex), false)
  assert.equal(new URL(buildGoogleAuthorizeUrl(authorize)).searchParams.get("scope"), cloud)
})

test("Vertex member consent requests only the Vertex AI scope once the organization turns it on", () => {
  const settings = true
  const url = new URL(buildGoogleAuthorizeUrl({ ...authorize, scope: vertexOAuthScope(settings) }))
  assert.equal(url.searchParams.get("scope"), vertex)
  assert.equal(url.searchParams.get("include_granted_scopes"), "false")
  assert.equal(parseGoogleAuthorizationTokens({ ...tokens, scope: vertex }, vertexOAuthScope(settings)).scope, vertex)
  assert.throws(() => parseGoogleAuthorizationTokens({ ...tokens, scope: vertex + " https://www.googleapis.com/auth/cloud-platform" }, vertexOAuthScope(settings)))
  assert.throws(() => parseGoogleAuthorizationTokens({ ...tokens, scope: cloud }, vertexOAuthScope(settings)))
  assert.equal(vertexGrantMatches(settings, vertex), true)
  assert.equal(vertexGrantMatches(settings, cloud), false)
  assert.equal(vertexGrantMatches(settings, null), false)
  assert.equal(vertexGrantMatches(settings, vertex + " https://www.googleapis.com/auth/cloud-platform"), false)
})

test("a Vertex provider's own scope choice is read from its settings, and a provider without one follows its organization", () => {
  assert.equal(vertexScopeSetting({ googleScope: "vertex-ai" }), true)
  assert.equal(vertexScopeSetting({ googleScope: "cloud-platform" }), false)
  assert.equal(vertexScopeSetting({ project: "sample-project" }), undefined)
  assert.equal(vertexScopeSetting({ googleScope: "other" }), undefined)
  assert.equal(gatewayProviderSettingsSchema.safeParse({ googleScope: "cloud-platform" }).success, true)
  assert.equal(gatewayProviderSettingsSchema.safeParse({ googleScope: "other" }).success, false)
})
