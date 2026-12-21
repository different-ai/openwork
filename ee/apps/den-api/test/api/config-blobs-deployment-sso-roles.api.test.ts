import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { after, before, test } from "node:test"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { bootDen, field, list, startFakeHttpServer, text, type Call } from "./harness.js"

const ISSUER = "https://idp.example.test"
const CLIENT_ID = "company-oidc-fixture"
const WEB_ORIGIN = "http://localhost:3005"
const PROVIDER_ID = "openwork-sso-default"
const OWNER = "owner@example.test"
const ADMIN = "admin@example.test"
const WORKER = "worker@example.test"
const TXT_NAME = "_openwork-sso-v1-5988f7d8954b66deaddd6481.example.test"

const signing = await generateKeyPair("RS256")
const jwk = { ...(await exportJWK(signing.publicKey)), kid: "fixture-key", alg: "RS256", use: "sig" }
const assertions = new Map<string, { email: string; nonce: string | null }>()
const idp = await startFakeHttpServer(async (request, body, response) => {
  const json = (status: number, value: unknown) => {
    response.statusCode = status
    response.setHeader("content-type", "application/json")
    response.end(JSON.stringify(value))
  }
  if (request.url === "/jwks") return json(200, { keys: [jwk] })
  if (request.url === "/token") {
    const code = new URLSearchParams(body).get("code") ?? ""
    const assertion = assertions.get(code)
    if (!assertion) return json(400, { error: "invalid_grant" })
    const idToken = await new SignJWT({ email: assertion.email, email_verified: true, nonce: assertion.nonce })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
      .setIssuer(ISSUER).setAudience(CLIENT_ID).setSubject(`directory:${assertion.email}`)
      .setIssuedAt().setExpirationTime("5m").sign(signing.privateKey)
    return json(200, { access_token: code, token_type: "Bearer", expires_in: 300, id_token: idToken })
  }
  if (request.url === "/userinfo") {
    const assertion = assertions.get(request.headers.authorization?.slice("Bearer ".length) ?? "")
    if (!assertion) return json(401, { error: "invalid_token" })
    return json(200, { sub: `directory:${assertion.email}`, email: assertion.email, email_verified: true, name: "Directory Person" })
  }
  return json(404, { error: "not_found" })
})
after(() => idp.close())

const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_DEPLOYMENT: "self_hosted",
  DEN_SINGLE_ORG_NAME: "Example Company",
  DEN_SINGLE_ORG_SLUG: "default",
  DEN_SINGLE_ORG_OWNER_EMAILS: OWNER,
  DEN_BOOTSTRAP_ADMIN_EMAILS: OWNER,
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: randomBytes(24).toString("hex"),
  DEN_BETTER_AUTH_TRUSTED_ORIGINS: `${WEB_ORIGIN},http://127.0.0.1:8790,${idp.url}`,
  DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST: "OPENWORK_IMPORT_*",
} })
after(() => den.close())

const { applyDeploymentConfig } = await import("../../src/config-blobs/deployment-apply.js")
const { setSsoDomainTxtLookupForTest } = await import("../../src/sso-domain-verification.js")
const { DEPLOYMENT_PRINCIPAL_EMAIL } = await import("../../src/deployment-principal.js")
const { db } = await import("../../src/db.js")
const { AuthAccountTable, AuthSessionTable, AuthUserTable, MemberTable, OrganizationTable } = await import("@openwork-ee/den-db/schema")
const { and, eq, isNull } = await import("@openwork-ee/den-db/drizzle")

let organizationId: typeof OrganizationTable.$inferSelect.id

before(async () => {
  const domainToken = randomBytes(24).toString("hex")
  const clientSecret = randomBytes(24).toString("hex")
  const bindings = {
    OPENWORK_IMPORT_SSO_COMPANY_CLIENT_SECRET: clientSecret,
    OPENWORK_IMPORT_SSO_COMPANY_DOMAIN_TOKEN: domainToken,
  }
  const previous = Object.keys(bindings).map((name) => [name, process.env[name]] as const)
  setSsoDomainTxtLookupForTest(async (name) => {
    if (name === TXT_NAME) return [[domainToken]]
    throw Object.assign(new Error("TXT record not found"), { code: "ENOTFOUND" })
  })
  Object.assign(process.env, bindings)
  try {
    const result = await applyDeploymentConfig({
      contents: JSON.stringify({ areas: {
        settings: { "auth-security": { specVersion: 1, items: [{
          key: "company", name: "Company SSO",
          spec: {
            kind: "sso-connection", protocol: "oidc", issuer: ISSUER, domains: ["example.test"], enabled: true,
            oidc: {
              clientId: CLIENT_ID, skipDiscovery: true, authorizationEndpoint: `${idp.url}/authorize`,
              tokenEndpoint: `${idp.url}/token`, jwksEndpoint: `${idp.url}/jwks`, userInfoEndpoint: `${idp.url}/userinfo`,
            },
          },
        }] } },
        members: { people: { specVersion: 1, items: [{ name: "Invited Admin", spec: { email: ADMIN, role: "admin", teams: [] } }] } },
      } }),
      mode: "merge", allowDelete: false, dryRun: false, holdMs: 60_000, requireComplete: true,
    })
    const diagnostics = JSON.stringify({ blocked: result.blocked, skipped: result.skipped, errors: result.errors })
      .replaceAll(clientSecret, "[redacted]").replaceAll(domainToken, "[redacted]")
    assert.equal(result.status, "applied", diagnostics)
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    setSsoDomainTxtLookupForTest(null)
  }

  const orgs = await db.$primary.select({ id: OrganizationTable.id, slug: OrganizationTable.slug }).from(OrganizationTable)
  assert.deepEqual(orgs.map(({ slug }) => slug), ["default"])
  organizationId = orgs[0].id
  const options = await den.request(null, "GET", "/v1/auth/sso-options?organizationSlug=default")
  assert.equal(options.status, 200)
  assert.deepEqual(list(field(options.body, "providers")).map(({ providerId }) => providerId), [PROVIDER_ID])
})

function cookies(call: Call) {
  return call.headers.getSetCookie().map((entry) => entry.split(";")[0]).join("; ")
}

async function signIn(email: string) {
  const started = await den.request(null, "POST", "/api/auth/sign-in/sso", { body: {
    providerId: PROVIDER_ID, callbackURL: `${WEB_ORIGIN}/`,
  } })
  assert.equal(started.status, 200, "SSO start should return an authorization URL")
  const authorize = new URL(text(field(started.body, "url"), "authorization URL"))
  const redirect = new URL(text(authorize.searchParams.get("redirect_uri"), "redirect URI"))
  assert.equal(redirect.href, `${WEB_ORIGIN}/api/auth/sso/callback/${PROVIDER_ID}`)
  const code = randomUUID()
  assertions.set(code, { email, nonce: authorize.searchParams.get("nonce") })
  try {
    const query = new URLSearchParams({ code, state: text(authorize.searchParams.get("state"), "state") })
    return await den.request(null, "GET", `${redirect.pathname}?${query}`, { headers: { cookie: cookies(started) } })
  } finally {
    assertions.delete(code)
  }
}

function expectCallback(call: Call, error: string | null) {
  const location = call.headers.get("location")
  assert.equal(call.status, 302, "the SSO callback redirects")
  const redirect = new URL(text(location, "callback redirect"), WEB_ORIGIN)
  assert.equal(redirect.searchParams.get("error"), error, `SSO callback redirected to ${redirect.origin}${redirect.pathname}`)
}

async function assertRole(callback: Call, role: "member" | "admin" | "owner") {
  const cookie = cookies(callback)
  assert.ok(cookie, "the successful callback sets a session cookie")
  const response = await den.request(null, "GET", "/v1/me/orgs", { headers: { cookie } })
  assert.equal(response.status, 200, "the callback session can list its organizations")
  assert.deepEqual(list(field(response.body, "orgs")).map(({ id, role, isActive }) => ({ id, role, isActive })),
    [{ id: organizationId, role, isActive: true }])
  assert.equal(field(response.body, "activeOrgId"), organizationId)
}

function sessionOrganizations(email: string) {
  return db.$primary.select({ activeOrganizationId: AuthSessionTable.activeOrganizationId }).from(AuthSessionTable)
    .innerJoin(AuthUserTable, eq(AuthUserTable.id, AuthSessionTable.userId)).where(eq(AuthUserTable.email, email))
}

function activeOwnerEmails() {
  return db.$primary.select({ email: AuthUserTable.email }).from(MemberTable)
    .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(eq(MemberTable.organizationId, organizationId), eq(MemberTable.role, "owner"), isNull(MemberTable.removedAt)))
    .orderBy(AuthUserTable.email)
}

// Refuse the outsider first, then exercise member and invitation paths before any human owns the org;
// the listed owner claims it next, followed by a second member and the deployment-identity check.
test("an outside-domain assertion is refused without creating a user or membership", async () => {
  const email = "stranger@other.test"
  const membershipIds = () => db.$primary.select({ id: MemberTable.id }).from(MemberTable).orderBy(MemberTable.id)
  const before = await membershipIds()
  expectCallback(await signIn(email), "email_outside_sso_domain")
  assert.deepEqual(await db.$primary.select({ id: AuthUserTable.id }).from(AuthUserTable).where(eq(AuthUserTable.email, email)), [])
  assert.deepEqual(await membershipIds(), before)
})

test("an uninvited employee joins as member before there is a human owner", async () => {
  assert.deepEqual(await activeOwnerEmails(), [{ email: DEPLOYMENT_PRINCIPAL_EMAIL }])
  const callback = await signIn(WORKER)
  expectCallback(callback, null)
  // The callback creates the session before JIT provisioning; listing orgs can hydrate it.
  const initialSession = await sessionOrganizations(WORKER)
  await assertRole(callback, "member")
  assert.deepEqual(initialSession, [{ activeOrganizationId: null }])
  assert.deepEqual(await sessionOrganizations(WORKER), [{ activeOrganizationId: organizationId }])
})

test("the invited employee joins as admin", async () => {
  const callback = await signIn(ADMIN)
  expectCallback(callback, null)
  await assertRole(callback, "admin")
})

test("the uninvited owner-list employee becomes the first human owner", async () => {
  assert.deepEqual(await activeOwnerEmails(), [{ email: DEPLOYMENT_PRINCIPAL_EMAIL }])
  const callback = await signIn(OWNER)
  expectCallback(callback, null)
  await assertRole(callback, "owner")
})

test("another employee outside the owner list is a member after the owner joins", async () => {
  const callback = await signIn("second-worker@example.test")
  expectCallback(callback, null)
  await assertRole(callback, "member")
})

test("the deployment identity stays owner without a sign-in account", async () => {
  const [identity] = await db.$primary.select({ id: AuthUserTable.id }).from(AuthUserTable)
    .where(eq(AuthUserTable.email, DEPLOYMENT_PRINCIPAL_EMAIL))
  assert.ok(identity, "the deployment identity still exists")
  const owners = (await activeOwnerEmails()).map(({ email }) => email).sort()
  assert.deepEqual(owners, [DEPLOYMENT_PRINCIPAL_EMAIL, OWNER].sort())
  assert.deepEqual(await db.$primary.select({ id: AuthAccountTable.id }).from(AuthAccountTable)
    .where(eq(AuthAccountTable.userId, identity.id)), [])
})
