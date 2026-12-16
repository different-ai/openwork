/**
 * Configuring an installation from its deployment: a job in the Den image
 * applies a config file with no API credential, before anyone has signed in.
 *
 * The identity provider is a stand-in served by this file, so these tests prove
 * what OpenWork stores and plans, not that a real identity provider accepts it.
 */
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { after, test } from "node:test"
import { bootDen, field, list, startFakeHttpServer, text } from "./harness.js"

const stamp = randomBytes(3).toString("hex")
const OWNER = `platform-admin+${stamp}@example.test`
const SETUP_CODE = randomBytes(18).toString("base64url")
const SECRET_NAME = "OPENWORK_IMPORT_OIDC_CLIENT_SECRET"
const firstSecret = randomBytes(24).toString("hex")
const rotatedSecret = randomBytes(24).toString("hex")
const CLIENT = "0oa-fixture-client"
const ssoSecret = randomBytes(24).toString("hex")

const idp = await startFakeHttpServer(async (request, _body, response) => {
  const path = (request.url ?? "/").split("?")[0]
  response.setHeader("content-type", "application/json")
  if (path === "/oauth2/default/.well-known/openid-configuration") {
    response.end(JSON.stringify({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/v1/authorize`, token_endpoint: `${ISSUER}/v1/token`, jwks_uri: `${ISSUER}/v1/keys`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] }))
    return
  }
  response.statusCode = 404
  response.end(JSON.stringify({ error: "not_found" }))
})
const ISSUER = `${idp.url}/oauth2/default`

const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_SINGLE_ORG_NAME: "Example Co",
  DEN_SINGLE_ORG_SLUG: `deploy-${stamp}`,
  DEN_SINGLE_ORG_OWNER_EMAILS: OWNER,
  DEN_BOOTSTRAP_ADMIN_EMAILS: OWNER,
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: SETUP_CODE,
  DEN_DEPLOYMENT: "self_hosted",
  DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST: `${SECRET_NAME},OPENWORK_IMPORT_SSO_CLIENT_SECRET`,
  [SECRET_NAME]: firstSecret,
  GATEWAY_ENABLED: "true",
  GATEWAY_PROXY_BASE_URL: "http://127.0.0.1:8791",
  GATEWAY_PUBLIC_BASE_URL: "http://127.0.0.1:8791",
  GATEWAY_EGRESS_ALLOWED_ORIGINS: idp.url,
  DEN_SSO_OPERATOR_VERIFIED_DOMAINS: "corp.example.test",
  OPENWORK_IMPORT_SSO_CLIENT_SECRET: ssoSecret,
  DEN_FEATURE_SSO_MODEL_SIGN_IN: "true",
} })
after(async () => {
  await den.close()
  await idp.close()
})

const { applyDeploymentConfig } = await import("../../src/config-blobs/deployment-apply.js")
const { DEPLOYMENT_PRINCIPAL_EMAIL } = await import("../../src/deployment-principal.js")
const { db } = await import("../../src/db.js")
const { SsoConnectionTable } = await import("@openwork-ee/den-db/schema")
const { AuthUserTable, GatewayCredentialSetTable, GatewayProviderTable, MemberTable, OrganizationTable, TeamTable } = await import("@openwork-ee/den-db/schema")
const { eq } = await import("@openwork-ee/den-db/drizzle")

const teams = [
  { key: "platform", name: "Platform", spec: { grantsOrganizationAdmin: false } },
  { key: "data", name: "Data", spec: { grantsOrganizationAdmin: false } },
]

function provider(overrides: { scope?: string } = {}) {
  return {
    name: "Company LiteLLM",
    spec: {
      providerId: "litellm",
      status: "active",
      settings: { upstreamBaseUrl: "https://litellm.example.test/v1" },
      litellm: { mode: "member", keySource: "oidc", issueStrategy: null, mirrorFallback: null, oidcIssuer: ISSUER, oidcScope: overrides.scope ?? "litellm.access" },
      modelIds: [],
      pinnedModelIds: [],
      models: [{ id: "model-1", modelId: "gpt-fixture", name: "gpt-fixture" }],
      modelGroups: [{ id: "group-1", name: "All LiteLLM models", description: "Every model on this provider's list.", status: "active", models: ["gpt-fixture"] }],
      credentialSets: [{
        id: "set-1", name: "Company sign-in", credentialMode: "member", status: "active", credentialKind: null,
        oauthClientId: CLIENT, oauthClientSecret: { $secret: "ai-gateway.providers/company-litellm/sign-in", env: SECRET_NAME }, oauthTenantId: null, awsSso: null,
      }],
      access: [{ id: "grant-1", modelGroup: "group-1", credentialSet: "set-1", audience: "organization" }],
    },
  }
}

function file(items: { teams?: unknown[]; providers?: unknown[] }) {
  return JSON.stringify({ areas: {
    ...(items.teams ? { members: { teams: { specVersion: 1, items: items.teams } } } : {}),
    ...(items.providers ? { "ai-gateway": { providers: { specVersion: 1, items: items.providers } } } : {}),
  } })
}

async function apply(contents: string, options: { mode?: "merge" | "mirror"; allowDelete?: boolean; dryRun?: boolean } = {}) {
  const result = await applyDeploymentConfig({ contents, mode: options.mode ?? "merge", allowDelete: options.allowDelete ?? false, dryRun: options.dryRun ?? false, holdMs: 60_000 })
  const printed = JSON.stringify(result)
  for (const secret of [firstSecret, rotatedSecret]) assert.equal(printed.includes(secret), false, "the result never holds a secret value")
  return result
}

async function storedSecret() {
  const [set] = await db.select({ secret: GatewayCredentialSetTable.oauth_client_secret }).from(GatewayCredentialSetTable)
  return set?.secret ?? null
}

test("a deployment configures a new installation before anyone has signed in", async () => {
  assert.equal((await db.select({ id: OrganizationTable.id }).from(OrganizationTable)).length, 0, "the installation starts with no organization")

  const planned = await apply(file({ teams }), { dryRun: true })
  assert.equal(planned.status, "planned")
  assert.equal((await db.select({ id: TeamTable.id }).from(TeamTable)).length, 0, "a dry run writes no configuration")

  const applied = await apply(file({ teams }))
  assert.equal(applied.status, "applied", JSON.stringify(applied))
  assert.deepEqual({ create: applied.summary?.create, blocking: applied.summary?.blocking }, { create: 2, blocking: 0 })
  assert.match(applied.digest, /^sha256:[a-f0-9]{64}$/)
  assert.deepEqual((await db.select({ name: TeamTable.name }).from(TeamTable)).map((row) => row.name).sort(), ["Data", "Platform"])

  const members = await db.select({ email: AuthUserTable.email, role: MemberTable.role }).from(MemberTable).innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
  assert.deepEqual(members, [{ email: DEPLOYMENT_PRINCIPAL_EMAIL, role: "owner" }], "only the deployment identity is a member")

  const again = await apply(file({ teams }))
  assert.equal(again.status, "unchanged", JSON.stringify(again))
  assert.equal(again.changeRequestId, null, "an unchanged file stores no change request")
})

test("the first person still sets the installation up and becomes its owner", async () => {
  const imported = await apply(JSON.stringify({ areas: { members: { people: {
    specVersion: 1,
    items: [{ name: OWNER, spec: { email: OWNER, role: "owner", status: "active", teams: [], managedBy: "manual" } }],
  } } } }))
  assert.equal(imported.status, "applied", JSON.stringify(imported))
  const [invited] = await db.select({ role: MemberTable.role }).from(MemberTable).where(eq(MemberTable.role, "admin"))
  assert.equal(invited?.role, "admin", "the file cannot assign ownership before the operator's listed identity signs in")
  const status = await den.request(null, "GET", "/v1/auth/bootstrap/status")
  assert.equal(field(status.body, "status"), "available", "the deployment identity is not a person who set the installation up")

  const verified = await den.request(null, "POST", "/v1/auth/bootstrap/verify", { body: { email: OWNER, code: SETUP_CODE } })
  assert.equal(verified.status, 200, verified.text)
  const signedUp = await den.request(null, "POST", "/api/auth/sign-up/email", { body: { email: OWNER, name: "Platform Admin", password: den.password, bootstrapGrant: text(field(verified.body, "grant")) } })
  assert.equal(signedUp.status, 200, signedUp.text)
  const signedIn = await den.signIn(OWNER)
  assert.equal(signedIn.status, 200, signedIn.text)

  const orgs = await den.request(text(field(signedIn.body, "token")), "GET", "/v1/me/orgs")
  assert.equal(orgs.status, 200, orgs.text)
  assert.deepEqual(list(field(orgs.body, "orgs")).map((org) => text(field(org, "role"))), ["owner"], "the first person listed as an owner becomes one, next to the deployment identity")
})

test("a LiteLLM provider with company sign-in is created from the file, with its client secret read from the environment", async () => {
  const contents = file({ teams, providers: [provider()] })

  const created = await apply(contents)
  assert.equal(created.status, "applied", JSON.stringify(created))
  assert.equal(created.summary?.create, 1)
  const [row] = await db.select({ name: GatewayProviderTable.name, providerId: GatewayProviderTable.provider_id, settings: GatewayProviderTable.settings }).from(GatewayProviderTable)
  assert.equal(row?.providerId, "litellm")
  assert.equal(field(field(row?.settings, "litellm"), "oidcIssuer"), ISSUER)
  assert.equal(field(field(row?.settings, "litellm"), "oidcScope"), "litellm.access")
  assert.equal(await storedSecret(), firstSecret)

  const again = await apply(contents)
  assert.equal(again.status, "unchanged", `the same file with the same secret changes nothing: ${JSON.stringify(again)}`)

  process.env[SECRET_NAME] = rotatedSecret
  const rotated = await apply(contents)
  assert.equal(rotated.status, "applied", JSON.stringify(rotated))
  assert.deepEqual({ update: rotated.summary?.update, create: rotated.summary?.create }, { update: 1, create: 0 }, "a new secret value updates the provider and nothing else")
  assert.equal(await storedSecret(), rotatedSecret)
  assert.equal((await apply(contents)).status, "unchanged")

  const rescoped = await apply(file({ teams, providers: [provider({ scope: "litellm.access litellm.admin" })] }))
  assert.equal(rescoped.status, "applied", JSON.stringify(rescoped))
  const [after] = await db.select({ settings: GatewayProviderTable.settings }).from(GatewayProviderTable)
  assert.equal(field(field(after?.settings, "litellm"), "oidcScope"), "litellm.access litellm.admin")
})

test("the job analyzes and applies its own change; a running server's worker never does", async () => {
  const { runConfigBlobWorkerOnce } = await import("../../src/config-blobs/worker.js")
  const seen = { analyzed: 0, applied: 0 }
  let running = true
  const server = (async () => {
    while (running) {
      const tick = await runConfigBlobWorkerOnce()
      seen.analyzed += tick.analyzed
      seen.applied += tick.applied
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
  })()
  const extra = { key: "security", name: "Security", spec: { grantsOrganizationAdmin: false } }
  const applied = await apply(file({ teams: [...teams, extra] }))
  running = false
  await server
  assert.equal(applied.status, "applied", JSON.stringify(applied))
  assert.deepEqual(seen, { analyzed: 0, applied: 0 }, "the server's worker left the deployment's change alone")
  const removed = await apply(file({ teams }), { mode: "mirror", allowDelete: true })
  assert.equal(removed.status, "applied", JSON.stringify(removed))
})

function ssoFile(domain: string) {
  return JSON.stringify({ areas: { settings: { "auth-security": { specVersion: 1, items: [{
    name: "Company SSO",
    spec: {
      kind: "sso-connection", protocol: "oidc", issuer: "https://idp.example.test/oauth2/default", domains: [domain], enabled: true,
      oidc: {
        clientId: "sso-fixture-client", clientSecret: { $secret: "settings.auth-security/company-sso/oidc.clientSecret", env: "OPENWORK_IMPORT_SSO_CLIENT_SECRET" },
        scopes: ["openid", "email", "profile"], skipDiscovery: true,
        authorizationEndpoint: "https://idp.example.test/oauth2/default/v1/authorize", tokenEndpoint: "https://idp.example.test/oauth2/default/v1/token",
        jwksEndpoint: "https://idp.example.test/oauth2/default/v1/keys", userInfoEndpoint: "https://idp.example.test/oauth2/default/v1/userinfo", tokenEndpointAuthentication: "client_secret_basic",
      },
      saml: null,
    },
  }] } } } })
}

test("company SSO for a domain the operator verified is on after one apply; another domain stays off", async () => {
  const applied = await apply(ssoFile("corp.example.test"))
  assert.equal(applied.status, "applied", JSON.stringify(applied))
  const [connection] = await db.select({ status: SsoConnectionTable.status, domain: SsoConnectionTable.domain, testStatus: SsoConnectionTable.testStatus }).from(SsoConnectionTable)
  assert.deepEqual(connection, { status: "enabled", domain: "corp.example.test", testStatus: "untested" }, "enabled without claiming a person tested it")
  assert.equal(applied.warnings.some((warning) => warning.includes("disabled")), false)
  assert.ok(applied.warnings.some((warning) => warning.includes("/api/auth/sso/callback/")), "the operator can register the generated return address")

  const again = await apply(ssoFile("corp.example.test"))
  assert.equal(again.status, "unchanged", `the same file and secret change nothing: ${JSON.stringify(again)}`)

  const other = await apply(ssoFile("other.example.test"))
  assert.equal(other.status, "applied", JSON.stringify(other))
  const [moved] = await db.select({ status: SsoConnectionTable.status, domain: SsoConnectionTable.domain }).from(SsoConnectionTable)
  assert.equal(moved?.domain, "other.example.test")
  assert.notEqual(moved?.status, "enabled", "a domain the operator did not verify still needs its DNS record and a tested sign-in")
})

test("masked client secrets fail before any write and never echo the visible suffix", async () => {
  const before = await storedSecret()
  for (const [name, contents] of [
    [SECRET_NAME, file({ teams, providers: [provider()] })],
    ["OPENWORK_IMPORT_SSO_CLIENT_SECRET", ssoFile("corp.example.test")],
  ] as const) {
    const original = process.env[name]
    process.env[name] = "************************Q7ax"
    try {
      const result = await apply(contents)
      assert.equal(result.status, "failed")
      assert.match(result.errors.join(" "), /masked client secret/)
      assert.ok(!JSON.stringify(result).includes("Q7ax"))
      assert.equal(await storedSecret(), before)
    } finally {
      process.env[name] = original
    }
  }
})

test("a missing secret applies nothing and fails", async () => {
  const before = await storedSecret()
  const [settingsBefore] = await db.select({ settings: GatewayProviderTable.settings }).from(GatewayProviderTable)
  process.env[SECRET_NAME] = ""
  const failed = await apply(file({ teams, providers: [provider({ scope: "litellm.access" })] }))
  process.env[SECRET_NAME] = rotatedSecret
  assert.equal(failed.status, "failed", JSON.stringify(failed))
  assert.match(failed.errors.join(" "), /Nothing was applied/)
  assert.equal(await storedSecret(), before)
  const [settingsAfter] = await db.select({ settings: GatewayProviderTable.settings }).from(GatewayProviderTable)
  assert.equal(field(field(settingsAfter?.settings, "litellm"), "oidcScope"), field(field(settingsBefore?.settings, "litellm"), "oidcScope"), "the scope change in the same file was not applied either")
})

test("deleting what the file leaves out needs mirror mode and an explicit switch", async () => {
  const onlyPlatform = file({ teams: [teams[0]] })

  const merged = await apply(onlyPlatform)
  assert.equal(merged.status, "unchanged", "merge mode leaves what the file doesn't hold")

  const refused = await apply(onlyPlatform, { mode: "mirror" })
  assert.equal(refused.status, "blocked", JSON.stringify(refused))
  assert.deepEqual(refused.blocked.map((entry) => entry.name), ["Data"])
  assert.equal((await db.select({ id: TeamTable.id }).from(TeamTable)).length, 2, "a refused delete removes nothing")

  const mirrored = await apply(onlyPlatform, { mode: "mirror", allowDelete: true })
  assert.equal(mirrored.status, "applied", JSON.stringify(mirrored))
  assert.deepEqual((await db.select({ name: TeamTable.name }).from(TeamTable)).map((row) => row.name), ["Platform"])
})

test("a file the server can't use is refused before anything is stored", async () => {
  assert.equal((await apply("{ not json")).status, "invalid")
  assert.equal((await apply(JSON.stringify({ areas: { members: { teams: { items: [] } } } }))).status, "invalid", "an area without its spec version is not a config file")

  const unknown = await apply(JSON.stringify({ areas: { members: { teams: { specVersion: 1, items: [{ name: "Ops", spec: { grantsOrganizationAdmin: false, colour: "blue" } }] } } } }))
  assert.equal(unknown.status, "blocked", JSON.stringify(unknown))
  assert.match(unknown.blocked.map((entry) => entry.why).join(" "), /colour/, "a setting the server doesn't know is named, not dropped")
  assert.equal(unknown.changeRequestId, null)
  assert.equal((await db.select({ name: TeamTable.name }).from(TeamTable)).some((row) => row.name === "Ops"), false)
})
