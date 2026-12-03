/**
 * An outside MCP client (ChatGPT, Claude, OpenCode) given one artifact's own
 * address, <agent>/connections/<appId>, signs in for exactly that address:
 * the challenge points at metadata describing it, Den accepts it as the
 * protected resource, and the token it issues opens that artifact.
 */
import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import { after, test } from "node:test"
import { bootDen, field, list, summary, text, type Json } from "./harness.js"

const den = await bootDen()
after(() => den.close())

const { DEN_MCP_OAUTH_RESOURCE } = await import("../../src/auth.js")

const SCOPE = "mcp:read mcp:write offline_access"
const REDIRECT_URI = "https://chatgpt.example/connector/oauth_callback"

const owner = await den.signUp("Recipe owner")
const { orgId } = await den.createOrg(owner, "Kitchen")

async function rpc(token: string | null, path: string, method: string, params: Record<string, unknown> = {}) {
  const response = await den.request(token, "POST", path, {
    headers: { accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method, params },
  })
  const line = response.text.split("\n").find((entry) => entry.startsWith("data:"))
  const envelope: Json = line ? JSON.parse(line.slice(5)) : response.body
  return { response, result: field(envelope, "result") }
}

const bearer = await den.mintMcpToken(owner, orgId)
const built = await rpc(bearer, "/mcp/agent", "tools/call", {
  name: "create_app",
  arguments: { title: "Recipe book", reactSource: "export default function View() { return <p>Recipes</p> }", textFallback: "Recipes." },
})
const appId = text(field(built.result, "structuredContent", "app", "appId"), `app id (${JSON.stringify(built.result).slice(0, 400)})`)
const address = `${DEN_MCP_OAUTH_RESOURCE}/connections/${appId}`
const path = new URL(address).pathname

test("the artifact's address names its own protected resource, at both metadata locations", async () => {
  const challenge = await rpc(null, path, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } })
  assert.equal(challenge.response.status, 401, summary(challenge.response))
  const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge.response.headers.get("www-authenticate") ?? "")?.[1]
  assert.equal(metadataUrl, `${new URL(address).origin}/.well-known/oauth-protected-resource${path}`)

  for (const location of [`/.well-known/oauth-protected-resource${path}`, `${path}/.well-known/oauth-protected-resource`]) {
    const metadata = await den.request(null, "GET", location)
    assert.equal(metadata.status, 200, summary(metadata))
    assert.equal(field(metadata.body, "resource"), address)
    assert.ok(list(field(metadata.body, "authorization_servers")).length > 0 || Array.isArray(field(metadata.body, "authorization_servers")))
  }

  // The agent address keeps describing itself.
  const agent = await den.request(null, "GET", "/.well-known/oauth-protected-resource/mcp/agent")
  assert.equal(field(agent.body, "resource"), DEN_MCP_OAUTH_RESOURCE)
  // Something that is not a connection id is not described.
  assert.equal((await den.request(null, "GET", "/.well-known/oauth-protected-resource/mcp/agent/connections/a.b")).status, 404)
})

test("a client that signs in for the artifact's exact address gets a token that opens it", async () => {
  const registered = await den.request(null, "POST", "/api/auth/oauth2/register", {
    body: { client_name: "Hosted MCP client", redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: SCOPE },
  })
  assert.equal(registered.status, 201, summary(registered))
  const clientId = text(field(registered.body, "client_id"), "client id")

  const headers = { cookie: owner.cookie }
  const active = await den.request(owner.token, "POST", "/api/auth/organization/set-active", { headers, body: { organizationId: orgId } })
  assert.equal(active.status, 200, summary(active))
  const verifier = randomBytes(32).toString("base64url")
  const authorize = new URLSearchParams({
    client_id: clientId, redirect_uri: REDIRECT_URI, response_type: "code", scope: SCOPE, resource: address,
    state: randomBytes(8).toString("hex"), code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  })
  const consentPage = await den.request(owner.token, "GET", `/api/auth/oauth2/authorize?${authorize}`, { headers })
  assert.ok(consentPage.status >= 300 && consentPage.status < 400, summary(consentPage))
  const consentLocation = new URL(text(consentPage.headers.get("location"), `consent redirect (${summary(consentPage)})`))
  assert.equal(consentLocation.searchParams.get("error"), null, consentLocation.toString())
  const consented = await den.request(owner.token, "POST", "/api/auth/oauth2/consent", {
    headers, body: { accept: true, scope: SCOPE, oauth_query: consentLocation.search.slice(1) },
  })
  assert.equal(consented.status, 200, summary(consented))
  const code = new URL(text(field(consented.body, "url"), "consent redirect")).searchParams.get("code")
  assert.ok(code, summary(consented))

  const exchanged = await den.request(null, "POST", "/api/auth/oauth2/token", {
    headers: { "content-type": "application/x-www-form-urlencoded" },
    rawBody: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: REDIRECT_URI, resource: address }).toString(),
  })
  assert.equal(exchanged.status, 200, summary(exchanged))
  const accessToken = text(field(exchanged.body, "access_token"), "access token")

  const listed = await rpc(accessToken, path, "tools/list")
  assert.equal(listed.response.status, 200, summary(listed.response))
  assert.deepEqual(list(field(listed.result, "tools")).map((tool) => tool.name), ["open_app"])

  // Refreshing for the same exact address keeps working.
  const refreshed = await den.request(null, "POST", "/api/auth/oauth2/token", {
    headers: { "content-type": "application/x-www-form-urlencoded" },
    rawBody: new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, refresh_token: text(field(exchanged.body, "refresh_token"), "refresh token"), resource: address }).toString(),
  })
  assert.equal(refreshed.status, 200, summary(refreshed))
})

test("an address under another agent path, or a nested path, is still refused", async () => {
  const { normalizeMcpOAuthResource } = await import("../../src/auth.js")
  assert.equal(normalizeMcpOAuthResource(address), DEN_MCP_OAUTH_RESOURCE)
  assert.equal(normalizeMcpOAuthResource(`${address}/`), DEN_MCP_OAUTH_RESOURCE)
  assert.equal(normalizeMcpOAuthResource(`${address}/extra`), null)
  assert.equal(normalizeMcpOAuthResource(`https://elsewhere.example/mcp/agent/connections/${appId}`), null)
  assert.equal(normalizeMcpOAuthResource(`${DEN_MCP_OAUTH_RESOURCE.replace(/\/agent$/, "/admin")}/connections/${appId}`), null)
})
