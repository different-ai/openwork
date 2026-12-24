// A LiteLLM proxy that validates the company's own OpenID Connect tokens (JWT
// auth): each member signs in with company SSO, and the gateway renews and
// forwards their own access token for the API scope the provider configures.
// Microsoft Entra ID sign-in and the key-based LiteLLM modes are unchanged.
import assert from "node:assert/strict"
import { test } from "node:test"
import { Hono } from "hono"
import { isInferenceCredentialKindSupported, liteLlmEntraScope, liteLlmOidcSettings } from "@openwork-ee/gateway-catalog"
import { clearOidcDiscoveryCache, isOidcAccessTokenFromIssuer, oidcSignInScopes, readOidcTokens } from "@openwork-ee/gateway-upstreams"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { createOauthRefresher, providerHoldsRefreshableKind, sameOauthVersion, type OauthCredentialRow, type OauthRefreshStore } from "../src/credentials/oauth-refresh.js"
import { withoutDisabledSignIn, type GatewayAccessRow, type GatewayMemberAccessRow } from "../src/provider-access.js"
import type { GatewayCredential, GatewayCredentialLookup } from "../src/provider-credentials.js"
import type { GatewayProvider } from "../src/gateway.js"
import type { InferenceAuthVariables } from "../src/middleware/inference-auth.js"
import type { OrganizationVariables } from "../src/middleware/org-context.js"

// env.ts validates at import; nothing here touches a database.
process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const { registerGatewayRoutes, gatewayPathPrefix } = await import("../src/gateway.js")
const { createProviderCatalog } = await import("@openwork-ee/gateway-catalog")

const organizationId = createDenTypeId("organization")
const orgMembershipId = createDenTypeId("member")
const gatewayKeyId = createDenTypeId("gatewayKey")
const providerId = createDenTypeId("inferenceProvider")
const setId = createDenTypeId("gatewayCredentialSet")
const credentialId = createDenTypeId("inferenceProviderCredential")
const now = new Date("2026-11-27T12:00:00Z")
const model = "gpt-fixture"
const issuer = "https://sso.example.test/oauth2/default"
const tokenEndpoint = "https://sso.example.test/oauth2/default/v1/token"
const clientId = "company-client-fixture"
const apiScope = "litellm.access"
const revision = "r".repeat(43)

function oidcSettings(overrides: Record<string, unknown> = {}) {
  return { upstreamBaseUrl: "https://litellm.example.com/v1", litellm: { version: 1, mode: "member", keySource: "oidc", oidcIssuer: issuer, oidcScope: apiScope, ...overrides } }
}

/** A JWT access token naming `iss`; the gateway reads its claims, the proxy verifies it. */
function accessTokenFrom(iss: string, name: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${part({ alg: "RS256", typ: "JWT" })}.${part({ iss, aud: "api://litellm", sub: "person-fixture", name })}.signature-fixture`
}
const ACCESS_NEW = accessTokenFrom(issuer, "company-access-new")

function discoveryDocument(overrides: Record<string, unknown> = {}) {
  return { issuer, authorization_endpoint: `${issuer}/v1/authorize`, token_endpoint: tokenEndpoint, jwks_uri: `${issuer}/v1/keys`, ...overrides }
}

test("sign-in asks for the API scope, an ID token and a refresh token", () => {
  assert.equal(oidcSignInScopes(apiScope), `openid profile offline_access ${apiScope}`)
})

test("only a LiteLLM provider in member company sign-in mode with an issuer and scope has OIDC settings", () => {
  assert.deepEqual(liteLlmOidcSettings({ provider_id: "litellm", settings: oidcSettings() }), { issuer, scope: apiScope })
  for (const settings of [oidcSettings({ mode: "org" }), oidcSettings({ oidcIssuer: " " }), oidcSettings({ oidcScope: null }), oidcSettings({ keySource: "entra" }), oidcSettings({ keySource: "personal" }), {}, null]) {
    assert.equal(liteLlmOidcSettings({ provider_id: "litellm", settings }), null, JSON.stringify(settings))
  }
  assert.equal(liteLlmOidcSettings({ provider_id: "openai", settings: oidcSettings() }), null)
  // Company sign-in is not Entra sign-in.
  assert.equal(liteLlmEntraScope({ provider_id: "litellm", settings: oidcSettings() }), null)
})

test("a company sign-in token is a credential for LiteLLM in that mode only", () => {
  assert.equal(isInferenceCredentialKindSupported("oauth_oidc", "litellm", oidcSettings()), true)
  assert.equal(isInferenceCredentialKindSupported("oauth_oidc", "litellm"), false)
  assert.equal(isInferenceCredentialKindSupported("oauth_oidc", "litellm", oidcSettings({ keySource: "entra", entraScope: "api://x/access" })), false)
  assert.equal(isInferenceCredentialKindSupported("oauth_oidc", "openai", oidcSettings()), false)
  assert.equal(isInferenceCredentialKindSupported("oauth_oidc", "microsoft-foundry"), false)
  // An Entra token is no credential for a company sign-in provider, and Entra keeps working.
  assert.equal(isInferenceCredentialKindSupported("oauth_azure", "litellm", oidcSettings()), false)
  assert.equal(isInferenceCredentialKindSupported("oauth_azure", "litellm", oidcSettings({ keySource: "entra", entraScope: "api://x/access" })), true)
  assert.equal(isInferenceCredentialKindSupported("api_key", "litellm", oidcSettings()), true)
})

test("the refresh allowlist adds LiteLLM for company sign-in tokens in that mode only", () => {
  assert.equal(providerHoldsRefreshableKind({ provider_id: "litellm", settings: oidcSettings() }, "oauth_oidc"), true)
  assert.equal(providerHoldsRefreshableKind({ provider_id: "litellm", settings: oidcSettings({ keySource: "personal" }) }, "oauth_oidc"), false)
  assert.equal(providerHoldsRefreshableKind({ provider_id: "litellm", settings: oidcSettings() }, "oauth_azure"), false)
  assert.equal(providerHoldsRefreshableKind({ provider_id: "microsoft-foundry", settings: {} }, "oauth_oidc"), false)
})

test("only JWT access tokens from exactly the configured issuer are kept", () => {
  assert.equal(isOidcAccessTokenFromIssuer(ACCESS_NEW, issuer), true)
  assert.equal(isOidcAccessTokenFromIssuer(accessTokenFrom("https://sso.example.test", "org-server"), issuer), false)
  assert.equal(isOidcAccessTokenFromIssuer(accessTokenFrom(`${issuer}/`, "slash"), issuer), false)
  assert.equal(isOidcAccessTokenFromIssuer("opaque-access-token", issuer), false)
  const body = { token_type: "Bearer", expires_in: 3600, access_token: ACCESS_NEW, refresh_token: "refresh-fixture" }
  assert.ok(readOidcTokens(body, apiScope))
  assert.ok(readOidcTokens({ ...body, scope: `openid ${apiScope}` }, apiScope))
  assert.equal(readOidcTokens({ ...body, scope: "openid profile" }, apiScope), null)
  assert.equal(readOidcTokens({ ...body, token_type: "mac" }, apiScope), null)
  assert.equal(readOidcTokens({ ...body, expires_in: 10 * 86_400 }, apiScope), null)
})

function accessRow(): GatewayAccessRow {
  const groupId = createDenTypeId("gatewayModelGroup")
  return {
    grant: { id: createDenTypeId("inferenceProviderAccess"), gateway_provider_id: providerId, model_group_id: groupId, credential_set_id: setId, audience_key: "organization", org_membership_id: null, team_id: null, created_at: now },
    group: { id: groupId, gateway_provider_id: providerId, name: "All LiteLLM models", description: null, status: "active", created_at: now, updated_at: now },
    credentialSet: { id: setId, gateway_provider_id: providerId, created_by_org_membership_id: null, name: "Company sign-in", credential_mode: "member", oauth_client_id: clientId, oauth_client_secret: "client-secret-fixture", oauth_tenant_id: null, aws_sso: null, status: "active", created_at: now, updated_at: now },
    model: { id: createDenTypeId("inferenceProviderModel"), gateway_provider_id: providerId, model_id: model, name: model, created_at: now, model_config: { id: model, name: model } },
  }
}

function memberSecret(identity: Partial<{ issuer: string; clientId: string; scope: string }> = {}, accessToken = "company-access-old") {
  return JSON.stringify({ accessToken, refreshToken: "company-refresh-old", tokenType: "Bearer", oidcIdentity: {
    issuer, subject: "person-fixture", userName: "person@example.test", clientId, scope: apiScope, authorizationRevision: revision, ...identity,
  } })
}

function memoryStore(initial: OauthCredentialRow) {
  let row = initial
  let revisions = 0
  const store: OauthRefreshStore = {
    async reloadCredential() { return { ...row } },
    async tryAcquireRefreshLock(input) {
      if (!sameOauthVersion(row, input.credential) || (row.refreshing_until && row.refreshing_until >= input.now)) return null
      row = { ...row, refreshing_until: input.until, updated_at: new Date(row.updated_at.getTime() + 1) }
      return { scope: input.scope, credential: { ...row } }
    },
    async saveRefreshedToken(input) {
      if (!sameOauthVersion(row, input.lock.credential) || !row.refreshing_until) return false
      row = { ...row, secret: input.secret, expires_at: input.expiresAt, last_refreshed_at: input.now, refreshing_until: null, last_error: null, updated_at: new Date(row.updated_at.getTime() + 1), secret_revision: `revision-${++revisions}` }
      return true
    },
    async recordRefreshFailure(input) {
      if (!sameOauthVersion(row, input.lock.credential) || !row.refreshing_until) return false
      row = { ...row, refreshing_until: null, last_error: input.error, updated_at: new Date(row.updated_at.getTime() + 1), status: input.permanent ? "refresh_failed" : row.status }
      return true
    },
  }
  return { store, current: () => row }
}

function expiringRow(secret: string): OauthCredentialRow {
  return {
    id: credentialId, kind: "oauth_oidc", secret, status: "active", last_error: null, secret_revision: "revision-0",
    gateway_provider_id: providerId, credential_set_id: setId, organization_id: organizationId, subject: orgMembershipId, org_membership_id: orgMembershipId,
    expires_at: new Date(now.getTime() + 30_000), updated_at: new Date(now.getTime() - 3_600_000), last_refreshed_at: new Date(now.getTime() - 3_570_000), refreshing_until: null,
  }
}

async function refresh(input: {
  secret?: string
  provider?: { api_issuer?: string | null; api_scope?: string | null; oauth_client_id?: string | null }
  discovery?: () => Response
  token?: () => Response
}) {
  clearOidcDiscoveryCache()
  const requests: Array<{ url: string; init: RequestInit }> = []
  const memory = memoryStore(expiringRow(input.secret ?? memberSecret()))
  const refresher = createOauthRefresher({
    store: memory.store,
    tokenFetch: async (url, init) => {
      requests.push({ url: String(url), init })
      if (String(url).endsWith("/.well-known/openid-configuration")) return input.discovery?.() ?? Response.json(discoveryDocument())
      return input.token?.() ?? Response.json({ token_type: "Bearer", expires_in: 3600, access_token: ACCESS_NEW, refresh_token: "company-refresh-new", scope: `openid ${apiScope}` })
    },
  })
  const row = accessRow()
  const authorization: GatewayCredentialLookup = {
    scope: { kind: "gateway", organizationId, orgMembershipId, keySource: "member", gatewayKeyId, gatewayProviderId: providerId },
    selection: { row, requestedModel: model, upstreamModel: model },
    subject: orgMembershipId,
  }
  const outcome = await refresher({
    credential: expiringRow(input.secret ?? memberSecret()),
    provider: { ...row.credentialSet, api_scope: apiScope, api_issuer: issuer, ...input.provider },
    authorization, subject: orgMembershipId, now, clock: () => now,
  })
  return { outcome, requests, current: memory.current }
}

test("renewal uses the issuer's discovered token endpoint and keeps the original grant's scopes", async () => {
  const { outcome, requests, current } = await refresh({})
  assert.equal(outcome.kind, "refreshed")
  assert.deepEqual(requests.map((request) => request.url), [`${issuer}/.well-known/openid-configuration`, tokenEndpoint])
  const body = new URLSearchParams(String(requests[1]?.init.body))
  assert.equal(body.get("grant_type"), "refresh_token")
  assert.equal(body.get("refresh_token"), "company-refresh-old")
  assert.equal(body.get("client_id"), clientId)
  assert.equal(body.get("client_secret"), "client-secret-fixture")
  assert.equal(body.has("scope"), false)
  assert.equal(requests[1]?.init.redirect, "error")
  const stored: unknown = JSON.parse(current().secret)
  assert.deepEqual(stored, { accessToken: ACCESS_NEW, refreshToken: "company-refresh-new", tokenType: "Bearer", oidcIdentity: JSON.parse(memberSecret()).oidcIdentity })
})

test("an identity provider that does not rotate refresh tokens keeps the old one", async () => {
  const { current } = await refresh({ token: () => Response.json({ token_type: "Bearer", expires_in: 3600, access_token: ACCESS_NEW }) })
  assert.equal(JSON.parse(current().secret).refreshToken, "company-refresh-old")
})

test("a token signed in for another issuer, client or API scope is never renewed", async () => {
  const cases: Array<Parameters<typeof refresh>[0]> = [
    { secret: memberSecret({ issuer: "https://other.example.test/oauth2/default" }) },
    { secret: memberSecret({ clientId: "another-client" }) },
    { secret: memberSecret({ scope: "older.scope" }) },
    { provider: { api_issuer: null } },
    { provider: { api_scope: null } },
    { provider: { oauth_client_id: "rotated-client" } },
    { secret: JSON.stringify({ accessToken: "company-access-old", refreshToken: "company-refresh-old", tokenType: "Bearer" }) },
  ]
  for (const input of cases) {
    const { outcome, requests, current } = await refresh(input)
    assert.notEqual(outcome.kind, "refreshed", JSON.stringify(input))
    assert.equal(requests.length, 0, JSON.stringify(input))
    assert.equal(current().last_error, "invalid_token_secret", JSON.stringify(input))
  }
})

test("a renewed token from another issuer, or an opaque one, is not stored", async () => {
  for (const accessToken of [accessTokenFrom("https://sso.example.test", "org-server"), "opaque-access-token"]) {
    const { outcome, current } = await refresh({ token: () => Response.json({ token_type: "Bearer", expires_in: 3600, access_token: accessToken, refresh_token: "company-refresh-new" }) })
    assert.notEqual(outcome.kind, "refreshed", accessToken)
    assert.equal(JSON.parse(current().secret).accessToken, "company-access-old")
    assert.equal(current().last_error, "invalid_token_response")
  }
})

test("a discovery document for another issuer is never trusted for renewal", async () => {
  const { outcome, requests, current } = await refresh({ discovery: () => Response.json(discoveryDocument({ issuer: `${issuer}/` })) })
  assert.notEqual(outcome.kind, "refreshed")
  assert.equal(requests.length, 1)
  assert.equal(current().last_error, "issuer_invalid")
  assert.equal(current().status, "active")
})

test("renewal failures distinguish member sign-in from administrator repair and outages", async () => {
  const revoked = await refresh({ token: () => Response.json({ error: "invalid_grant" }, { status: 400 }) })
  assert.equal(revoked.current().last_error, "invalid_grant")
  assert.equal(revoked.current().status, "refresh_failed")
  const client = await refresh({ token: () => Response.json({ error: "invalid_client" }, { status: 401 }) })
  assert.equal(client.current().last_error, "invalid_client")
  const outage = await refresh({ token: () => Response.json({ error: "temporarily_unavailable" }, { status: 503 }) })
  assert.equal(outage.current().last_error, "token_endpoint_unavailable")
  assert.equal(outage.current().status, "active")
  const unreachable = await refresh({ discovery: () => { throw new TypeError("fetch failed") } })
  assert.notEqual(unreachable.outcome.kind, "refreshed")
  assert.equal(unreachable.current().status, "active")
})

/** Everything the gateway prints while `run` runs. */
async function capturingLogs<T>(run: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
  const chunks: string[] = []
  const stdout = process.stdout.write.bind(process.stdout)
  process.stdout.write = (chunk: string | Uint8Array): boolean => {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
    return true
  }
  try {
    return { value: await run(), lines: chunks.join("").split("\n").filter(Boolean) }
  } finally {
    process.stdout.write = stdout
  }
}

test("each renewal logs its outcome with ids and codes, never a token or the client secret", async () => {
  const secrets = ["company-access-old", "company-refresh-old", ACCESS_NEW, "company-refresh-new", "client-secret-fixture"]
  const renewed = await capturingLogs(() => refresh({}))
  const done = renewed.lines.find((line) => line.includes("gateway_token_refreshed"))
  assert.ok(done, "a renewal is logged")
  for (const fieldText of [providerId, setId, orgMembershipId, "oauth_oidc", "\"saved\":true"]) assert.ok(done.includes(fieldText), fieldText)

  const refused = await capturingLogs(() => refresh({ token: () => Response.json({ error: "invalid_client" }, { status: 401 }) }))
  const failed = refused.lines.find((line) => line.includes("gateway_token_refresh_failed"))
  assert.ok(failed, "a failed renewal is logged")
  assert.ok(failed.includes("\"error_code\":\"invalid_client\""), failed)

  for (const line of [...renewed.lines, ...refused.lines]) {
    for (const secret of secrets) assert.equal(line.includes(secret), false, `a secret was logged: ${line.slice(0, 200)}`)
  }
})

function app(input: {
  settings: Record<string, unknown>
  credential: GatewayCredential
  credentialSet?: Partial<GatewayAccessRow["credentialSet"]>
  reloadedProvider?: Partial<GatewayProvider>
  upstreamResponse?: () => Response
}) {
  const sent: Request[] = []
  const row = accessRow()
  Object.assign(row.credentialSet, input.credentialSet)
  let providerReads = 0
  const provider: GatewayProvider = {
    id: providerId, organization_id: organizationId, provider_id: "litellm", status: "active", settings: input.settings,
    provider_config: { id: "litellm", name: "LiteLLM", npm: "@ai-sdk/openai-compatible", env: ["LITELLM_API_KEY"] },
  }
  const api = new Hono<{ Variables: InferenceAuthVariables & OrganizationVariables }>()
  api.use("*", async (c, next) => {
    c.set("inference", { kind: "gateway", organizationId, orgMembershipId, keySource: "member", gatewayKeyId })
    c.set("openworkRequestId", "owr_fixture")
    c.set("organization", { id: organizationId, metadata: null })
    await next()
  })
  registerGatewayRoutes(api, {
    fetch: async (request, init) => {
      sent.push(new Request(request, init))
      if (input.upstreamResponse) return input.upstreamResponse()
      return Response.json({ id: "chatcmpl_1", object: "chat.completion", model, choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })
    },
    insertRequestLog: async () => {},
    updateRequestLog: async () => true,
    reporter: { request: () => {}, handledError: () => {} },
    checkUsage: async () => { throw new Error("per-member LiteLLM sign-in is budgeted by LiteLLM, not OpenWork") },
    loadGatewayProvider: async () => ++providerReads <= 2 ? provider : { ...provider, ...input.reloadedProvider },
    loadMemberGatewayAccess: async () => [],
    autoRouterRoutingConfigured: false,
    loadGatewayAccess: async () => [row],
    loadProviderCredential: async () => input.credential,
    catalog: createProviderCatalog({ litellm: { npm: "@ai-sdk/openai-compatible", env: ["LITELLM_API_KEY"] } }),
    now: () => now,
  })
  const send = () => api.request(`${gatewayPathPrefix}/${providerId}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer ow_gw_caller_key_fixture" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }),
  })
  return { sent, send }
}

function companyCredential(identity: Partial<{ issuer: string; clientId: string; scope: string }> = {}): GatewayCredential {
  return { id: credentialId, kind: "oauth_oidc", status: "active", expires_at: new Date(now.getTime() + 3_600_000), secret: memberSecret(identity, "company-member-access-fixture") }
}

test("a member's own company access token is the bearer LiteLLM receives", async () => {
  const { sent, send } = app({ settings: oidcSettings(), credential: companyCredential() })
  const response = await send()
  assert.equal(response.status, 200)
  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.url, "https://litellm.example.com/v1/chat/completions")
  assert.equal(sent[0]?.headers.get("authorization"), "Bearer company-member-access-fixture")
  const forwarded = `${[...(sent[0]?.headers ?? [])].join("\n")}\n${await sent[0]?.text()}`
  assert.doesNotMatch(forwarded, /company-refresh-old|ow_gw_caller_key_fixture|client-secret-fixture/)
  assert.doesNotMatch(await response.text(), /company-member-access-fixture|company-refresh-old/)
})

test("a token signed in for another issuer, client, scope or an org set asks the member to sign in again", async () => {
  const cases: Array<{ identity?: Partial<{ issuer: string; clientId: string; scope: string }>; credentialSet?: Partial<GatewayAccessRow["credentialSet"]> }> = [
    { identity: { issuer: "https://other.example.test/oauth2/default" } },
    { identity: { clientId: "another-client" } },
    { identity: { scope: "older.scope" } },
    { credentialSet: { oauth_client_id: "rotated-client" } },
    { credentialSet: { credential_mode: "org" } },
  ]
  for (const item of cases) {
    const { sent, send } = app({ settings: oidcSettings(), credential: companyCredential(item.identity), credentialSet: item.credentialSet })
    const response = await send()
    assert.notEqual(response.status, 200, JSON.stringify(item))
    assert.equal(sent.length, 0, JSON.stringify(item))
    assert.doesNotMatch(await response.text(), /company-member-access-fixture|company-refresh-old/)
  }
})

test("provider changes during authorization never dispatch a company token to the obsolete route", async () => {
  const changes: Array<Partial<GatewayProvider>> = [
    { settings: oidcSettings({ oidcIssuer: "https://replacement.example.test/oauth2/default" }) },
    { settings: oidcSettings({ oidcScope: "replacement.scope" }) },
    { settings: oidcSettings({ keySource: "entra", entraScope: "api://x/access" }) },
    { settings: oidcSettings({ keySource: "personal" }) },
    { status: "disabled" },
  ]
  for (const reloadedProvider of changes) {
    const { sent, send } = app({ settings: oidcSettings(), credential: companyCredential(), reloadedProvider })
    const response = await send()
    assert.equal(response.status, 503, JSON.stringify(reloadedProvider))
    assert.equal(sent.length, 0)
  }
})

test("an Entra token is never forwarded to a company sign-in provider, nor a company token to an Entra one", async () => {
  const entra = app({ settings: oidcSettings(), credential: { id: credentialId, kind: "oauth_azure", status: "active", expires_at: new Date(now.getTime() + 3_600_000), secret: JSON.stringify({ accessToken: "entra-fixture", refreshToken: "r", tokenType: "Bearer" }) } })
  assert.notEqual((await entra.send()).status, 200)
  assert.equal(entra.sent.length, 0)
  const company = app({ settings: oidcSettings({ keySource: "entra", entraScope: "api://x/access" }), credential: companyCredential() })
  assert.notEqual((await company.send()).status, 200)
  assert.equal(company.sent.length, 0)
})

test("LiteLLM denials and JWT rejections name the company account without echoing tokens", async () => {
  const denied = app({ settings: oidcSettings(), credential: companyCredential(), upstreamResponse: () => Response.json(
    { error: { message: `The requested model '${model}' is not available for this API key. Raw token: company-member-access-fixture` } }, { status: 403 }) })
  const deniedText = await (await denied.send()).text()
  assert.match(deniedText, /LiteLLM denied access to gpt-fixture for your company account/)
  assert.doesNotMatch(deniedText, /company-member-access-fixture|Microsoft/)

  const rejected = app({ settings: oidcSettings(), credential: companyCredential(), upstreamResponse: () => Response.json(
    { error: { message: "Authentication Error, Invalid issuer for Bearer company-member-access-fixture" } }, { status: 401 }) })
  const rejectedRes = await rejected.send()
  assert.equal(rejectedRes.status, 401)
  const rejectedText = await rejectedRes.text()
  assert.match(rejectedText, /company sign-in token/)
  assert.doesNotMatch(rejectedText, /company-member-access-fixture|Microsoft|v2 access token/)
})

function memberRow(keySource: string | null, modelId: string): GatewayMemberAccessRow {
  const row = accessRow()
  return { ...row, provider: { id: providerId, provider_id: "litellm", name: "LiteLLM", litellmKeySource: keySource },
    model: { id: createDenTypeId("inferenceProviderModel"), gateway_provider_id: providerId, model_id: modelId, name: modelId, created_at: now, model_config: { id: modelId, name: modelId } } }
}

test("turning the feature off hides company sign-in grants and leaves every other grant", async () => {
  const rows = [memberRow("oidc", "company-model"), memberRow("entra", "entra-model"), memberRow("personal", "key-model"), memberRow(null, "other-model")]
  let reads = 0
  const off = async () => { reads += 1; return false }
  const on = async () => { reads += 1; return true }
  assert.deepEqual((await withoutDisabledSignIn(organizationId, rows, off)).map((row) => row.model?.model_id), ["entra-model", "key-model", "other-model"])
  assert.equal((await withoutDisabledSignIn(organizationId, rows, on)).length, 4)
  assert.equal(reads, 2)
  // Organizations without company sign-in never read the flag.
  assert.equal((await withoutDisabledSignIn(organizationId, rows.slice(1), off)).length, 3)
  assert.equal(reads, 2)
})
