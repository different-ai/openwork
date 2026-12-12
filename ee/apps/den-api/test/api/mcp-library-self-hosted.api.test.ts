import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { OAuthAccessTokenTable, OAuthClientTable, OAuthConsentTable, OAuthRefreshTokenTable } from "@openwork-ee/den-db/schema"
import { bootDen, field, text } from "./harness.js"
import { agentResource, initialize, libraryClient, libraryPath, libraryResource, libraryScope } from "./mcp-library-helpers.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "self_hosted" } })
after(() => den.close())
const { DEN_MCP_GRANT_ID_CLAIM, DEN_MCP_ORG_ID_CLAIM, DEN_MCP_RESOURCE_CLAIM, DEN_MCP_TOKEN_USE_CLAIM } = await import("../../src/auth.js")
const { db } = await import("../../src/db.js")
const { rpc, register, beginAuthorization } = libraryClient(den, { grant: DEN_MCP_GRANT_ID_CLAIM, org: DEN_MCP_ORG_ID_CLAIM, resource: DEN_MCP_RESOURCE_CLAIM, tokenUse: DEN_MCP_TOKEN_USE_CLAIM })

test("self-hosted Den does not publish Library transport or protected resource metadata", async () => {
  for (const response of await Promise.all([
    rpc(null, "initialize", initialize),
    den.request(null, "GET", libraryPath),
    den.request(null, "GET", `/.well-known/oauth-protected-resource${libraryPath}`),
    den.request(null, "GET", `${libraryPath}/.well-known/oauth-protected-resource`),
  ])) {
    assert.equal(response.status, 404)
    assert.deepEqual(response.body, { error: "not_found" })
    assert.equal(response.headers.get("www-authenticate"), null)
  }
})

test("self-hosted Den refuses Library authorization without widening client scopes or storing a grant", async () => {
  const { owner, orgId } = await den.createOrg(await den.signUp("Workspace owner"), "Test workspace")
  const client = await register(libraryScope)
  for (const method of ["GET", "POST"] as const) {
    for (const [target, scope] of [
      [libraryResource, libraryScope],
      [agentResource, "mcp:read library:read"],
      [`${libraryResource}/`, undefined],
      [libraryResource, "offline_access"],
    ] as const) {
      const { call } = await beginAuthorization(owner, orgId, client.id, target, scope, method)
      assert.equal(call.status, 400)
      assert.equal(field(call.body, "error"), "invalid_scope")
      assert.equal(call.headers.get("location"), null)
    }
  }
  const [row] = await db.$primary.select({ scopes: OAuthClientTable.scopes }).from(OAuthClientTable).where(eq(OAuthClientTable.clientId, client.id))
  assert.equal(client.scope, "mcp:read mcp:write offline_access openid profile email")
  assert.deepEqual(JSON.parse(text(row?.scopes, "stored client scopes")), client.scope.split(" "))
  const [consents, accessTokens, refreshTokens] = await Promise.all([
    db.$primary.select({ id: OAuthConsentTable.id }).from(OAuthConsentTable).where(eq(OAuthConsentTable.clientId, client.id)),
    db.$primary.select({ id: OAuthAccessTokenTable.id }).from(OAuthAccessTokenTable).where(eq(OAuthAccessTokenTable.clientId, client.id)),
    db.$primary.select({ id: OAuthRefreshTokenTable.id }).from(OAuthRefreshTokenTable).where(eq(OAuthRefreshTokenTable.clientId, client.id)),
  ])
  assert.deepEqual([consents.length, accessTokens.length, refreshTokens.length], [0, 0, 0])
})
