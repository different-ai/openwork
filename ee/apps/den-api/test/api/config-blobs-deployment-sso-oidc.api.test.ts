import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { after, test } from "node:test"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { bootDen, field, list, startFakeHttpServer, text, type Call } from "./harness.js"

const AUTH_BASE = "http://localhost:3005"
const PROVIDER_ID = "openwork-sso-default"
const REDIRECT_URL = `${AUTH_BASE}/api/auth/sso/callback/${PROVIDER_ID}`
const OPTIONS_PATH = "/v1/auth/sso-options?organizationSlug=default"
const ISSUER = "https://idp.example.test"
const CLIENT_ID = "company-client-fixture"
const CLIENT_SECRET = randomBytes(24).toString("hex")
const DOMAIN_TOKEN = randomBytes(24).toString("hex")
const TXT_NAME = "_openwork-sso-v1-5988f7d8954b66deaddd6481.example.test"
const OWNER_EMAIL = "owner@example.test"
const ADMIN_EMAIL = "admin@example.test"
const MEMBER_EMAIL = "member@example.test"
const TEAM_NAME = "Platform"

const signing = await generateKeyPair("RS256")
const jwk = { ...await exportJWK(signing.publicKey), kid: "company-fixture-key", alg: "RS256", use: "sig" }
const codes = new Map<string, { email: string; nonce: string | null }>()
const accessTokens = new Map<string, ReturnType<typeof profile>>()

function profile(email: string) {
  return { sub: `directory:${email}`, email, email_verified: true, name: email === ADMIN_EMAIL ? "Fixture Admin" : "Fixture Member" }
}

const idp = await startFakeHttpServer(async (request, body, response) => {
  const url = new URL(request.url ?? "/", ISSUER)
  const json = (status: number, value: unknown) => {
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value))
  }

  if (url.pathname === "/authorize" && request.method === "GET") {
    const email = request.headers["x-fixture-email"]
    const state = url.searchParams.get("state")
    if ((email !== ADMIN_EMAIL && email !== MEMBER_EMAIL) || !state || url.searchParams.get("client_id") !== CLIENT_ID || url.searchParams.get("redirect_uri") !== REDIRECT_URL) {
      return json(400, { error: "invalid_authorization_request" })
    }
    const code = randomUUID()
    codes.set(code, { email, nonce: url.searchParams.get("nonce") })
    const callback = new URL(REDIRECT_URL)
    callback.search = new URLSearchParams({ code, state }).toString()
    response.writeHead(302, { location: callback.href }).end()
    return
  }
  if (url.pathname === "/token" && request.method === "POST") {
    const form = new URLSearchParams(body)
    const basicAuth = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`
    const clientAuthenticated = request.headers.authorization === basicAuth
      || (form.get("client_id") === CLIENT_ID && form.get("client_secret") === CLIENT_SECRET)
    if (!clientAuthenticated) return json(401, { error: "invalid_client" })
    const code = form.get("code") ?? ""
    const grant = codes.get(code)
    if (!grant || form.get("redirect_uri") !== REDIRECT_URL) return json(400, { error: "invalid_grant" })
    codes.delete(code)
    const claims = profile(grant.email)
    const token = randomUUID()
    accessTokens.set(token, claims)
    const idToken = await new SignJWT({ ...claims, ...(grant.nonce ? { nonce: grant.nonce } : {}) })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid }).setIssuer(ISSUER).setAudience(CLIENT_ID)
      .setSubject(claims.sub).setIssuedAt().setExpirationTime("5m").sign(signing.privateKey)
    return json(200, { access_token: token, token_type: "Bearer", expires_in: 3600, id_token: idToken })
  }
  if (url.pathname === "/jwks") return json(200, { keys: [jwk] })
  if (url.pathname === "/userinfo") {
    const claims = accessTokens.get((request.headers.authorization ?? "").replace(/^Bearer /, ""))
    return claims ? json(200, claims) : json(401, { error: "invalid_token" })
  }
  return json(404, { error: "not_found" })
})
after(() => idp.close())

const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_DEPLOYMENT: "self_hosted",
  DEN_SINGLE_ORG_NAME: "Example Co",
  DEN_SINGLE_ORG_SLUG: "default",
  DEN_SINGLE_ORG_OWNER_EMAILS: OWNER_EMAIL,
  DEN_BOOTSTRAP_ADMIN_EMAILS: OWNER_EMAIL,
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: randomBytes(18).toString("base64url"),
  DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST: "OPENWORK_IMPORT_*",
  BETTER_AUTH_URL: AUTH_BASE,
  DEN_BETTER_AUTH_TRUSTED_ORIGINS: `${AUTH_BASE},http://127.0.0.1:8790,${idp.url}`,
} })
after(() => den.close())

const { applyDeploymentConfig } = await import("../../src/config-blobs/deployment-apply.js")
const { db } = await import("../../src/db.js")
const { DEPLOYMENT_PRINCIPAL_EMAIL } = await import("../../src/deployment-principal.js")
const { setSsoDomainTxtLookupForTest } = await import("../../src/sso-domain-verification.js")
const { count, eq } = await import("@openwork-ee/den-db/drizzle")
const {
  AuthAccountTable, AuthSessionTable, AuthUserTable, ConfigChangeRequestTable, DenInstanceTable, InvitationTable,
  MemberTable, OrganizationTable, SsoConnectionTable, SsoProviderTable, TeamTable,
} = await import("@openwork-ee/den-db/schema")

const txtLookups: string[] = []
setSsoDomainTxtLookupForTest(async (name) => {
  txtLookups.push(name)
  if (name !== TXT_NAME) throw Object.assign(new Error("No TXT record"), { code: "ENOTFOUND" })
  return [[DOMAIN_TOKEN]]
})
after(() => setSsoDomainTxtLookupForTest(null))

const contents = JSON.stringify({ areas: {
  settings: { "auth-security": { specVersion: 1, items: [{
    key: "company", name: "Company SSO", spec: {
      kind: "sso-connection", protocol: "oidc", issuer: ISSUER, domains: ["example.test"], enabled: true,
      oidc: {
        clientId: CLIENT_ID, skipDiscovery: true,
        authorizationEndpoint: `${idp.url}/authorize`, tokenEndpoint: `${idp.url}/token`,
        jwksEndpoint: `${idp.url}/jwks`, userInfoEndpoint: `${idp.url}/userinfo`,
      },
    },
  }] } },
  members: {
    teams: { specVersion: 1, items: [{ key: "platform", name: TEAM_NAME, spec: { grantsOrganizationAdmin: false } }] },
    people: { specVersion: 1, items: [
      { name: "Fixture Admin", spec: { email: ADMIN_EMAIL, role: "admin", teams: [] } },
      { name: "Fixture Member", spec: { email: MEMBER_EMAIL, role: "member", teams: [{ $ref: "members.teams/platform" }] } },
    ] },
  },
} })

async function runJob(dryRun: boolean) {
  const bindings = {
    OPENWORK_IMPORT_SSO_COMPANY_CLIENT_SECRET: CLIENT_SECRET,
    OPENWORK_IMPORT_SSO_COMPANY_DOMAIN_TOKEN: DOMAIN_TOKEN,
  }
  const previous = Object.keys(bindings).map((name) => [name, process.env[name]] as const)
  Object.assign(process.env, bindings)
  try {
    const result = await applyDeploymentConfig({ contents, mode: "merge", allowDelete: false, dryRun, holdMs: 60_000, requireComplete: true })
    const serialized = JSON.stringify(result)
    assert.equal(serialized.includes(CLIENT_SECRET), false, "the result must not contain the OIDC client secret")
    assert.equal(serialized.includes(DOMAIN_TOKEN), false, "the result must not contain the DNS token")
    return result
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

async function rowCount(table: typeof OrganizationTable | typeof SsoConnectionTable | typeof SsoProviderTable | typeof DenInstanceTable
  | typeof AuthUserTable | typeof MemberTable | typeof InvitationTable | typeof TeamTable | typeof AuthAccountTable | typeof AuthSessionTable
  | typeof ConfigChangeRequestTable) {
  const [row] = await db.$primary.select({ n: count() }).from(table)
  return row?.n
}

function cookies(call: Call) {
  return call.headers.getSetCookie().map((entry) => entry.split(";")[0]).join("; ")
}

async function signIn(email: string, role: "admin" | "member", orgId: string) {
  const options = await den.request(null, "GET", OPTIONS_PATH)
  assert.equal(options.status, 200, options.text)
  assert.deepEqual(options.body, {
    organizationName: "Example Co", providers: [{ providerId: PROVIDER_ID, name: "Company SSO", kind: "oidc" }],
  })
  const started = await den.request(null, "POST", "/api/auth/sign-in/sso", { body: { providerId: PROVIDER_ID, callbackURL: `${AUTH_BASE}/` } })
  assert.equal(started.status, 200, started.text)
  const authorize = new URL(text(field(started.body, "url"), "authorization URL"))
  assert.equal(`${authorize.origin}${authorize.pathname}`, `${idp.url}/authorize`)
  assert.equal(authorize.searchParams.get("redirect_uri"), REDIRECT_URL)
  const granted = await fetch(authorize, { redirect: "manual", headers: { "x-fixture-email": email } })
  assert.equal(granted.status, 302, await granted.text())
  const callback = new URL(text(granted.headers.get("location"), "IdP callback URL"))
  const finished = await den.request(null, "GET", `${callback.pathname}${callback.search}`, { headers: { cookie: cookies(started) } })
  assert.equal(finished.status, 302, finished.text)
  const redirected = new URL(text(finished.headers.get("location"), "post-sign-in redirect"), AUTH_BASE)
  assert.equal(redirected.searchParams.get("error"), null, finished.text)
  const cookie = cookies(finished)
  assert.ok(cookie, "the callback sets a session cookie")

  const orgs = await den.request(null, "GET", "/v1/me/orgs", { headers: { cookie } })
  assert.equal(orgs.status, 200, orgs.text)
  assert.deepEqual(list(field(orgs.body, "orgs")).map(({ id, slug, role }) => ({ id, slug, role })), [{ id: orgId, slug: "default", role }])
  return cookie
}

test("a deployment enables OIDC before any human signs in, and the same file still converges after sign-in", async () => {
  assert.equal(await rowCount(OrganizationTable), 0)
  assert.equal(await rowCount(SsoConnectionTable), 0)
  const before = await den.request(null, "GET", OPTIONS_PATH)
  assert.equal(before.status, 404, before.text)
  assert.deepEqual(before.body, { error: "organization_not_found" })

  const configTables = [OrganizationTable, DenInstanceTable, SsoConnectionTable, SsoProviderTable, AuthUserTable,
    MemberTable, InvitationTable, TeamTable, ConfigChangeRequestTable]
  const configCounts = () => Promise.all(configTables.map(rowCount))
  const beforePlan = await configCounts()
  const plan = await runJob(true)
  assert.equal(plan.status, "planned", JSON.stringify(plan))
  assert.equal(plan.changeRequestId, null)
  assert.deepEqual(txtLookups, [TXT_NAME], "plan checks the published TXT record without registering a provider")
  assert.deepEqual(await configCounts(), beforePlan, "plan does not write configuration or create the organization")

  const applied = await runJob(false)
  assert.equal(applied.status, "applied", JSON.stringify(applied))
  assert.ok(applied.warnings.some((warning) => warning.replace(/\.$/, "").endsWith(REDIRECT_URL)),
    `apply names the OIDC redirect URL: ${JSON.stringify(applied)}`)
  const orgId = text(applied.organization?.id, "applied organization id")
  const connections = await db.select({ organizationId: SsoConnectionTable.organizationId, providerId: SsoConnectionTable.providerId,
    status: SsoConnectionTable.status, testStatus: SsoConnectionTable.testStatus }).from(SsoConnectionTable)
  assert.deepEqual(connections, [{ organizationId: orgId, providerId: PROVIDER_ID, status: "enabled", testStatus: "untested" }])
  const providers = await db.select({ providerId: SsoProviderTable.providerId, domainVerified: SsoProviderTable.domainVerified }).from(SsoProviderTable)
  assert.deepEqual(providers, [{ providerId: PROVIDER_ID, domainVerified: true }])

  const members = await db.select({ email: AuthUserTable.email, role: MemberTable.role }).from(MemberTable)
    .innerJoin(AuthUserTable, eq(MemberTable.userId, AuthUserTable.id))
  assert.deepEqual(members, [{ email: DEPLOYMENT_PRINCIPAL_EMAIL, role: "owner" }], "there are no human members before SSO sign-in")
  const invitations = await db.select({ email: InvitationTable.email, role: InvitationTable.role, status: InvitationTable.status }).from(InvitationTable)
    .orderBy(InvitationTable.email)
  assert.deepEqual(invitations, [
    { email: ADMIN_EMAIL, role: "admin", status: "pending" },
    { email: MEMBER_EMAIL, role: "member", status: "pending" },
  ])
  assert.equal(await rowCount(AuthAccountTable), 0)
  assert.equal(await rowCount(AuthSessionTable), 0)

  await signIn(ADMIN_EMAIL, "admin", orgId)

  const requestsAfterApply = await rowCount(ConfigChangeRequestTable)
  assert.equal(requestsAfterApply, 1)
  for (const dryRun of [true, false]) {
    const repeat = await runJob(dryRun)
    assert.equal(repeat.status, "unchanged", `${dryRun ? "repeat plan" : "repeat apply"}: ${JSON.stringify(repeat)}`)
    assert.equal(repeat.changeRequestId, null)
    assert.equal(await rowCount(ConfigChangeRequestTable), requestsAfterApply)
  }
  await signIn(ADMIN_EMAIL, "admin", orgId)

  const cookie = await signIn(MEMBER_EMAIL, "member", orgId)
  const org = await den.request(null, "GET", "/v1/org", { orgId, headers: { cookie } })
  assert.equal(org.status, 200, org.text)
  const teams = await db.select({ id: TeamTable.id, name: TeamTable.name }).from(TeamTable)
  assert.deepEqual(teams.map(({ name }) => name), [TEAM_NAME])
  assert.deepEqual(list(field(org.body, "currentMemberTeams")).map(({ id, name }) => ({ id, name })), teams)
})
