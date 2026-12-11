/**
 * OpenWork Library is hidden when off and gives a signed-in assistant only
 * the workspace and read-only tools tied to its OAuth grant.
 */
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { OAuthAccessTokenTable, OAuthClientTable, OAuthConsentTable, OAuthRefreshTokenTable } from "@openwork-ee/den-db/schema"
import { bootDen, field, list, strings, text, type Call } from "./harness.js"
import { agentPath, agentResource, apiBase, initialize, issuer, libraryClient, libraryFlag, libraryPath, libraryResource, libraryScope } from "./mcp-library-helpers.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { DEN_MCP_GRANT_ID_CLAIM, DEN_MCP_ORG_ID_CLAIM, DEN_MCP_RESOURCE_CLAIM, DEN_MCP_TOKEN_USE_CLAIM } = await import("../../src/auth.js")

const path = libraryPath
const metadataPath = `/.well-known/oauth-protected-resource${path}`
const agentMetadataPath = `/.well-known/oauth-protected-resource${agentPath}`
const libraryMetadataPaths = [metadataPath, `${path}/.well-known/oauth-protected-resource`]
const libraryChallenge = `Bearer resource_metadata="${apiBase}${metadataPath}", scope="library:read"`
const agentChallenge = `Bearer resource_metadata="${apiBase}${agentMetadataPath}", scope="mcp:read mcp:write offline_access"`
const flag = libraryFlag
const { db } = await import("../../src/db.js")
const { normalizeMcpOAuthRequest } = await import("../../src/routes/auth/index.js")
const { rpc, result, authorize, register, beginAuthorization, consentLocation, approve, approvedCode, exchange, refresh, accessToken } = libraryClient(den, { grant: DEN_MCP_GRANT_ID_CLAIM, org: DEN_MCP_ORG_ID_CLAIM, resource: DEN_MCP_RESOURCE_CLAIM, tokenUse: DEN_MCP_TOKEN_USE_CLAIM })
const legacyScopes = ["mcp:read", "mcp:write", "offline_access", "openid", "profile", "email"]

async function storedScopes(clientId: string) {
  const [row] = await db.$primary.select({ scopes: OAuthClientTable.scopes }).from(OAuthClientTable).where(eq(OAuthClientTable.clientId, clientId))
  return JSON.parse(text(row?.scopes, "stored client scopes"))
}

function expectInvalidScope(call: Call) {
  assert.equal(call.status, 400)
  assert.equal(field(call.body, "error"), "invalid_scope")
  assert.equal(call.headers.get("location"), null)
  assert.equal(field(call.body, "access_token"), undefined)
  assert.equal(field(call.body, "refresh_token"), undefined)
}

const firstWorkspace = "First workspace"
const otherWorkspace = "Other workspace"
let first: Awaited<ReturnType<typeof den.createOrg>>
let other: Awaited<ReturnType<typeof den.createOrg>>
let reader: Awaited<ReturnType<typeof den.newMember>>
let libraryToken: string
let renewableLibraryGrant: { clientId: string; refreshToken: string }

before(async () => {
  first = await den.createOrg(await den.signUp("Workspace owner"), firstWorkspace)
  reader = await den.newMember(first.owner, first.orgId, "Library reader")
  other = await den.createOrg(await den.signUp("Other owner"), otherWorkspace)
})

async function expectHidden(token: string | null) {
  const responses = await Promise.all([
    rpc(token, "initialize", initialize),
    den.request(token, "GET", path),
    ...libraryMetadataPaths.map((metadata) => den.request(token, "GET", metadata)),
  ])
  for (const response of responses) {
    assert.equal(response.status, 404)
    assert.deepEqual(response.body, { error: "not_found" })
    assert.equal(response.headers.get("www-authenticate"), null)
  }
}

async function expectWorkspace(token: string, expected: { orgId: string; organization: string; displayName: string; role: string }, headers = {}) {
  const response = result(await rpc(token, "tools/call", { name: "get_workspace", arguments: {} }, headers))
  const facts = {
    organization: { id: expected.orgId, name: expected.organization },
    member: { displayName: expected.displayName, role: expected.role },
  }
  assert.notEqual(field(response, "isError"), true)
  assert.deepEqual(field(response, "structuredContent"), facts)
  assert.deepEqual(field(response, "content"), [{ type: "text", text: JSON.stringify(facts) }])
}

test("the Library is hidden by default", async () => {
  await expectHidden(null)
})

async function expectLegacyRegistration() {
  for (const requested of [undefined, "mcp:read", "library:read", libraryScope, "mcp:read library:read"]) {
    const client = await register(requested)
    assert.equal(client.scope, legacyScopes.join(" "))
    assert.deepEqual(await storedScopes(client.id), legacyScopes)
  }
}

test("new clients register with exactly the legacy scopes while the rollout is off", async () => {
  await expectLegacyRegistration()
})

test("a disabled Library refuses a request for its scope without storing consent or tokens", async () => {
  const client = await register(libraryScope)
  for (const method of ["GET", "POST"] as const) {
    for (const target of [libraryResource, agentResource]) {
      const attempt = await beginAuthorization(reader, first.orgId, client.id, target, libraryScope, method)
      expectInvalidScope(attempt.call)
    }
    expectInvalidScope((await beginAuthorization(reader, first.orgId, client.id, libraryResource, undefined, method)).call)
  }
  assert.deepEqual(await storedScopes(client.id), legacyScopes)
  const [consents, accessTokens, refreshTokens] = await Promise.all([
    db.$primary.select({ id: OAuthConsentTable.id }).from(OAuthConsentTable).where(eq(OAuthConsentTable.clientId, client.id)),
    db.$primary.select({ id: OAuthAccessTokenTable.id }).from(OAuthAccessTokenTable).where(eq(OAuthAccessTokenTable.clientId, client.id)),
    db.$primary.select({ id: OAuthRefreshTokenTable.id }).from(OAuthRefreshTokenTable).where(eq(OAuthRefreshTokenTable.clientId, client.id)),
  ])
  assert.deepEqual([consents.length, accessTokens.length, refreshTokens.length], [0, 0, 0])
})

test("Agent leaves omitted scopes untouched for clients never widened for Library", async () => {
  for (const method of ["GET", "POST"] as const) {
    const client = await register()
    const params = new URLSearchParams({ client_id: client.id, resource: agentResource })
    const url = `${apiBase}/api/auth/oauth2/authorize`
    const request = method === "GET" ? new Request(`${url}?${params}`) : new Request(url, { method, body: params })
    assert.equal(await normalizeMcpOAuthRequest(request), request)
    const attempt = await beginAuthorization(reader, first.orgId, client.id, agentResource, undefined, method)
    assert.equal(consentLocation(attempt.call).searchParams.get("scope"), legacyScopes.join(" "))
    const code = approvedCode(await approve(reader, attempt), attempt.state)
    const token = await exchange(client.id, code, attempt.verifier, agentResource)
    assert.equal(token.status, 200)
    assert.equal(field(token.body, "scope"), legacyScopes.join(" "))

    await db.$primary.update(OAuthClientTable).set({ scopes: null }).where(eq(OAuthClientTable.clientId, client.id))
    const noStoredScopes = method === "GET" ? new Request(`${url}?${params}`) : new Request(url, { method, body: params })
    assert.equal(await normalizeMcpOAuthRequest(noStoredScopes), noStoredScopes)
  }
})

test("an enabled Library publishes its OAuth details but a browser cookie does not authorize tools", async () => {
  assert.equal((await den.asPlatformAdmin("PUT", flag, { enabled: true })).status, 200)
  for (const path of libraryMetadataPaths) {
    const metadata = await den.request(null, "GET", path)
    assert.equal(metadata.status, 200)
    assert.deepEqual(metadata.body, {
      resource: libraryResource,
      authorization_servers: [issuer],
      scopes_supported: ["library:read", "offline_access"],
      bearer_methods_supported: ["header"],
    })
  }
  for (const headers of [{}, { cookie: reader.cookie }]) {
    const response = await rpc(null, "initialize", initialize, headers)
    assert.equal(response.status, 401)
    assert.equal(response.headers.get("www-authenticate"), libraryChallenge)
    assert.equal(field(response.body, "error"), "missing_mcp_token")
  }
})

test("new clients register with exactly the legacy scopes while the rollout is on", async () => {
  await expectLegacyRegistration()
})

test("a new client receives Library access only after asking for the scope and getting consent", async () => {
  const client = await register(libraryScope)
  assert.deepEqual(await storedScopes(client.id), legacyScopes)
  const attempt = await beginAuthorization(reader, first.orgId, client.id, libraryResource, libraryScope)
  assert.equal(consentLocation(attempt.call).searchParams.get("scope"), libraryScope)
  assert.deepEqual(await storedScopes(client.id), [...legacyScopes, "library:read"])
  const code = approvedCode(await approve(reader, attempt), attempt.state)
  libraryToken = accessToken(await exchange(client.id, code, attempt.verifier, `${libraryResource}/`), first.orgId, libraryScope)
})

test("Agent can grant both reads explicitly but still defaults to the legacy scopes after Library access", async () => {
  const client = await register()
  const scopes = "mcp:read library:read"
  const both = await beginAuthorization(reader, first.orgId, client.id, agentResource, scopes)
  assert.equal(consentLocation(both.call).searchParams.get("scope"), scopes)
  const code = approvedCode(await approve(reader, both), both.state)
  const token = accessToken(await exchange(client.id, code, both.verifier, agentResource), first.orgId, scopes)
  assert.equal((await den.request(token, "GET", agentPath)).status, 405)
  assert.equal((await den.request(token, "GET", path)).status, 405)

  const omittedGet = await beginAuthorization(reader, first.orgId, client.id, agentResource)
  const omitted = await beginAuthorization(reader, first.orgId, client.id, agentResource, undefined, "POST")
  for (const attempt of [omittedGet, omitted]) {
    assert.equal(consentLocation(attempt.call).searchParams.get("scope"), legacyScopes.join(" "))
  }
  const legacyCode = approvedCode(await approve(reader, omitted), omitted.state)
  const legacy = await exchange(client.id, legacyCode, omitted.verifier, agentResource)
  assert.equal(legacy.status, 200)
  assert.equal(field(legacy.body, "scope"), legacyScopes.join(" "))
})

test("the Library defaults to its read scope and declines Agent scopes", async () => {
  const client = await register()
  for (const denied of ["mcp:write", "library:read mcp:read", "library:read unknown_scope"]) {
    for (const method of ["GET", "POST"] as const) {
      expectInvalidScope((await beginAuthorization(reader, first.orgId, client.id, `${libraryResource}/`, denied, method)).call)
    }
  }
  assert.deepEqual(await storedScopes(client.id), legacyScopes)
  const omitted = await beginAuthorization(reader, first.orgId, client.id, libraryResource, undefined, "POST")
  assert.equal(consentLocation(omitted.call).searchParams.get("scope"), "library:read")
  const code = approvedCode(await approve(reader, omitted), omitted.state)
  const token = accessToken(await exchange(client.id, code, omitted.verifier, libraryResource), first.orgId, "library:read")
  assert.equal((await den.request(token, "GET", agentPath)).status, 403)
  assert.equal((await den.request(token, "GET", path)).status, 405)

  const identityScopes = "library:read offline_access openid profile email"
  const identified = await beginAuthorization(reader, first.orgId, client.id, libraryResource, identityScopes)
  assert.equal(consentLocation(identified.call).searchParams.get("scope"), identityScopes)
  const identityCode = approvedCode(await approve(reader, identified), identified.state)
  const identityToken = await exchange(client.id, identityCode, identified.verifier, libraryResource)
  assert.equal(identityToken.status, 200)
  assert.equal(field(identityToken.body, "scope"), identityScopes)
})

test("a Library grant refreshes with or without a resource parameter", async () => {
  const client = await register(libraryScope)
  const attempt = await beginAuthorization(reader, first.orgId, client.id, libraryResource, libraryScope)
  const code = approvedCode(await approve(reader, attempt), attempt.state)
  const exchanged = await exchange(client.id, code, attempt.verifier, libraryResource)
  accessToken(exchanged, first.orgId, libraryScope)
  let refreshToken = text(field(exchanged.body, "refresh_token"), "refresh token")
  for (const resource of [libraryResource, undefined]) {
    const rotated = await refresh(client.id, refreshToken, resource)
    const token = accessToken(rotated, first.orgId, libraryScope)
    assert.equal((await den.request(token, "GET", path)).status, 405)
    refreshToken = text(field(rotated.body, "refresh_token"), "rotated refresh token")
  }
  renewableLibraryGrant = { clientId: client.id, refreshToken }
})

test("an OAuth client sees the fixed read-only tools and reads its connected workspace", async () => {
  const response = await rpc(libraryToken, "initialize", initialize)
  const connected = result(response)
  assert.equal(field(connected, "instructions"), undefined)
  assert.deepEqual(field(connected, "serverInfo"), {
    name: "openwork-library", version: "1.0.0", title: "OpenWork Library",
    description: "Read workspace details, skills and saved workflow results in OpenWork.",
  })
  const capabilities = field(connected, "capabilities")
  assert.deepEqual(field(capabilities, "tools"), { listChanged: false })
  assert.equal(field(capabilities, "prompts"), undefined)
  assert.equal(field(capabilities, "resources"), undefined)
  const headers: Record<string, string> = { "mcp-protocol-version": text(field(connected, "protocolVersion"), "protocol version") }
  const session = response.headers.get("mcp-session-id")
  if (session) headers["mcp-session-id"] = session
  assert.equal((await rpc(libraryToken, "notifications/initialized", {}, headers)).status, 202)
  const tools = list(field(result(await rpc(libraryToken, "tools/list", {}, headers)), "tools"))
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ["get_skill", "get_skill_file", "get_workflow_result", "get_workspace", "list_skills", "list_workflows"])
  for (const tool of tools) {
    text(tool.title, "tool title")
    assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false })
    assert.equal(field(tool.inputSchema, "additionalProperties"), false)
    assert.equal(field(tool.outputSchema, "type"), "object")
  }
  await expectWorkspace(libraryToken, { orgId: first.orgId, organization: firstWorkspace, displayName: reader.name, role: "member" }, headers)
})

test("the Library rejects a standalone event stream and malformed JSON", async () => {
  const stream = await den.request(libraryToken, "GET", path, { headers: { accept: "text/event-stream" } })
  assert.equal(stream.status, 405)
  assert.equal(stream.headers.get("allow"), "POST")
  assert.equal(stream.text, "")
  const malformed = await den.request(libraryToken, "POST", path, { headers: { "content-type": "application/json" }, rawBody: "{" })
  assert.equal(malformed.status, 400)
  assert.equal(field(malformed.body, "error", "code"), -32700)
})

test("a Library grant cannot open Agent, and an Agent grant cannot open the Library", async () => {
  const libraryAtAgent = await rpc(libraryToken, "initialize", initialize, {}, agentPath)
  assert.equal(libraryAtAgent.status, 403)
  assert.equal(field(libraryAtAgent.body, "oauthError"), "insufficient_scope")
  assert.equal(field(libraryAtAgent.body, "scope"), "mcp:read mcp:write offline_access")

  const agentToken = await authorize(reader, first.orgId, agentResource, "mcp:read")
  assert.equal((await den.request(agentToken, "GET", agentPath)).status, 405, "the Agent bearer works on Agent")
  const agentAtLibrary = await rpc(agentToken, "initialize", initialize)
  assert.equal(agentAtLibrary.status, 403)
  assert.equal(field(agentAtLibrary.body, "oauthError"), "insufficient_scope")
  assert.equal(field(agentAtLibrary.body, "scope"), "library:read")
  assert.equal(agentAtLibrary.headers.get("www-authenticate"), `Bearer error="insufficient_scope", error_description="The MCP bearer token is missing required MCP scopes.", ${libraryChallenge.slice("Bearer ".length)}`)
})

test("a desktop token that works on Agent is not accepted on the Library", async () => {
  const token = await den.mintMcpToken(reader, first.orgId)
  assert.equal((await den.request(token, "GET", agentPath)).status, 405)
  const response = await rpc(token, "initialize", initialize)
  assert.equal(response.status, 401)
  assert.equal(field(response.body, "oauthError"), "invalid_token")
})

test("the issuer advertises Library scope without changing Agent discovery or its challenge", async () => {
  const issuerMetadata = await den.request(null, "GET", "/.well-known/oauth-authorization-server")
  assert.equal(issuerMetadata.status, 200)
  assert.deepEqual(strings(field(issuerMetadata.body, "scopes_supported")).sort(), [...legacyScopes, "library:read"].sort())
  const response = await rpc(null, "initialize", initialize, {}, agentPath)
  assert.equal(response.status, 401)
  assert.equal(response.headers.get("www-authenticate"), agentChallenge)
  for (const path of [agentMetadataPath, `${agentPath}/.well-known/oauth-protected-resource`]) {
    const metadata = await den.request(null, "GET", path)
    assert.equal(metadata.status, 200)
    assert.deepEqual(metadata.body, {
      resource: agentResource,
      authorization_servers: [issuer],
      scopes_supported: ["mcp:read", "mcp:write", "offline_access"],
      bearer_methods_supported: ["header"],
    })
  }
})

test("a member of another workspace sees only the organization pinned to their token", async () => {
  const token = await authorize(other.owner, other.orgId, libraryResource, "library:read")
  await expectWorkspace(token, { orgId: other.orgId, organization: otherWorkspace, displayName: other.owner.name, role: "owner" }, {
    "x-openwork-org-id": first.orgId,
    cookie: reader.cookie,
  })
  const override = result(await rpc(token, "tools/call", { name: "get_workspace", arguments: { organizationId: first.orgId } }))
  assert.equal(field(override, "isError"), true)
  assert.equal(field(override, "structuredContent"), undefined)
})

test("turning off the Library hides it even with a refreshed token, which still cannot open Agent", async () => {
  assert.equal((await den.asPlatformAdmin("PUT", flag, { killed: true })).status, 200)
  await expectHidden(null)
  await expectHidden(libraryToken)
  const { clientId, refreshToken } = renewableLibraryGrant
  const renewed = accessToken(await refresh(clientId, refreshToken), first.orgId, libraryScope)
  await expectHidden(renewed)
  const agent = await rpc(renewed, "initialize", initialize, {}, agentPath)
  assert.equal(agent.status, 403)
  assert.equal(field(agent.body, "oauthError"), "insufficient_scope")
})
