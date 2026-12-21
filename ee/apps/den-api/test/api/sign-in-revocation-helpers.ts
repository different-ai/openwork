import assert from "node:assert/strict"
import { field, text, type Den, type Session } from "./harness.js"
import type { PersonalAgent } from "./personal-agent.js"

export async function oauthFixture(den: Den) {
  const { DEN_MCP_OAUTH_RESOURCE: resource } = await import("../../src/auth.js")
  const metadata = await den.request(null, "GET", "/.well-known/oauth-authorization-server")
  const issuer = text(field(metadata.body, "issuer"), "issuer")
  const endpoint = "/api/auth/oauth2/token"
  function tokens(call: Awaited<ReturnType<Den["request"]>>) {
    assert.equal(call.status, 200, `token exchange: ${call.status} ${field(call.body, "error") ?? ""}`)
    return { access: text(field(call.body, "access_token"), "access token"), refresh: text(field(call.body, "refresh_token"), "refresh token") }
  }
  return {
    async active(person: Session, organizationId: string) {
      assert.equal((await den.request(person.token, "POST", "/api/auth/organization/set-active", { headers: { cookie: person.cookie }, body: { organizationId } })).status, 200)
    },
    async issue(agent: PersonalAgent, person: Session) {
      const authorization = await agent.signIn(den, person, { resource, scope: "mcp:read offline_access" })
      const code = authorization.reply?.searchParams.get("code")
      assert.ok(code)
      const call = await agent.post(den, endpoint, issuer, { grant_type: "authorization_code", resource, redirect_uri: agent.redirectUri, code_verifier: authorization.verifier, code })
      return { ...tokens(call), code }
    },
    tokens,
    refresh: (agent: PersonalAgent, refresh_token: string) => agent.post(den, endpoint, issuer, { grant_type: "refresh_token", resource, refresh_token }),
    revoke: (agent: PersonalAgent, token: string) => agent.post(den, "/api/auth/oauth2/revoke", issuer, { token_type_hint: "refresh_token", token }),
    probe: (access: string) => den.request(access, "POST", "/mcp/agent", { headers: { accept: "application/json, text/event-stream" }, body: { jsonrpc: "2.0", id: 1, method: "ping" } }),
  }
}
