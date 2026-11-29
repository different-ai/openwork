/**
 * LiteLLM with company SSO sign-in: a proxy that accepts sign-in tokens from
 * the organization's own OpenID Connect identity provider (Okta, Auth0, ...).
 * An admin stores the issuer, an OIDC web app and one API scope; each person
 * signs in, first without a screen (prompt=none), then interactively when the
 * identity provider asks for it.
 *
 * The identity provider is a stand-in served by this file over HTTP, so these
 * tests prove what OpenWork requests, stores and returns, not that a real
 * identity provider or LiteLLM proxy accepts it.
 */
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { bootDen, field, list, startFakeHttpServer, strings, summary, text, type Call, type Member } from "./harness.js"

const CLIENT = "0oa-fixture-client"
const CLIENT_SECRET = "oidc-client-secret-fixture"
const API_SCOPE = "litellm.access"
const REFRESH_TOKEN = "oidc-refresh-token-fixture"
const LITELLM_ADMIN_KEY = "sk-litellm-admin-fixture"

const signing = await generateKeyPair("RS256")
const jwk = { ...(await exportJWK(signing.publicKey)), kid: "fixture-key", alg: "RS256", use: "sig" }
const tokenRequests: URLSearchParams[] = []
/** What the stand-in answers at the token endpoint; each test sets what it needs. */
const idp = {
  nonce: "",
  accessIssuer: "",
  scope: API_SCOPE,
  refreshToken: REFRESH_TOKEN as string | undefined,
}
/** An access token JWT as an authorization server would issue it. Den reads `iss`; LiteLLM verifies the signature. */
function accessToken(iss: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${part({ alg: "RS256", typ: "JWT", kid: "fixture-key" })}.${part({ iss, aud: "api://default", sub: "person-subject", scp: [API_SCOPE], uid: "person-uid" })}.signature-fixture`
}

const server = await startFakeHttpServer(async (request, body, response) => {
  const path = (request.url ?? "/").split("?")[0]
  const json = (status: number, value: unknown) => {
    response.statusCode = status
    response.setHeader("content-type", "application/json")
    response.end(JSON.stringify(value))
  }
  if (path === "/oauth2/default/.well-known/openid-configuration") {
    return json(200, { issuer: ISSUER, authorization_endpoint: `${ISSUER}/v1/authorize`, token_endpoint: `${ISSUER}/v1/token`, jwks_uri: `${ISSUER}/v1/keys`,
      response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] })
  }
  // Discovery that names a different issuer than the URL it was read from.
  if (path === "/mismatch/.well-known/openid-configuration") {
    return json(200, { issuer: `${ISSUER}/other`, authorization_endpoint: `${ISSUER}/v1/authorize`, token_endpoint: `${ISSUER}/v1/token`, jwks_uri: `${ISSUER}/v1/keys` })
  }
  if (path === "/oauth2/default/v1/keys") return json(200, { keys: [jwk] })
  if (path === "/oauth2/default/v1/token") {
    const params = new URLSearchParams(body)
    tokenRequests.push(params)
    const idToken = await new SignJWT({ nonce: idp.nonce, preferred_username: "person@example.test" })
      .setProtectedHeader({ alg: "RS256", kid: "fixture-key" }).setIssuer(ISSUER).setAudience(CLIENT)
      .setSubject("person-subject").setIssuedAt().setExpirationTime("5m").sign(signing.privateKey)
    return json(200, { token_type: "Bearer", expires_in: 3600, access_token: accessToken(idp.accessIssuer || ISSUER), id_token: idToken, scope: `openid profile offline_access ${idp.scope}`,
      ...(idp.refreshToken ? { refresh_token: idp.refreshToken } : {}) })
  }
  // The proxy the connect check probes; it only matters that sign-in is not blocked by it.
  if (path === "/v1/models") return json(200, { data: [{ id: "gpt-fixture" }, { id: "claude-fixture" }] })
  return json(404, { error: "not_found" })
})
const ISSUER = `${server.url}/oauth2/default`
const ACCESS_TOKEN = accessToken(ISSUER)

const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input)
  if (url === "https://models.openworklabs.com/api.json") return Response.json({})
  return realFetch(input, init)
}

const den = await bootDen({ env: {
  GATEWAY_ENABLED: "true", GATEWAY_PROXY_BASE_URL: "http://127.0.0.1:8791", GATEWAY_PUBLIC_BASE_URL: "http://127.0.0.1:8791",
  GATEWAY_EGRESS_ALLOWED_ORIGINS: server.url,
} })
after(async () => { globalThis.fetch = realFetch; await server.close(); await den.close() })

/** Everything Den answered, to prove no token or client secret is ever returned. */
const answered: string[] = []
function keep(call: Call): Call {
  answered.push(`${call.text}\n${[...call.headers].join("\n")}`)
  return call
}

const workspace = await den.createOrg(await den.signUp("Company Owner"), "Company SSO workspace")
const owner = (...args: Parameters<ReturnType<typeof den.as>>) => den.as(workspace.owner, workspace.orgId)(...args).then(keep)
const person = await den.newMember(workspace.owner, workspace.orgId, "Company Person")
const asPerson = (...args: Parameters<ReturnType<typeof den.as>>) => den.as(person, workspace.orgId)(...args).then(keep)

async function setFlag(enabled: boolean) {
  const changed = await den.setFeature(workspace.orgId, "ssoModelSignIn", enabled)
  assert.ok(changed.status >= 200 && changed.status < 300, summary(changed))
}

function oidcProvider(overrides: Record<string, unknown> = {}) {
  return { name: "LiteLLM (company sign-in)", baseUrl: server.url, mode: "oidc", oidcIssuer: ISSUER, oauthClientId: CLIENT, oauthClientSecret: CLIENT_SECRET,
    oidcScope: API_SCOPE, modelIds: ["gpt-fixture", "claude-fixture", "openai/*"], allMembers: true, ...overrides }
}

/** The browser half of Connect, as the Den web connect page drives it with the person's session cookie. */
function browser(member: Member, path: string) {
  return den.request(null, "GET", path, { headers: { cookie: member.cookie, accept: "application/json" } }).then(keep)
}

async function startConnect(member: Member, providerId: string) {
  const started = keep(await den.as(member, workspace.orgId)("GET", `/v1/inference-providers/${providerId}/oauth/start`, undefined, { accept: "application/json" }))
  assert.equal(started.status, 200, summary(started))
  return text(new URL(text(field(started.body, "authUrl"), "connect page URL")).searchParams.get("attempt"), "attempt")
}

/** The silent authorize URL Den sends the browser to. */
async function authorizeUrl(member: Member, providerId: string) {
  const attempt = await startConnect(member, providerId)
  const start = await browser(member, `/v1/inference-providers/oauth/browser-start?attempt=${encodeURIComponent(attempt)}`)
  assert.equal(start.status, 200, summary(start))
  return new URL(text(field(start.body, "authUrl"), "authorize URL"))
}

function callback(member: Member, query: Record<string, string>) {
  return browser(member, `/v1/inference-providers/oauth/callback?${new URLSearchParams(query)}`)
}

/** Already signed in to the identity provider: the silent attempt comes back with a code. */
async function silentSignIn(member: Member, providerId: string) {
  const authorize = await authorizeUrl(member, providerId)
  idp.nonce = text(authorize.searchParams.get("nonce"), "nonce")
  const done = await callback(member, { code: "fixture-code", state: text(authorize.searchParams.get("state"), "state") })
  return { authorize, callback: done }
}

async function usable(member: Member, providerId: string) {
  const listed = keep(await den.as(member, workspace.orgId)("GET", "/v1/inference-providers"))
  assert.equal(listed.status, 200, summary(listed))
  return list(field(listed.body, "inferenceProviders")).find((provider) => provider.id === providerId)
}

let providerId = ""

test("with the feature off, company sign-in cannot be set up", async () => {
  const refused = await owner("POST", "/v1/inference-providers/litellm", oidcProvider())
  assert.equal(refused.status, 403, summary(refused))
  assert.equal(field(refused.body, "error"), "feature_disabled")
})

test("an admin adds the provider with an issuer, an OIDC app, one API scope and a model list", async () => {
  await setFlag(true)
  const invalid: Array<[Record<string, unknown>, string]> = [
    [{ oidcIssuer: "not a url" }, "invalid_issuer"],
    [{ oidcIssuer: "http://idp.example.test/oauth2/default" }, "invalid_issuer"],
    [{ oidcIssuer: `${ISSUER}?tenant=1` }, "invalid_issuer"],
    [{ oidcIssuer: `${server.url}/mismatch` }, "oidc_issuer_invalid"],
    [{ oidcIssuer: `${server.url}/missing` }, "oidc_issuer_invalid"],
    [{ oidcScope: "openid" }, "invalid_scope"],
    [{ oidcScope: "litellm offline_access" }, "invalid_scope"],
    [{ oidcScope: "\"quoted\"" }, "invalid_scope"],
    [{ modelIds: ["openai/*"] }, "model_required"],
  ]
  for (const [overrides, error] of invalid) {
    const refused = await owner("POST", "/v1/inference-providers/litellm", oidcProvider(overrides))
    assert.equal(refused.status, 400, `${JSON.stringify(overrides)}: ${summary(refused)}`)
    assert.equal(field(refused.body, "error"), error, summary(refused))
  }
  for (const missing of ["oidcIssuer", "oauthClientId", "oauthClientSecret", "oidcScope", "modelIds"]) {
    const refused = await owner("POST", "/v1/inference-providers/litellm", oidcProvider({ [missing]: undefined }))
    assert.equal(refused.status, 400, `${missing}: ${summary(refused)}`)
  }

  const created = await owner("POST", "/v1/inference-providers/litellm", oidcProvider())
  assert.equal(created.status, 201, summary(created))
  const provider = field(created.body, "inferenceProvider")
  providerId = text(field(provider, "id"), "provider id")
  assert.equal(field(provider, "credentialMode"), "member")
  const status = field(provider, "litellm")
  assert.equal(field(status, "mode"), "member")
  assert.equal(field(status, "keySource"), "oidc")
  assert.equal(field(status, "oidcIssuer"), ISSUER)
  assert.equal(field(status, "oidcScope"), API_SCOPE)
  assert.equal(field(status, "hasSyncKey"), false)
  assert.equal(field(status, "spendTracking"), false)
  const sets = list(field(provider, "credentialSets"))
  assert.equal(sets.length, 1)
  assert.equal(sets[0]?.configured, true)
  assert.equal(sets[0]?.oauthClientId, CLIENT)
  assert.equal(sets[0]?.hasOauthClientSecret, true)
  assert.deepEqual(list(field(provider, "modelGroups")).map((group) => strings(group.modelIds).sort()), [["claude-fixture", "gpt-fixture"]])
})

test("there is no LiteLLM key to sync with or to paste", async () => {
  const sync = await owner("POST", `/v1/inference-providers/${providerId}/litellm/sync`)
  assert.equal(sync.status, 409, summary(sync))
  const key = await owner("PATCH", `/v1/inference-providers/${providerId}/litellm`, { apiKey: LITELLM_ADMIN_KEY })
  assert.equal(key.status, 409, summary(key))
  assert.equal(field(key.body, "error"), "litellm_company_sign_in")
  const pasted = await asPerson("PUT", `/v1/inference-providers/${providerId}/litellm/member-key`, { apiKey: "sk-person-fixture" })
  assert.equal(pasted.status, 409, summary(pasted))
  assert.equal(field(pasted.body, "error"), "litellm_company_sign_in")
  const entraSettings = await owner("PATCH", `/v1/inference-providers/${providerId}/litellm`, { oauthScope: "api://x/access" })
  assert.equal(entraSettings.status, 409, summary(entraSettings))
  assert.equal(field(entraSettings.body, "error"), "litellm_not_entra")
})

test("a person who must sign in is sent from the silent attempt to the identity provider's page, then gets the models", async () => {
  const before = await usable(person, providerId)
  assert.equal(before?.credentialStatus, "member_auth_required")
  assert.equal(list(list(before?.authorizationRequests)[0]?.models).length, 2)

  const attempt = await startConnect(person, providerId)
  const status = await browser(person, `/v1/inference-providers/oauth/browser-status?attempt=${encodeURIComponent(attempt)}`)
  assert.equal(status.status, 200, summary(status))
  assert.equal(field(status.body, "method"), "oidc")

  const silent = await authorizeUrl(person, providerId)
  assert.equal(`${silent.origin}${silent.pathname}`, `${ISSUER}/v1/authorize`)
  assert.equal(silent.searchParams.get("prompt"), "none")
  assert.equal(silent.searchParams.get("scope"), `openid profile offline_access ${API_SCOPE}`)
  assert.equal(silent.searchParams.get("client_id"), CLIENT)
  assert.equal(silent.searchParams.get("response_type"), "code")
  assert.equal(silent.searchParams.get("code_challenge_method"), "S256")
  assert.equal(silent.searchParams.get("redirect_uri"), "http://127.0.0.1:8790/v1/inference-providers/oauth/callback")
  const silentState = text(silent.searchParams.get("state"), "state")
  assert.match(silentState, /^oidcs\.[A-Za-z0-9_-]{43}$/)

  // The identity provider has no session for the person: Den starts a fresh, interactive attempt.
  const redirected = await callback(person, { error: "login_required", state: silentState })
  assert.equal(redirected.status, 302, summary(redirected))
  const interactive = new URL(text(redirected.headers.get("location"), "interactive authorize URL"))
  assert.equal(`${interactive.origin}${interactive.pathname}`, `${ISSUER}/v1/authorize`)
  assert.equal(interactive.searchParams.get("prompt"), null)
  assert.equal(interactive.searchParams.get("scope"), `openid profile offline_access ${API_SCOPE}`)
  const interactiveState = text(interactive.searchParams.get("state"), "state")
  assert.match(interactiveState, /^oidc\.[A-Za-z0-9_-]{43}$/)
  assert.notEqual(interactive.searchParams.get("code_challenge"), silent.searchParams.get("code_challenge"))
  // The silent state is used up.
  assert.equal((await callback(person, { code: "fixture-code", state: silentState })).status, 400)

  idp.nonce = text(interactive.searchParams.get("nonce"), "nonce")
  tokenRequests.length = 0
  const done = await callback(person, { code: "fixture-code", state: interactiveState })
  assert.equal(done.status, 200, summary(done))
  assert.match(done.text, /is connected to OpenWork/)
  assert.equal(tokenRequests.length, 1)
  assert.equal(tokenRequests[0]?.get("grant_type"), "authorization_code")
  assert.equal(tokenRequests[0]?.get("client_id"), CLIENT)
  assert.equal(tokenRequests[0]?.get("client_secret"), CLIENT_SECRET)
  assert.ok(tokenRequests[0]?.get("code_verifier"))

  const after = await usable(person, providerId)
  assert.equal(after?.credentialStatus, "ready")
  assert.deepEqual(list(after?.models).map((model) => model.upstreamModelId).sort(), ["claude-fixture", "gpt-fixture"])
  const connections = await asPerson("GET", "/v1/inference-providers/member-connections")
  const connection = list(field(connections.body, "connections")).find((entry) => entry.providerId === providerId)
  assert.equal(connection?.signInMethod, "oidc")
  assert.equal(connection?.ready, true)
  assert.equal(connection?.accountEmail, "person@example.test")
  const details = await owner("GET", `/v1/inference-providers/${providerId}`)
  assert.deepEqual(list(field(details.body, "inferenceProvider", "credentials")).map((credential) => [credential.kind, credential.status, credential.orgMembershipId]), [["oauth_oidc", "active", person.memberId]])
})

test("a person already signed in to the identity provider is connected without a screen", async () => {
  const other = await den.newMember(workspace.owner, workspace.orgId, "Company Silent")
  const { callback: done } = await silentSignIn(other, providerId)
  assert.equal(done.status, 200, summary(done))
  assert.equal((await usable(other, providerId))?.credentialStatus, "ready")
})

test("a sign-in is not stored when its token is from another issuer, lacks offline access, or was denied", async () => {
  const wrongIssuer = await den.newMember(workspace.owner, workspace.orgId, "Company Org Server")
  idp.accessIssuer = server.url
  try {
    const { callback: done } = await silentSignIn(wrongIssuer, providerId)
    assert.equal(done.status, 400, summary(done))
    assert.match(done.text, /token LiteLLM cannot check/)
  } finally { idp.accessIssuer = "" }
  assert.equal((await usable(wrongIssuer, providerId))?.credentialStatus, "member_auth_required")

  const noRefresh = await den.newMember(workspace.owner, workspace.orgId, "Company No Refresh")
  idp.refreshToken = undefined
  try {
    const { callback: done } = await silentSignIn(noRefresh, providerId)
    assert.equal(done.status, 400, summary(done))
    assert.match(done.text, /offline access/)
  } finally { idp.refreshToken = REFRESH_TOKEN }
  assert.equal((await usable(noRefresh, providerId))?.credentialStatus, "member_auth_required")

  const otherScope = await den.newMember(workspace.owner, workspace.orgId, "Company Other Scope")
  idp.scope = "something.else"
  try {
    const { callback: done } = await silentSignIn(otherScope, providerId)
    assert.equal(done.status, 400, summary(done))
  } finally { idp.scope = API_SCOPE }
  assert.equal((await usable(otherScope, providerId))?.credentialStatus, "member_auth_required")

  const badNonce = await den.newMember(workspace.owner, workspace.orgId, "Company Bad Nonce")
  const authorize = await authorizeUrl(badNonce, providerId)
  idp.nonce = "another-nonce"
  const replayed = await callback(badNonce, { code: "fixture-code", state: text(authorize.searchParams.get("state"), "state") })
  assert.equal(replayed.status, 400, summary(replayed))
  assert.equal((await usable(badNonce, providerId))?.credentialStatus, "member_auth_required")

  const denied = await den.newMember(workspace.owner, workspace.orgId, "Company Denied")
  const deniedAuthorize = await authorizeUrl(denied, providerId)
  const refused = await callback(denied, { error: "access_denied", state: text(deniedAuthorize.searchParams.get("state"), "state") })
  assert.equal(refused.status, 400, summary(refused))
  assert.match(refused.text, /access was denied/)
})

test("editing the model list keeps people signed in; changing the scope signs them out", async () => {
  const models = await owner("PATCH", `/v1/inference-providers/${providerId}/litellm`, { modelIds: ["gpt-fixture", "sonnet-fixture"] })
  assert.equal(models.status, 200, summary(models))
  const listed = await usable(person, providerId)
  assert.equal(listed?.credentialStatus, "ready")
  assert.deepEqual(list(listed?.models).map((model) => model.upstreamModelId).sort(), ["gpt-fixture", "sonnet-fixture"])

  for (const [body, error] of [[{ oidcScope: "openid" }, "invalid_scope"], [{ oidcIssuer: `${server.url}/mismatch` }, "oidc_issuer_invalid"], [{ modelIds: ["*"] }, "model_required"]] as const) {
    const refused = await owner("PATCH", `/v1/inference-providers/${providerId}/litellm`, body)
    assert.equal(refused.status, 400, summary(refused))
    assert.equal(field(refused.body, "error"), error)
  }
  const setId = text(list(field(models.body, "inferenceProvider", "credentialSets"))[0]?.id, "set id")
  const generic = await owner("PATCH", `/v1/inference-providers/${providerId}/credential-sets/${setId}`, { oauthClientSecret: "another-secret-fixture" })
  assert.equal(generic.status, 400, summary(generic))

  const rescoped = await owner("PATCH", `/v1/inference-providers/${providerId}/litellm`, { oidcScope: "litellm.models" })
  assert.equal(rescoped.status, 200, summary(rescoped))
  assert.equal(field(rescoped.body, "inferenceProvider", "litellm", "oidcScope"), "litellm.models")
  assert.equal((await usable(person, providerId))?.credentialStatus, "member_auth_required")

  idp.scope = "litellm.models"
  try {
    const { authorize, callback: done } = await silentSignIn(person, providerId)
    assert.equal(authorize.searchParams.get("scope"), "openid profile offline_access litellm.models")
    assert.equal(done.status, 200, summary(done))
  } finally { idp.scope = API_SCOPE }
  assert.equal((await usable(person, providerId))?.credentialStatus, "ready")
  // Keep the rest of the file on the original scope.
  assert.equal((await owner("PATCH", `/v1/inference-providers/${providerId}/litellm`, { oidcScope: API_SCOPE })).status, 200)
  assert.equal((await silentSignIn(person, providerId)).callback.status, 200)
})

test("turning the feature off hides the models and blocks sign-in, and turning it on again restores them", async () => {
  const attempt = await startConnect(person, providerId)
  await setFlag(false)
  try {
    assert.equal(await usable(person, providerId).then((provider) => list(provider?.models).length), 0)
    assert.deepEqual(await usable(person, providerId).then((provider) => provider?.authorizationRequests ?? []), [])
    const start = await browser(person, `/v1/inference-providers/oauth/browser-start?attempt=${encodeURIComponent(attempt)}`)
    assert.equal(start.status, 403, summary(start))
    assert.equal(field(start.body, "error"), "feature_disabled")
    const edit = await owner("PATCH", `/v1/inference-providers/${providerId}/litellm`, { modelIds: ["gpt-fixture"] })
    assert.equal(edit.status, 403, summary(edit))
    // The admin still sees who may use it, and the person's sign-in is kept.
    const details = await owner("GET", `/v1/inference-providers/${providerId}`)
    assert.equal(list(field(details.body, "inferenceProvider", "accessGrants")).length, 1)
    assert.deepEqual(list(field(details.body, "inferenceProvider", "credentials")).filter((credential) => credential.orgMembershipId === person.memberId && credential.status === "active").length, 1)
  } finally {
    await setFlag(true)
  }
  assert.equal((await usable(person, providerId))?.credentialStatus, "ready")
})

test("a key-based LiteLLM provider in the same organization is unaffected by the feature", async () => {
  await setFlag(false)
  try {
    const keyed = await owner("POST", "/v1/inference-providers/litellm", { baseUrl: server.url, mode: "org", apiKey: LITELLM_ADMIN_KEY, allMembers: true })
    assert.ok(keyed.status === 201 || keyed.status === 400, summary(keyed))
    assert.notEqual(field(keyed.body, "error"), "feature_disabled")
  } finally {
    await setFlag(true)
  }
})

test("no API response carries a token or the client secret", () => {
  const everything = answered.join("\n")
  for (const secret of [ACCESS_TOKEN, REFRESH_TOKEN, CLIENT_SECRET, LITELLM_ADMIN_KEY, "another-secret-fixture"]) {
    assert.equal(everything.includes(secret), false, "a secret was returned")
  }
  assert.ok(answered.length > 30)
})
