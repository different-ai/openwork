import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { after, before, test } from "node:test"
import { decodeJwt, exportJWK, generateKeyPair, SignJWT } from "jose"
import { bootDen, field, text, type Call, type Session } from "./harness.js"
import { pkcePair, startPersonalAgent, type PersonalAgent } from "./personal-agent.js"

const agent = await startPersonalAgent()
const proofAgent = await startPersonalAgent()
const browserAgent = await startPersonalAgent()
const formAgent = await startPersonalAgent()
const probeAgent = await startPersonalAgent()
const admitted = [agent, proofAgent, browserAgent, formAgent, probeAgent]
const ordinary = await startPersonalAgent()
const den = await bootDen({ env: { DEN_POPPY_CLIENT_IDS: admitted.map((client) => client.clientId).join(",") } })
after(async () => {
  await den.close()
  ordinary.close()
  for (const client of [...admitted].reverse()) client.close()
})
const { DEN_MCP_OAUTH_RESOURCE: resource } = await import("../../src/auth.js")
const tokenPath = "/api/auth/oauth2/token"
const form = { "content-type": "application/x-www-form-urlencoded" }
const read = "mcp:read"
const both = "mcp:read mcp:write"
let issuer: string
let person: Session

async function member(label = "Test") {
  const session = await den.signUp(`${label} Member`)
  const { orgId } = await den.createOrg(session, `${label} Organization`)
  const active = await den.request(session.token, "POST", "/api/auth/organization/set-active", { headers: { cookie: session.cookie }, body: { organizationId: orgId } })
  assert.equal(active.status, 200)
  return session
}

before(async () => {
  const metadata = await den.request(null, "GET", "/.well-known/oauth-authorization-server")
  issuer = text(field(metadata.body, "issuer"), "issuer")
  person = await member()
})

async function authCode(client: PersonalAgent, who: Session, input: Parameters<PersonalAgent["signIn"]>[2]) {
  const signed = await client.signIn(den, who, input)
  const code = text(signed.reply?.searchParams.get("code"), "authorization code")
  return { grant_type: "authorization_code", code, code_verifier: signed.verifier, redirect_uri: client.redirectUri }
}

async function tokenRequest(client: PersonalAgent, params: Record<string, string>, dpop?: string, assertion?: string) {
  if (!dpop) return client.post(den, tokenPath, issuer, params, assertion)
  const body = new URLSearchParams({ ...params, client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer", client_assertion: assertion ?? await client.assertion(issuer) })
  return den.request(null, "POST", tokenPath, { headers: { ...form, dpop }, rawBody: body.toString() })
}

function token(call: Call, name: string) {
  assert.equal(call.status, 200, String(field(call.body, "error") ?? call.status))
  return text(field(call.body, name), name)
}

const refresh = (call: Call) => ({ grant_type: "refresh_token", refresh_token: token(call, "refresh_token") })

async function proofSigner() {
  const { publicKey, privateKey } = await generateKeyPair("ES256")
  const jwk = await exportJWK(publicKey)
  const htu = new URL(tokenPath, resource).href
  return () => new SignJWT({ htm: "POST", htu }).setProtectedHeader({ typ: "dpop+jwt", alg: "ES256", jwk }).setIssuedAt().setJti(randomUUID()).sign(privateKey)
}

function bearer(call: Call, scope: string) {
  assert.equal(token(call, "token_type"), "Bearer")
  assert.equal(token(call, "scope"), scope)
  const access = token(call, "access_token")
  const jwt = decodeJwt(access)
  assert.deepEqual([jwt.aud].flat(), [resource])
  assert.equal(jwt.scope, scope)
  assert.equal(jwt.cnf, undefined)
  return access
}

async function readOrganization(access: string) {
  const result = await den.callMcpTool(access, "execute_capability", { name: "getOrg" })
  assert.equal(result.status, 200)
  assert.equal(result.rpcError, null)
  assert.equal(result.isError, false, result.text)
  assert.ok(text(field(result.body, "organization", "id"), "organization id"))
}

test("the agent resource receives a Bearer token while the proof still binds refresh", async () => {
  const agent = proofAgent
  const sign = await proofSigner()
  const code = await authCode(agent, person, { scope: read })
  const issued = await tokenRequest(agent, code, await sign())
  await readOrganization(bearer(issued, read))
  const unsigned = await tokenRequest(agent, refresh(issued))
  assert.equal(unsigned.status, 400)
  assert.equal(field(unsigned.body, "error"), "invalid_dpop_proof")
  const next = await tokenRequest(agent, refresh(issued), await sign())
  await readOrganization(bearer(next, read))
  const otherKey = await proofSigner()
  const wrongKey = await tokenRequest(agent, refresh(next), await otherKey())
  assert.equal(wrongKey.status, 400)
  assert.equal(field(wrongKey.body, "error"), "invalid_dpop_proof")
})

test("narrowing the access token does not narrow the replacement refresh grant", async () => {
  const code = await authCode(agent, person, { scope: both })
  const issued = await tokenRequest(agent, { ...code, resource })
  bearer(issued, both)
  const narrowed = await tokenRequest(agent, { ...refresh(issued), scope: read })
  bearer(narrowed, read)
  const restored = await tokenRequest(agent, { ...refresh(narrowed), resource })
  bearer(restored, both)
})

test("a subset consent bounds code exchange, refresh and MCP operations", async () => {
  const code = await authCode(agent, person, { scope: both + " offline_access", approve: read })
  const issued = await tokenRequest(agent, { ...code, client_id: agent.clientId })
  const access = bearer(issued, read)
  await readOrganization(access)
  for (const path of ["/mcp", "/mcp/admin"]) {
    const denied = await den.request(access, "POST", path, { headers: { accept: "application/json, text/event-stream" }, body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} } })
    assert.equal(denied.status, 401, path)
  }
  const write = await den.callMcpTool(access, "execute_capability", { name: "notifyMe", body: { message: "Example notification" } })
  assert.equal(write.isError, true)
  assert.deepEqual(write.body, { error: "insufficient_mcp_scope", requiredScope: "mcp:write" })
  const broaden = await tokenRequest(agent, { ...refresh(issued), scope: both })
  assert.equal(broaden.status, 400)
  assert.equal(field(broaden.body, "error"), "invalid_scope")
  const next = await tokenRequest(agent, refresh(issued))
  bearer(next, read)
  assert.ok(token(issued, "refresh_token") !== token(next, "refresh_token"))
  bearer(await tokenRequest(agent, { ...refresh(next), resource }), read)
})

test("an unrequested scope is refused; choosing no scopes declines", async () => {
  const beyond = await agent.signIn(den, person, { scope: read, approve: both })
  assert.equal(beyond.answered?.status, 400)
  assert.equal(field(beyond.answered?.body, "error"), "invalid_request")
  assert.equal(beyond.reply, null)
  const empty = await agent.signIn(den, person, { scope: both, approve: "" })
  assert.equal(empty.reply?.searchParams.get("error"), "access_denied")
  assert.equal(empty.reply?.searchParams.get("code"), null)
  assert.equal(empty.reply?.searchParams.get("iss"), issuer)
  assert.equal(empty.reply?.searchParams.get("state"), empty.state)
})

test("a member can refresh an agent grant after signing out of the web app", async () => {
  const agent = browserAgent
  const browser = await member("Signing Out")
  const issued = await tokenRequest(agent, await authCode(agent, browser, { scope: read }))
  bearer(issued, read)
  const signedOut = await den.request(null, "POST", "/api/auth/sign-out", { headers: { cookie: browser.cookie }, body: {} })
  assert.equal(signedOut.status, 200)
  const session = await den.request(null, "GET", "/api/auth/get-session", { headers: { cookie: browser.cookie } })
  assert.equal(session.body, null)
  const renewed = await tokenRequest(agent, refresh(issued))
  await readOrganization(bearer(renewed, read))
  token(renewed, "refresh_token")
})

test("a non-admitted URL client still needs offline_access for refresh and receives DPoP when offered", async () => {
  const sign = await proofSigner()
  const code = await authCode(ordinary, person, { scope: read, resource })
  const issued = await tokenRequest(ordinary, { ...code, resource }, await sign())
  assert.equal(token(issued, "token_type"), "DPoP")
  assert.ok(decodeJwt(token(issued, "access_token")).cnf)
  assert.equal(field(issued.body, "refresh_token"), undefined)
})

const authorizePath = "/api/auth/oauth2/authorize"
function authorization(clientId: string, redirectUri: string, challenge = pkcePair().challenge) {
  return new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: "code", scope: read,
    code_challenge: challenge, code_challenge_method: "S256", state: randomUUID(), prompt: "consent" })
}
function authorize(params: URLSearchParams, method: "GET" | "POST") {
  const cookie = person.cookie
  return method === "GET" ? den.request(person.token, method, `${authorizePath}?${params}`, { headers: { cookie } })
    : den.request(person.token, method, authorizePath, { headers: { cookie, ...form }, rawBody: params.toString() })
}
function destination(call: Call) {
  return new URL(text(call.headers.get("location") ?? field(call.body, "url"), `redirect (${call.status} ${field(call.body, "error") ?? ""} ${field(call.body, "error_description") ?? ""})`))
}

test("authorization requires explicit, known scopes and only redirects errors to a trusted URI", async () => {
  const agent = formAgent
  for (const method of ["GET", "POST"] as const) {
    for (const scope of [null, "", "  ", "not-an-agent-scope", "mcp:read openid"]) {
      const params = authorization(agent.clientId, agent.redirectUri)
      if (scope === null) params.delete("scope")
      else params.set("scope", scope)
      const redirect = destination(await authorize(params, method))
      assert.equal(redirect.origin + redirect.pathname, agent.redirectUri)
      assert.equal(redirect.searchParams.get("error"), "invalid_scope")
      assert.equal(redirect.searchParams.get("iss"), issuer)
      assert.equal(redirect.searchParams.get("state"), params.get("state"))
      assert.equal(redirect.searchParams.get("code"), null)
    }
    const params = authorization(agent.clientId, "https://other.example/return")
    params.delete("scope")
    const redirect = destination(await authorize(params, method))
    assert.notEqual(redirect.origin, "https://other.example")
    assert.equal(redirect.searchParams.get("code"), null)
  }
})

test("a form authorization and its signed continuations preserve a resource-less request", async () => {
  const agent = formAgent
  const { verifier, challenge } = pkcePair()
  const params = authorization(agent.clientId, agent.redirectUri, challenge)
  const started = destination(await authorize(params, "POST"))
  assert.equal(started.searchParams.has("resource"), false)
  const headers = { cookie: person.cookie }
  const continued = await den.request(person.token, "POST", "/api/auth/oauth2/continue", { headers, body: { postLogin: true, oauth_query: started.search.slice(1) } })
  const consent = destination(continued)
  assert.equal(consent.searchParams.has("resource"), false)
  const answered = await den.request(person.token, "POST", "/api/auth/oauth2/consent", { headers, body: { accept: true, scope: read, oauth_query: consent.search.slice(1) } })
  const code = text(destination(answered).searchParams.get("code"), "code from POST")
  const issued = await tokenRequest(agent, { client_id: agent.clientId, grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: agent.redirectUri })
  bearer(issued, read)
})

test("resource validation rejects missing ordinary targets and all unknown, empty or repeated targets", async () => {
  const loopback = "http://127.0.0.1:9/return"
  const registration = await den.request(null, "POST", "/api/auth/oauth2/register", { body: {
    client_name: "Example Client", redirect_uris: [loopback], token_endpoint_auth_method: "none", scope: read,
  } })
  assert.equal(registration.status, 201)
  const dcrId = text(field(registration.body, "client_id"), "registered client")
  for (const [id, uri] of [[dcrId, loopback], [ordinary.clientId, ordinary.redirectUri], [agent.clientId, agent.redirectUri]] as const) {
    const bad = [[""], ["https://other.example/mcp"], [resource, resource]]
    for (const targets of [...(id !== agent.clientId ? [[]] : []), ...bad]) {
      for (const method of ["GET", "POST"] as const) {
        const params = authorization(id, uri)
        for (const target of targets) params.append("resource", target)
        const result = await authorize(params, method)
        assert.equal(result.status, 400)
        assert.equal(field(result.body, "error"), "invalid_target")
      }
    }
    for (const targets of bad) {
      for (const grant_type of ["authorization_code", "refresh_token"]) {
        const params = new URLSearchParams({ client_id: id, grant_type })
        for (const target of targets) params.append("resource", target)
        const result = await den.request(null, "POST", tokenPath, { headers: form, rawBody: params.toString() })
        assert.equal(result.status, 400)
        assert.equal(field(result.body, "error"), "invalid_target")
        assert.equal(result.headers.get("cache-control"), "no-store")
      }
    }
  }
})

test("refresh distinguishes invalid grants from invalid client assertions", async () => {
  const client = probeAgent
  const sign = await proofSigner()
  const params = (refresh_token: string) => ({ client_id: client.clientId, grant_type: "refresh_token", refresh_token })
  const assertRefusal = (call: Call, expected: string) => {
    assert.equal(field(call.body, "error"), expected)
    if (expected === "invalid_client") assert.ok(call.status === 400 || call.status === 401)
    else assert.equal(call.status, 400)
    if (expected === "invalid_grant") assert.equal(call.headers.get("cache-control"), "no-store")
  }
  const minted = async () => token(await tokenRequest(client, { ...await authCode(client, person, { scope: read }), client_id: client.clientId }), "refresh_token")
  const expired = await minted()
  const { OAuthRefreshTokenTable } = await import("@openwork-ee/den-db/schema")
  const { eq } = await import("@openwork-ee/den-db/drizzle")
  const { db } = await import("../../src/db.js")
  await db.update(OAuthRefreshTokenTable).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(OAuthRefreshTokenTable.clientId, client.clientId))
  const revoked = await minted()
  const revokedResponse = await client.post(den, "/api/auth/oauth2/revoke", issuer, { token: revoked, token_type_hint: "refresh_token" })
  assert.equal(revokedResponse.status, 200)
  const other = await tokenRequest(ordinary, { ...await authCode(ordinary, person, { scope: read + " offline_access", resource }), client_id: ordinary.clientId, resource })
  const unprefixed = `rt_${randomUUID()}`
  for (const value of [unprefixed, "ow_mcp_rt_", `ow_mcp_rt_${randomUUID()}`, expired, token(other, "refresh_token"), revoked]) {
    assertRefusal(await tokenRequest(client, params(value), await sign()), "invalid_grant")
  }
  const assertion = await client.assertion(issuer)
  const [header, payload] = assertion.split(".")
  const otherSignature = (await ordinary.assertion(issuer)).split(".")[2]
  for (const invalid of [`${header}.${payload}.${otherSignature}`, await client.assertion(issuer, { claims: { exp: 1 } }), await client.assertion("https://other.example")]) {
    assertRefusal(await tokenRequest(client, params(unprefixed), await sign(), invalid), "invalid_client")
    assertRefusal(await tokenRequest(client, params(expired), await sign(), invalid), "invalid_client")
  }
  assertRefusal(await tokenRequest(client, { ...params(unprefixed), client_id: ordinary.clientId }, await sign()), "invalid_client")
  const legacy = await tokenRequest(ordinary, { ...params(unprefixed), client_id: ordinary.clientId, resource }, await sign())
  assertRefusal(legacy, "invalid_token")
})

test("the public consent profile reports exact admission only", async () => {
  for (const [id, expected] of [[agent.clientId, true], [ordinary.clientId, false], [null, false]] as const) {
    const result = await den.request(null, "GET", `/v1/oauth/consent-profile${id ? `?client_id=${encodeURIComponent(id)}` : ""}`)
    assert.equal(result.status, 200)
    assert.deepEqual(result.body, { partialScopes: expected })
  }
})
