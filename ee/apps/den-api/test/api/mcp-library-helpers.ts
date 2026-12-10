import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import { decodeJwt } from "jose"
import { field, text, type Call, type Session } from "./harness.js"

type Den = { request: (token: string | null, method: "GET" | "POST", path: string, options?: { headers?: Record<string, string>; body?: unknown; rawBody?: string }) => Promise<Call> }

export const apiBase = "http://127.0.0.1:8790"
export const issuer = "http://localhost:3005/api/auth"
export const libraryPath = "/mcp/library"
export const agentPath = "/mcp/agent"
export const libraryResource = `${apiBase}${libraryPath}`
export const agentResource = `${apiBase}${agentPath}`
export const libraryFlag = "/v1/admin/features/mcpLibrary"
export const libraryScope = "library:read offline_access"
export const initialize = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Test assistant", version: "1" } }
const redirectUri = "http://127.0.0.1:9/callback"
const formHeaders = { "content-type": "application/x-www-form-urlencoded" }

export function libraryClient(den: Den, claimNames: { grant: string; org: string; resource: string; tokenUse: string }) {
  function rpc(token: string | null, method: string, params = {}, headers = {}, endpoint = libraryPath): Promise<Call> {
    return den.request(token, "POST", endpoint, {
      headers: { accept: "application/json, text/event-stream", ...headers },
      body: { jsonrpc: "2.0", ...(method === "notifications/initialized" ? {} : { id: 1 }), method, params },
    })
  }

  function result(response: Call) {
    assert.equal(response.status, 200)
    const event = response.text.split("\n").find((line) => line.startsWith("data:"))
    const envelope: unknown = event ? JSON.parse(event.slice(5)) : response.body
    assert.equal(field(envelope, "error"), undefined)
    const value = field(envelope, "result")
    assert.notEqual(value, undefined)
    return value
  }

  async function register(scope?: string) {
    const registered = await den.request(null, "POST", "/api/auth/oauth2/register", { body: {
      client_name: "Test assistant",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope,
    } })
    assert.equal(registered.status, 201, "register OAuth client")
    return { id: text(field(registered.body, "client_id"), "client ID"), scope: text(field(registered.body, "scope"), "registered scope") }
  }

  async function beginAuthorization(person: Session, orgId: string, clientId: string, resource: string, scope?: string, method: "GET" | "POST" = "GET") {
    const headers = { cookie: person.cookie }
    const active = await den.request(person.token, "POST", "/api/auth/organization/set-active", { headers, body: { organizationId: orgId } })
    assert.equal(active.status, 200, "select workspace")

    const verifier = randomBytes(32).toString("base64url")
    const state = randomBytes(16).toString("hex")
    const query = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, response_type: "code", resource, state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
    })
    if (scope !== undefined) query.set("scope", scope)
    const call = method === "GET"
      ? await den.request(person.token, "GET", `/api/auth/oauth2/authorize?${query}`, { headers })
      : await den.request(person.token, "POST", "/api/auth/oauth2/authorize", { headers: { ...headers, ...formHeaders }, rawBody: query.toString() })
    return { call, verifier, state }
  }

  function consentLocation(call: Call) {
    assert.equal(call.status, 302, "open consent page")
    const location = new URL(text(call.headers.get("location"), "consent redirect"))
    assert.equal(location.pathname, "/mcp/select-organization")
    return location
  }

  async function approve(person: Session, attempt: { call: Call; state: string }, scope?: string) {
    const location = consentLocation(attempt.call)
    return den.request(person.token, "POST", "/api/auth/oauth2/consent", { headers: { cookie: person.cookie },
      body: { accept: true, scope, oauth_query: location.search.slice(1) },
    })
  }

  function approvedCode(approved: Call, state: string) {
    assert.equal(approved.status, 200, "approve OAuth consent")
    const callback = new URL(text(field(approved.body, "url"), "callback"))
    assert.ok(callback.searchParams.get("state") === state, "callback echoes the state")
    return text(callback.searchParams.get("code"), "authorization code")
  }

  function tokenRequest(values: Record<string, string>) {
    return den.request(null, "POST", "/api/auth/oauth2/token", {
      headers: formHeaders, rawBody: new URLSearchParams(values).toString(),
    })
  }

  function exchange(clientId: string, code: string, verifier: string, resource: string) {
    return tokenRequest({ grant_type: "authorization_code", client_id: clientId, redirect_uri: redirectUri, resource, code, code_verifier: verifier })
  }

  function refresh(clientId: string, refreshToken: string, resource?: string) {
    return tokenRequest({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken, ...(resource ? { resource } : {}) })
  }

  function accessToken(exchanged: Call, orgId: string, scope: string) {
    assert.equal(exchanged.status, 200, "exchange the authorization code")
    assert.deepEqual(text(field(exchanged.body, "scope"), "granted scopes").split(" ").sort(), scope.split(" ").sort())
    if (scope.includes("offline_access")) text(field(exchanged.body, "refresh_token"), "refresh token")
    const token = text(field(exchanged.body, "access_token"), "OAuth bearer token")
    const claims = decodeJwt(token)
    assert.deepEqual(claims.aud, scope.split(" ").includes("openid") ? [agentResource, `${issuer}/oauth2/userinfo`] : agentResource)
    assert.equal(claims[claimNames.resource], agentResource)
    assert.equal(claims[claimNames.tokenUse], "mcp")
    assert.equal(claims[claimNames.org], orgId)
    text(claims[claimNames.grant], "OAuth consent grant ID")
    return token
  }

  async function authorize(person: Session, orgId: string, resource: string, scope: string, exchangeResource = resource) {
    const client = await register(scope)
    const attempt = await beginAuthorization(person, orgId, client.id, resource, scope)
    const code = approvedCode(await approve(person, attempt, scope), attempt.state)
    return accessToken(await exchange(client.id, code, attempt.verifier, exchangeResource), orgId, scope)
  }

  return { rpc, result, authorize, register, beginAuthorization, consentLocation, approve, approvedCode, exchange, refresh, accessToken }
}
