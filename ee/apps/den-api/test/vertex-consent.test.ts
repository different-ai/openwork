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

const { newGatewayProviderSettings, vertexOAuthScope, vertexGrantMatches } = await import("@openwork/types/den/inference")
const authorize = { clientId: "client", redirectUri: "https://example.test/callback", state: "state", codeChallenge: "challenge", nonce: "nonce" }
const tokens = { access_token: "access", refresh_token: "refresh", id_token: "identity", token_type: "Bearer", expires_in: 3600 }
const cloud = "openid email https://www.googleapis.com/auth/cloud-platform"
const vertex = "openid email https://www.googleapis.com/auth/aiplatform"

test("Vertex member consent keeps the Google Cloud scope unless the provider opts in", () => {
  for (const settings of [{}, { vertexScope: "full" }]) {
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
  }
  assert.equal(new URL(buildGoogleAuthorizeUrl(authorize)).searchParams.get("scope"), cloud)
})

test("only a newly created Vertex provider is limited to the Vertex AI scope by default", () => {
  const saved = { project: "sample-project", location: "global" }
  for (const npm of ["@ai-sdk/google-vertex", "@ai-sdk/google-vertex/anthropic"]) {
    assert.deepEqual(newGatewayProviderSettings(npm, saved), { ...saved, vertexScope: "inference-only" })
    assert.deepEqual(newGatewayProviderSettings(npm, { ...saved, vertexScope: "full" }), { ...saved, vertexScope: "full" })
  }
  assert.deepEqual(newGatewayProviderSettings("@ai-sdk/amazon-bedrock", { region: "us-east-1" }), { region: "us-east-1" })
  assert.equal(vertexOAuthScope(saved), "https://www.googleapis.com/auth/cloud-platform")
  assert.equal(vertexOAuthScope(newGatewayProviderSettings("@ai-sdk/google-vertex", saved)), "https://www.googleapis.com/auth/aiplatform")
})

test("Vertex member consent requests only the Vertex AI scope when the provider is limited", () => {
  const settings = { vertexScope: "inference-only" }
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
