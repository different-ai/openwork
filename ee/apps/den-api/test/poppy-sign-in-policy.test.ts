import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { generateKeyPair, SignJWT } from "jose"

const admitted = "https://agent.example/agent.json"
process.env.DEN_POPPY_CLIENT_IDS = admitted
process.env.BETTER_AUTH_SECRET ??= randomUUID()
process.env.DEN_DB_ENCRYPTION_KEY ??= randomUUID()
process.env.BETTER_AUTH_URL ??= "https://issuer.example"
process.env.DATABASE_URL ??= "mysql://localhost/test"
const { isPoppySignInGrant, normalizeRefreshGrantError, personalAgentSignInScopes } = await import("../src/poppy/sign-in-policy.js")

const params = (values: Record<string, string>) => new URLSearchParams({ grant_type: "authorization_code", ...values })

test("only code and refresh grants from the admitted ID default the resource", () => {
  assert.equal(isPoppySignInGrant(params({ client_id: admitted })), true)
  assert.equal(isPoppySignInGrant(params({ client_id: admitted, grant_type: "refresh_token" })), true)
  assert.equal(isPoppySignInGrant(params({ client_id: admitted, grant_type: "client_credentials" })), false)
  assert.equal(isPoppySignInGrant(params({ client_id: admitted + "/" })), false)
  assert.equal(isPoppySignInGrant(params({})), false)
})

test("only the admitted client is restricted to the Personal Agent scope set", () => {
  assert.deepEqual(personalAgentSignInScopes(admitted), ["mcp:read", "mcp:write", "offline_access"])
  assert.equal(personalAgentSignInScopes("ordinary"), undefined)
})

test("only the token decoder's invalid_token reply changes; authentication and other errors pass through", async () => {
  const request = new Request("https://issuer.example/token", { method: "POST", body: params({ client_id: admitted, grant_type: "refresh_token", client_assertion: "fixture" }) })
  for (const [error, description] of [["invalid_client", "refresh token not found"], ["invalid_token", "other error"], ["invalid_grant", "session not found"]]) {
    const original = Response.json({ error, error_description: description }, { status: 400 })
    assert.equal(await normalizeRefreshGrantError(request, original), original)
  }
  const badPrefix = Response.json({ error: "invalid_token", error_description: "refresh token not found" }, { status: 400 })
  const reply = await normalizeRefreshGrantError(request, badPrefix)
  assert.deepEqual(await reply.json(), { error: "invalid_grant", error_description: "refresh token not found" })
  assert.equal(reply.headers.get("cache-control"), "no-store")
})

test("when no body ID is present, the assertion must name the same client in both claims", async () => {
  const { privateKey } = await generateKeyPair("ES256")
  const assertion = (iss: string, sub: string) => new SignJWT({ iss, sub }).setProtectedHeader({ alg: "ES256" }).sign(privateKey)
  const client_assertion = await assertion(admitted, admitted)
  assert.equal(isPoppySignInGrant(params({ client_assertion })), true)
  assert.equal(isPoppySignInGrant(params({ client_assertion, client_id: "ordinary" })), false)
  assert.equal(isPoppySignInGrant(params({ client_assertion: await assertion(admitted, "ordinary") })), false)
  assert.equal(isPoppySignInGrant(params({ client_assertion: "not-a-jwt" })), false)
})
