/**
 * What the browser carries back to an OAuth client after the person answers
 * the consent screen, through /api/auth/oauth2/authorize and
 * /api/auth/oauth2/consent: approving returns a code, declining returns
 * access_denied, and both name this issuer and echo the client's state
 * (RFC 9207), so a client that checks the issuer can tell the reply is ours.
 */
import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import { after, before, test } from "node:test"
import { bootDen, field, summary, text, type Session } from "./harness.js"

const den = await bootDen()
after(() => den.close())

const { DEN_MCP_OAUTH_RESOURCE } = await import("../../src/auth.js")

const SCOPE = "mcp:read offline_access"
const REDIRECT_URI = "http://127.0.0.1:9/callback"

let clientId = ""
let issuer = ""
let person: Session

before(async () => {
  const registered = await den.request(null, "POST", "/api/auth/oauth2/register", {
    body: {
      client_name: "Issuer-checking client",
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: SCOPE,
    },
  })
  assert.equal(registered.status, 201, summary(registered))
  clientId = text(field(registered.body, "client_id"), "client id")

  const metadata = await den.request(null, "GET", "/.well-known/oauth-authorization-server")
  assert.equal(metadata.status, 200, summary(metadata))
  issuer = text(field(metadata.body, "issuer"), "issuer")

  person = await den.signUp("Workspace Member")
  const { orgId } = await den.createOrg(person, "Example workspace")
  const active = await den.request(person.token, "POST", "/api/auth/organization/set-active", { headers: { cookie: person.cookie }, body: { organizationId: orgId } })
  assert.equal(active.status, 200, summary(active))
})

/** The person reaches the consent screen and answers it; returns where their browser is sent. */
async function answerConsent(accept: boolean): Promise<{ reply: URL; state: string }> {
  const headers = { cookie: person.cookie }
  const state = randomBytes(8).toString("hex")
  const authorize = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: SCOPE,
    resource: DEN_MCP_OAUTH_RESOURCE,
    state,
    prompt: "consent",
    code_challenge: createHash("sha256").update(randomBytes(32).toString("base64url")).digest("base64url"),
    code_challenge_method: "S256",
  })
  const consentPage = await den.request(person.token, "GET", `/api/auth/oauth2/authorize?${authorize}`, { headers })
  const consentLocation = new URL(text(consentPage.headers.get("location"), `consent redirect (${summary(consentPage)})`))
  const answered = await den.request(person.token, "POST", "/api/auth/oauth2/consent", {
    headers,
    body: { accept, scope: SCOPE, oauth_query: consentLocation.search.slice(1) },
  })
  assert.equal(answered.status, 200, summary(answered))
  return { reply: new URL(text(field(answered.body, "url"), "reply to the client")), state }
}

test("approving sends the client a code, its state and this issuer", async () => {
  const { reply, state } = await answerConsent(true)
  assert.equal(`${reply.origin}${reply.pathname}`, REDIRECT_URI)
  assert.ok(reply.searchParams.get("code"))
  assert.equal(reply.searchParams.get("error"), null)
  assert.equal(reply.searchParams.get("state"), state)
  assert.equal(reply.searchParams.get("iss"), issuer)
})

test("declining sends the client access_denied, its state and this issuer, and no code", async () => {
  const { reply, state } = await answerConsent(false)
  assert.equal(`${reply.origin}${reply.pathname}`, REDIRECT_URI)
  assert.equal(reply.searchParams.get("code"), null)
  assert.equal(reply.searchParams.get("error"), "access_denied")
  assert.equal(reply.searchParams.get("state"), state)
  assert.equal(reply.searchParams.get("iss"), issuer)
})

for (const [scope, error] of [["unknown:scope", "invalid_scope"], [SCOPE, "login_required"]]) {
  test(`the ${error} callback to a registered URI carries the state and exact issuer`, async () => {
    const state = randomBytes(8).toString("hex")
    const query = new URLSearchParams({
      client_id: clientId, redirect_uri: REDIRECT_URI, response_type: "code", state, scope,
      resource: DEN_MCP_OAUTH_RESOURCE, prompt: "none", code_challenge_method: "S256",
      code_challenge: randomBytes(32).toString("base64url"),
    })
    const response = await den.request(null, "GET", `/api/auth/oauth2/authorize?${query}`, { headers: { accept: "application/json" } })
    assert.equal(response.status, 302)
    const reply = new URL(text(response.headers.get("location"), "error callback"))
    assert.equal(`${reply.origin}${reply.pathname}`, REDIRECT_URI)
    assert.equal(reply.searchParams.get("error"), error)
    assert.equal(reply.searchParams.has("code"), false)
    assert.equal(reply.searchParams.get("state"), state)
    assert.deepEqual(reply.searchParams.getAll("iss"), [issuer])
  })
}

test("both issuer documents advertise RFC 9207 on all aliases", async () => {
  for (const name of ["oauth-authorization-server", "openid-configuration"]) {
    for (const path of [`/.well-known/${name}`, `/api/auth/.well-known/${name}`, `/.well-known/${name}/api/auth`]) {
      const metadata = await den.request(null, "GET", path)
      assert.equal(metadata.status, 200, path)
      assert.equal(field(metadata.body, "issuer"), issuer, path)
      assert.equal(field(metadata.body, "authorization_response_iss_parameter_supported"), true, path)
    }
  }
})
