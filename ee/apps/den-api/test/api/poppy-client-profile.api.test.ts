import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { bootDen, field, text, type Call, type Session } from "./harness.js"
import { startPersonalAgent, pkcePair, type PersonalAgent } from "./personal-agent.js"

const agent = await startPersonalAgent({ metadata: { extension_example: "ignored", logo_uri: "https://images.example/logo" } })
const ordinary = await startPersonalAgent()
const revalidating = await startPersonalAgent()
const loopback = await startPersonalAgent({ metadata: { redirect_uris: ["http://127.0.0.1:9/reply"] } })
const cached = await startPersonalAgent({ metadata: { logo_uri: "http://images.example/logo" }, metadataCacheControl: "max-age=120" })
const { keys } = await (await fetch(agent.jwksUri)).json()
const invalidDocuments: [string, Record<string, unknown>][] = [
  ["missing name", { client_name: undefined }], ["blank name", { client_name: " " }],
  ["public method", { token_endpoint_auth_method: "none", jwks_uri: undefined }],
  ["missing method", { token_endpoint_auth_method: undefined, jwks_uri: undefined }],
  ["missing keys", { jwks_uri: undefined }], ["inline keys", { jwks_uri: undefined, jwks: { keys } }],
  ["both key sources", { jwks: { keys } }], ["other key host", { jwks_uri: "https://keys.example/jwks" }],
  ["insecure key URL", { jwks_uri: "http://keys.example/jwks" }], ["key URL credentials", { jwks_uri: "https://u@keys.example/jwks" }],
  ["key URL fragment", { jwks_uri: "https://keys.example/jwks#" }], ["empty callbacks", { redirect_uris: [] }],
  ["other callback host", { redirect_uris: ["https://other.example/reply"] }], ["named localhost callback", { redirect_uris: ["http://localhost:9/reply"] }],
  ["callback fragment", { redirect_uris: ["http://127.0.0.1/reply#"] }], ["callback credentials", { redirect_uris: ["http://u@127.0.0.1/reply"] }],
  ["HTTP logo", { logo_uri: "http://images.example/logo" }],
]
const originFor = (index: number) => `https://profile-${index}.example`
const den = await bootDen({ env: { DEN_POPPY_CLIENT_IDS: [agent.clientId, revalidating.clientId, loopback.clientId, cached.clientId,
  ...invalidDocuments.map((_, index) => `${originFor(index)}/agent.json`)].join(",") } })
after(async () => { cached.close(); loopback.close(); revalidating.close(); ordinary.close(); agent.close(); await den.close() })

const { DEN_MCP_OAUTH_RESOURCE: resource } = await import("../../src/auth.js")
const scope = "mcp:read offline_access"
const token = "/api/auth/oauth2/token"
const revoke = "/api/auth/oauth2/revoke"
const introspect = "/api/auth/oauth2/introspect"
let person: Session
let issuer: string
let tokenEndpoint: string

before(async () => {
  person = await den.signUp("Example Member")
  const { orgId } = await den.createOrg(person, "Example workspace")
  const active = await den.request(person.token, "POST", "/api/auth/organization/set-active", { headers: { cookie: person.cookie }, body: { organizationId: orgId } })
  assert.equal(active.status, 200)
  const metadata = await den.request(null, "GET", "/.well-known/oauth-authorization-server")
  issuer = text(field(metadata.body, "issuer"), "issuer")
  tokenEndpoint = text(field(metadata.body, "token_endpoint"), "token endpoint")
})

function assertInvalidClient(call: Call) {
  assert.ok(call.status === 400 || call.status === 401, `status ${call.status}; error ${field(call.body, "error")}`)
  assert.equal(field(call.body, "error"), "invalid_client")
}

async function codeGrant(client: PersonalAgent) {
  const signIn = await client.signIn(den, person, { scope, resource })
  const code = signIn.reply?.searchParams.get("code")
  assert.ok(code, `expected code; start ${signIn.started.status}; answer ${signIn.answered?.status}`)
  return { grant_type: "authorization_code", code, code_verifier: signIn.verifier, redirect_uri: client.redirectUri, resource }
}

function authorize(client: PersonalAgent, uri = client.redirectUri) {
  const params = new URLSearchParams({ client_id: client.clientId, redirect_uri: uri, response_type: "code", scope, resource,
    prompt: "none", code_challenge_method: "S256", code_challenge: pkcePair().challenge })
  return den.request(null, "GET", `/api/auth/oauth2/authorize?${params}`)
}

for (const algorithm of ["ES256", "PS384"] as const) {
  test(`an admitted client exchanges its code with ${algorithm} and a full five-minute assertion`, async () => {
    const grant = await codeGrant(agent)
    const iat = Math.floor(Date.now() / 1000)
    const assertion = await agent.assertion(issuer, { algorithm, claims: { iat, exp: iat + 300 } })
    const exchanged = await agent.post(den, token, issuer, grant, assertion)
    assert.equal(exchanged.status, 200, String(field(exchanged.body, "error")))
    assert.ok(field(exchanged.body, "access_token"))
    const refresh = text(field(exchanged.body, "refresh_token"), "refresh token")
    if (algorithm === "ES256") {
      assertInvalidClient(await agent.post(den, token, issuer, { grant_type: "refresh_token", refresh_token: refresh, resource }, assertion))
    } else {
      const params = { token: refresh, token_type_hint: "refresh_token" }
      const signed = await agent.assertion(issuer, { algorithm })
      assert.equal((await agent.post(den, revoke, issuer, params, signed)).status, 200)
      assertInvalidClient(await agent.post(den, revoke, issuer, params, signed))
    }
  })
}

test("assertion-only token requests must have a single exact issuer audience, iat and a lifetime of at most five minutes", async () => {
  const grant = await codeGrant(agent)
  const now = Math.floor(Date.now() / 1000)
  for (const claims of [{ aud: tokenEndpoint }, { aud: [issuer] }, { aud: [issuer, tokenEndpoint] }, { aud: "https://other.example" },
    { iat: undefined }, { iat: now - 200, exp: now + 101 }]) {
    assertInvalidClient(await agent.post(den, token, issuer, grant, await agent.assertion(issuer, { claims })))
  }
  assert.equal((await agent.post(den, token, issuer, grant)).status, 200)
})

test("issuer, subject and body ID must identify one admitted client and the credential must have the bearer assertion type", async () => {
  const params = { token: "unknown" }
  for (const claims of [{ iss: agent.clientId, sub: ordinary.clientId }, { iss: ordinary.clientId, sub: agent.clientId }, { sub: undefined }, { iss: undefined }]) {
    assertInvalidClient(await agent.post(den, introspect, issuer, params, await agent.assertion(issuer, { claims })))
  }
  assertInvalidClient(await ordinary.post(den, introspect, issuer, { ...params, client_id: agent.clientId }))
  assertInvalidClient(await den.request(null, "POST", introspect, {
    headers: { "content-type": "application/x-www-form-urlencoded" },
    rawBody: new URLSearchParams({ ...params, client_assertion: await agent.assertion(issuer), client_assertion_type: "other" }).toString(),
  }))
})

test("form credential parameters are single-valued regardless of order or empty values", async () => {
  const assertionType = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"
  const admitted = await agent.assertion(issuer)
  const other = await ordinary.assertion(issuer)
  const cases: [string, string[]][] = [
    ["client_assertion", [admitted, other]], ["client_assertion", [other, admitted]],
    ["client_id", [ordinary.clientId, agent.clientId]], ["client_id", [agent.clientId, ordinary.clientId]],
    ["client_assertion", [admitted, ""]], ["client_assertion", ["", admitted]],
    ["client_assertion_type", [assertionType, assertionType]],
  ]
  for (const [key, values] of cases) {
    const form = new URLSearchParams({ token: "unknown", client_assertion: key === "client_id" ? other : admitted, client_assertion_type: assertionType })
    form.delete(key)
    for (const value of values) form.append(key, value)
    const response = await den.request(null, "POST", introspect, { headers: { "content-type": "application/x-www-form-urlencoded" }, rawBody: form.toString() })
    assert.equal(response.status, 400, key)
    assert.equal(field(response.body, "error"), "invalid_request", key)
  }
})

test("Basic is not admitted client authentication even with a separate body assertion", async () => {
  const basic = Buffer.from(`${encodeURIComponent(agent.clientId)}:test-only`).toString("base64")
  const form = new URLSearchParams({ token: "unknown", client_assertion: await ordinary.assertion(issuer), client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer" })
  assertInvalidClient(await den.request(null, "POST", introspect, {
    headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" }, rawBody: form.toString(),
  }))
})

test("credential endpoints reject JSON bodies before authentication", async () => {
  for (const path of [token, revoke, introspect]) {
    const response = await den.request(null, "POST", path, { body: { client_id: [agent.clientId], grant_type: "refresh_token", token: "unknown" } })
    assert.equal(response.status, 415, path)
  }
})

test("revocation and introspection also require the issuer audience", async () => {
  for (const path of [revoke, introspect]) {
    assertInvalidClient(await agent.post(den, path, issuer, { token: "unknown" }, await agent.assertion(issuer, { claims: { aud: `${issuer}/oauth2/${path.split("/").at(-1)}` } })))
  }
})

test("an admitted client ID alone or with a client secret is not client authentication", async () => {
  const grant = await codeGrant(agent)
  for (const [path, params] of [[token, grant], [revoke, { token: "unknown" }]] as const) {
    for (const secret of [undefined, "test-only"]) {
      assertInvalidClient(await agent.post(den, path, issuer, { ...params, client_id: agent.clientId, ...(secret ? { client_secret: secret } : {}) }, null))
    }
    const basic = Buffer.from(`${encodeURIComponent(agent.clientId)}:test-only`).toString("base64")
    assertInvalidClient(await den.request(null, "POST", path, {
      headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
      rawBody: new URLSearchParams(params).toString(),
    }))
  }
})

test("a non-admitted URL client retains endpoint audience authentication", async () => {
  const grant = await codeGrant(ordinary)
  const exchanged = await ordinary.post(den, token, issuer, grant, await ordinary.assertion(issuer, { claims: { aud: tokenEndpoint } }))
  assert.equal(exchanged.status, 200, String(field(exchanged.body, "error")))
  assert.ok(field(exchanged.body, "refresh_token"))
})

test("a non-admitted URL client retains Den's localhost callback matching", async () => {
  ordinary.republish({ redirect_uris: ["http://localhost:9/reply"] })
  const response = await authorize(ordinary, "http://localhost:8123/sub/../reply")
  const redirect = new URL(text(response.headers.get("location"), "localhost callback"))
  assert.equal(redirect.origin, "http://localhost:8123")
  assert.equal(redirect.searchParams.get("error"), "login_required")
})

test("an invalid admitted client is refused even when discovery returns a fresh cached row", async () => {
  assertInvalidClient(await authorize(cached))
  assertInvalidClient(await authorize(cached))
  assert.equal(cached.fetched.filter((url) => url === cached.clientId).length, 1)
})

test("revalidation checks the new redirect set and rejects a removed name instead of trusting the previous row", async () => {
  const first = await authorize(revalidating)
  assert.equal(new URL(text(first.headers.get("location"), "validated redirect")).origin, revalidating.origin)
  revalidating.republish({ redirect_uris: [revalidating.redirectUri, "https://other.example/callback"] })
  assertInvalidClient(await authorize(revalidating))
  revalidating.republish({ redirect_uris: [revalidating.redirectUri] })
  const restored = await authorize(revalidating)
  assert.equal(new URL(text(restored.headers.get("location"), "restored redirect")).origin, revalidating.origin)
  const before = revalidating.fetched.filter((url) => url === revalidating.clientId).length
  revalidating.republish({ client_name: undefined })
  assertInvalidClient(await authorize(revalidating))
  assert.ok(revalidating.fetched.filter((url) => url === revalidating.clientId).length > before)
})

test("an admitted loopback callback allows a varying port but not a differently spelled path", async () => {
  const match = await authorize(loopback, "http://127.0.0.1:8123/reply")
  assert.equal(new URL(text(match.headers.get("location"), "loopback response")).origin, "http://127.0.0.1:8123")
  const mismatch = await authorize(loopback, "http://127.0.0.1:8123/sub/../reply")
  assert.notEqual(new URL(text(mismatch.headers.get("location"), "issuer error page")).origin, "http://127.0.0.1:8123")
})

for (const [index, [name, metadata]] of invalidDocuments.entries()) {
  test(`client discovery refuses ${name} with invalid_client`, async () => {
    const client = await startPersonalAgent({ origin: originFor(index), metadata })
    try {
      assertInvalidClient(await authorize(client))
    } finally {
      client.close()
    }
  })
}
