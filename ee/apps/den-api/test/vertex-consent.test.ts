import assert from "node:assert/strict"
import { after, test } from "node:test"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-vertex-consent-encryption-key"
process.env.BETTER_AUTH_SECRET ??= "synthetic-vertex-consent-authentication-secret"
process.env.BETTER_AUTH_URL ??= "https://unit.test"
process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/vertex_consent"

const { GOOGLE_OAUTH_SCOPES, buildGoogleAuthorizeUrl, parseGoogleAuthorizationTokens } = await import("../src/llm/inference-provider-google-oauth.js")

const { client, readClient } = await import("../src/db.js")
after(async () => {
  if (client && "end" in client && typeof client.end === "function") await client.end()
  if (readClient && readClient !== client && "end" in readClient && typeof readClient.end === "function") await readClient.end()
})

test("Vertex member consent requests the Vertex API scope", () => {
  const url = new URL(buildGoogleAuthorizeUrl({ clientId: "client", redirectUri: "https://example.test/callback", state: "state", codeChallenge: "challenge", nonce: "nonce" }))
  assert.equal(url.searchParams.get("include_granted_scopes"), "false")
  assert.equal(url.searchParams.get("scope"), GOOGLE_OAUTH_SCOPES)
  const tokens = { access_token: "access", refresh_token: "refresh", id_token: "identity", token_type: "Bearer", expires_in: 3600 }
  assert.ok(parseGoogleAuthorizationTokens({ ...tokens, scope: GOOGLE_OAUTH_SCOPES }))
  assert.throws(() => parseGoogleAuthorizationTokens({ ...tokens, scope: GOOGLE_OAUTH_SCOPES + " https://www.googleapis.com/auth/cloud-platform" }))
  assert.equal(GOOGLE_OAUTH_SCOPES, "openid email https://www.googleapis.com/auth/aiplatform")
})
