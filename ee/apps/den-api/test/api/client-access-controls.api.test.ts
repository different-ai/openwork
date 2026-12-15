import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { bootDen, field, list, strings, text, type Call, type Session } from "./harness.js"
import { pkcePair, startPersonalAgent, type PersonalAgent } from "./personal-agent.js"

const app = await startPersonalAgent()
const reconnecting = await startPersonalAgent()
const admitted = await startPersonalAgent()
const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_POPPY_CLIENT_IDS: admitted.clientId } })
after(async () => {
  await den.close()
  admitted.close()
  reconnecting.close()
  app.close()
})
const { DEN_MCP_OAUTH_RESOURCE: resource } = await import("../../src/auth.js")
const tokenPath = "/api/auth/oauth2/token"
const everything = "openid profile email mcp:read mcp:write offline_access"
let issuer: string
let chooser: Session
let workspace: string
let outsider: Session
let otherWorkspace: string

before(async () => {
  const metadata = await den.request(null, "GET", "/.well-known/oauth-authorization-server")
  issuer = text(field(metadata.body, "issuer"), "issuer")
  chooser = await den.signUp("Choosing Member")
  workspace = (await den.createOrg(chooser, "Choosing Workspace")).orgId
  outsider = await den.signUp("Other Member")
  otherWorkspace = (await den.createOrg(outsider, "Other Workspace")).orgId
  for (const [person, organizationId] of [[chooser, workspace], [outsider, otherWorkspace]] as const) {
    const active = await den.request(person.token, "POST", "/api/auth/organization/set-active", { headers: { cookie: person.cookie }, body: { organizationId } })
    assert.equal(active.status, 200)
  }
})

async function profile(person: Session | null, clientId: string, organizationId?: string) {
  const query = new URLSearchParams({ client_id: clientId, ...(organizationId ? { organization_id: organizationId } : {}) })
  const result = await den.request(person?.token ?? null, "GET", `/v1/oauth/consent-profile?${query}`, person ? { headers: { cookie: person.cookie } } : {})
  assert.equal(result.status, 200)
  return result.body
}

async function approve(client: PersonalAgent, approved: string) {
  const signed = await client.signIn(den, chooser, { scope: everything, approve: approved, resource })
  const code = text(signed.reply?.searchParams.get("code"), "authorization code")
  const issued = await client.post(den, tokenPath, issuer, { grant_type: "authorization_code", code, code_verifier: signed.verifier, redirect_uri: client.redirectUri, resource })
  assert.equal(issued.status, 200, issued.text)
  assert.equal(field(issued.body, "scope"), approved)
  return issued
}

const access = (issued: Call) => text(field(issued.body, "access_token"), "access token")
const refreshWith = (client: PersonalAgent, issued: Call, extra: Record<string, string> = {}) =>
  client.post(den, tokenPath, issuer, { grant_type: "refresh_token", refresh_token: text(field(issued.body, "refresh_token"), "refresh token"), resource, ...extra })

async function reads(token: string) {
  const result = await den.callMcpTool(token, "execute_capability", { name: "getOrg" })
  return result.status === 200 && result.isError === false && field(result.body, "organization", "id") === workspace
}

async function writeRefusal(token: string) {
  const result = await den.callMcpTool(token, "execute_capability", { name: "notifyMe", body: { message: "Example notification" } })
  assert.equal(result.isError, true)
  return result.body
}

async function grants(client: PersonalAgent) {
  const listed = await den.request(chooser.token, "GET", "/v1/me/connected-apps?limit=100")
  assert.equal(listed.status, 200)
  return list(field(listed.body, "items")).filter((item) => item.clientId === client.clientId && item.organizationId === workspace)
}

test("permission choices are offered only to a signed-in member of a workspace that has the feature on", async () => {
  assert.deepEqual(await profile(chooser, app.clientId, workspace), { partialScopes: false })
  const turnedOn = await den.setFeature(workspace, "clientAccessControls", true)
  assert.equal(turnedOn.status, 200, turnedOn.text)

  assert.deepEqual(await profile(chooser, app.clientId, workspace), { partialScopes: true, accessControls: true })
  for (const [person, organizationId] of [
    [null, workspace], [chooser, undefined], [outsider, workspace], [chooser, otherWorkspace], [outsider, otherWorkspace], [chooser, "not-a-workspace"],
  ] as const) {
    assert.deepEqual(await profile(person, app.clientId, organizationId), { partialScopes: false }, `${person?.name ?? "signed out"} in ${organizationId ?? "no workspace"}`)
  }
  for (const own of ["openwork-desktop", "openwork-workbot", "openwork-headless-run"]) {
    assert.deepEqual(await profile(chooser, own, workspace), { partialScopes: false }, own)
  }
  assert.deepEqual(await profile(chooser, admitted.clientId, workspace), { partialScopes: true })
  assert.deepEqual(await profile(null, admitted.clientId), { partialScopes: true })
})

test("an approval with tools turned off bounds the token, its refreshes, the stored grant and the next sign-in", async () => {
  const issued = await approve(app, "openid profile email mcp:read offline_access")
  assert.equal(await reads(access(issued)), true)
  assert.deepEqual(await writeRefusal(access(issued)), { error: "insufficient_mcp_scope", requiredScope: "mcp:write" })

  const broadened = await refreshWith(app, issued, { scope: everything })
  assert.equal(broadened.status, 400)
  assert.equal(field(broadened.body, "error"), "invalid_scope")
  const refreshed = await refreshWith(app, issued)
  assert.equal(field(refreshed.body, "scope"), "openid profile email mcp:read offline_access")
  assert.deepEqual(await writeRefusal(access(refreshed)), { error: "insufficient_mcp_scope", requiredScope: "mcp:write" })

  const [grant] = await grants(app)
  assert.deepEqual(strings(grant?.scopes), ["openid", "profile", "email", "mcp:read", "offline_access"])

  const pkce = pkcePair()
  const again = new URLSearchParams({ client_id: app.clientId, redirect_uri: app.redirectUri, response_type: "code", scope: everything, state: "again", code_challenge: pkce.challenge, code_challenge_method: "S256", resource })
  const silent = await den.request(chooser.token, "GET", `/api/auth/oauth2/authorize?${again}`, { headers: { cookie: chooser.cookie } })
  const location = new URL(text(silent.headers.get("location"), "redirect"))
  assert.equal(location.pathname, "/mcp/select-organization")
  assert.equal(location.searchParams.get("code"), null)
})

test("turning off staying connected issues no refresh token, and turning off the workspace leaves nothing to call", async () => {
  const brief = await approve(app, "mcp:read")
  assert.equal(field(brief.body, "refresh_token"), undefined)
  assert.equal(await reads(access(brief)), true)

  const identityOnly = await approve(app, "openid profile email")
  const refused = await den.request(access(identityOnly), "POST", "/mcp/agent", { headers: { accept: "application/json, text/event-stream" }, body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} } })
  assert.equal(refused.status, 403)
  assert.equal(field(refused.body, "error"), "insufficient_mcp_scope")
})

test("tools without reading is not a narrower grant: the app can still find what is in the workspace", async () => {
  const toolsOnly = await approve(app, "mcp:write")
  const found = await den.callMcpTool(access(toolsOnly), "search_capabilities", { query: "organization" })
  assert.equal(found.isError, false)
  assert.ok(list(field(found.body, "matches")).length > 0)
})

test("narrowing an app that is already connected ends what it was issued before", async () => {
  const wide = await approve(reconnecting, everything)
  assert.equal(await reads(access(wide)), true)

  const earlier = await grants(reconnecting)
  assert.equal(earlier.length, 1)
  const ended = await den.request(chooser.token, "DELETE", `/v1/me/connected-apps/${text(earlier[0]?.id, "grant id")}`)
  assert.equal(ended.status, 204)
  const narrow = await approve(reconnecting, "mcp:read")

  const stale = await den.request(access(wide), "POST", "/mcp/agent", { headers: { accept: "application/json, text/event-stream" }, body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} } })
  assert.equal(stale.status, 401)
  assert.equal(field(stale.body, "error"), "mcp_grant_revoked")
  assert.equal((await refreshWith(reconnecting, wide)).status, 400)

  assert.equal(await reads(access(narrow)), true)
  assert.deepEqual(await writeRefusal(access(narrow)), { error: "insufficient_mcp_scope", requiredScope: "mcp:write" })
  assert.deepEqual((await grants(reconnecting)).map((grant) => strings(grant.scopes)), [["mcp:read"]])
})
