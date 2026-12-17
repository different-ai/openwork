import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { after, test } from "node:test"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { bootDen, field, list, startFakeHttpServer, text, type Call } from "./harness.js"

const OWNER = "owner@example.test"
const ADMIN = "admin@example.test"
const ISSUER = "https://idp.example.test"
const PROVIDER_ID = "openwork-sso-default"
const WEB_ORIGIN = "http://localhost:3005"
const TXT_NAME = "_openwork-sso-v1-5988f7d8954b66deaddd6481.example.test"
const CLIENT_ID_ENV = "OPENWORK_IMPORT_SSO_COMPANY_CLIENT_ID"
const SECRET_ENV = "OPENWORK_IMPORT_SSO_COMPANY_CLIENT_SECRET"
const DOMAIN_ENV = "OPENWORK_IMPORT_SSO_COMPANY_DOMAIN_TOKEN"
const fixtureValue = () => randomBytes(24).toString("hex")
const domainToken = fixtureValue()
const firstSecret = fixtureValue()
const secondSecret = fixtureValue()
const thirdSecret = fixtureValue()
const mistypedSecret = fixtureValue()
const accessToken = fixtureValue()
const signing = await generateKeyPair("RS256")
const jwk = { ...(await exportJWK(signing.publicKey)), kid: "fixture-key", alg: "RS256", use: "sig" }
const profile = { sub: "directory-admin", email: ADMIN, email_verified: true, name: "Directory Admin" }

const accepted = { clientId: "client-one", secret: firstSecret }
let nonce: string | null = null

const idp = await startFakeHttpServer(async (request, body, response) => {
  const json = (status: number, value: unknown) => {
    response.writeHead(status, { "content-type": "application/json" })
    response.end(JSON.stringify(value))
  }
  if (request.url === "/jwks") return json(200, { keys: [jwk] })
  if (request.url === "/userinfo" && request.headers.authorization === `Bearer ${accessToken}`) return json(200, profile)
  if (request.url === "/token" && request.method === "POST") {
    const params = new URLSearchParams(body)
    const authorization = request.headers.authorization
    const valid = authorization === undefined
      ? params.get("client_id") === accepted.clientId && params.get("client_secret") === accepted.secret
      : authorization === `Basic ${Buffer.from(`${accepted.clientId}:${accepted.secret}`).toString("base64")}`
    if (!valid) return json(401, { error: "invalid_client" })
    const idToken = await new SignJWT({ ...profile, ...(nonce ? { nonce } : {}) })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid }).setIssuer(ISSUER).setAudience(accepted.clientId)
      .setIssuedAt().setExpirationTime("5m").sign(signing.privateKey)
    return json(200, { access_token: accessToken, id_token: idToken, token_type: "Bearer", expires_in: 300 })
  }
  return json(404, { error: "not_found" })
})
after(() => idp.close())

const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_DEPLOYMENT: "self_hosted",
  DEN_SINGLE_ORG_NAME: "Example Co",
  DEN_SINGLE_ORG_SLUG: "default",
  DEN_SINGLE_ORG_OWNER_EMAILS: OWNER,
  DEN_BOOTSTRAP_ADMIN_EMAILS: OWNER,
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: fixtureValue(),
  DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST: "OPENWORK_IMPORT_*",
  DEN_BETTER_AUTH_TRUSTED_ORIGINS: `${WEB_ORIGIN},http://127.0.0.1:8790,${idp.url}`,
} })
after(() => den.close())

const { db } = await import("../../src/db.js")
const { applyDeploymentConfig } = await import("../../src/config-blobs/deployment-apply.js")
const { setSsoDomainTxtLookupForTest } = await import("../../src/sso-domain-verification.js")
const { replaceActiveDeploymentSsoCredentials, SsoConnectionMustStayActiveError } = await import("../../src/sso.js")
const { AuthAccountTable, AuthUserTable, OrganizationTable, SsoConnectionTable, SsoProviderTable } = await import("@openwork-ee/den-db/schema")
const { eq } = await import("@openwork-ee/den-db/drizzle")

let txtPresent = true
setSsoDomainTxtLookupForTest(async (name) => {
  if (txtPresent && name === TXT_NAME) return [[domainToken]]
  throw Object.assign(new Error("No TXT record"), { code: "ENOTFOUND" })
})
after(() => setSsoDomainTxtLookupForTest(null))

type FileChange = { issuer?: string; domains?: string[]; scopes?: string[] }

function fileContents(change: FileChange = {}) {
  return JSON.stringify({ areas: {
    settings: { "auth-security": { specVersion: 1, items: [{
      key: "company", name: "Company SSO",
      spec: {
        kind: "sso-connection", protocol: "oidc", issuer: change.issuer ?? ISSUER, domains: change.domains ?? ["example.test"], enabled: true,
        oidc: {
          clientId: "set-by-the-job", skipDiscovery: true, tokenEndpointAuthentication: "client_secret_basic",
          ...(change.scopes ? { scopes: change.scopes } : {}),
          authorizationEndpoint: `${idp.url}/authorize`, tokenEndpoint: `${idp.url}/token`,
          jwksEndpoint: `${idp.url}/jwks`, userInfoEndpoint: `${idp.url}/userinfo`,
        },
      },
    }] } },
    members: { people: { specVersion: 1, items: [{ name: profile.name, spec: { email: ADMIN, role: "admin", teams: [] } }] } },
  } })
}

function redact(value: string) {
  return [domainToken, firstSecret, secondSecret, thirdSecret, mistypedSecret, accessToken].reduce((safe, secret) => safe.replaceAll(secret, "[redacted]"), value)
}

async function job(bindings: { clientId: string; secret: string; domainToken?: string | null }, options: { dryRun?: boolean; change?: FileChange } = {}) {
  const wanted: Record<string, string | undefined> = {
    [CLIENT_ID_ENV]: bindings.clientId,
    [SECRET_ENV]: bindings.secret,
    [DOMAIN_ENV]: bindings.domainToken === null ? undefined : bindings.domainToken ?? domainToken,
  }
  const previous = new Map(Object.keys(wanted).map((name) => [name, process.env[name]]))
  try {
    for (const [name, value] of Object.entries(wanted)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    const result = await applyDeploymentConfig({ contents: fileContents(options.change), mode: "merge", allowDelete: false, dryRun: options.dryRun === true, holdMs: 60_000, requireComplete: true })
    const serialized = JSON.stringify(result)
    assert.ok(serialized === redact(serialized), "the job result does not expose a fixture secret")
    return { result, diagnostic: serialized }
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

async function connection() {
  const rows = await db.$primary.select({
    id: SsoConnectionTable.id,
    providerId: SsoConnectionTable.providerId,
    status: SsoConnectionTable.status,
    issuer: SsoConnectionTable.issuer,
    domain: SsoConnectionTable.domain,
    configRevision: SsoConnectionTable.configRevision,
    domainVerified: SsoProviderTable.domainVerified,
    oidcConfig: SsoProviderTable.oidcConfig,
  }).from(SsoConnectionTable).leftJoin(SsoProviderTable, eq(SsoConnectionTable.providerId, SsoProviderTable.providerId))
  assert.equal(rows.length, 1, "there is exactly one SSO connection")
  const [row] = rows
  assert.ok(row)
  const { oidcConfig, ...rest } = row
  return { ...rest, clientId: field(JSON.parse(oidcConfig ?? "{}"), "clientId") }
}

function cookies(call: Call) {
  return call.headers.getSetCookie().map((entry) => entry.split(";")[0]).join("; ")
}

async function signIn() {
  const started = await den.request(null, "POST", "/api/auth/sign-in/sso", { body: { providerId: PROVIDER_ID, callbackURL: `${WEB_ORIGIN}/` } })
  assert.equal(started.status, 200, "Den starts an OIDC sign-in")
  const authorize = new URL(text(field(started.body, "url"), "authorization URL"))
  const redirectUri = text(authorize.searchParams.get("redirect_uri"), "OIDC redirect URI")
  assert.equal(redirectUri, `${WEB_ORIGIN}/api/auth/sso/callback/${PROVIDER_ID}`)
  const state = text(authorize.searchParams.get("state"), "OIDC state")
  nonce = authorize.searchParams.get("nonce")
  const finished = await den.request(null, "GET", `${new URL(redirectUri).pathname}?${new URLSearchParams({ code: fixtureValue(), state })}`, {
    headers: { cookie: cookies(started) },
  })
  assert.equal(finished.status, 302, redact(finished.text))
  const location = new URL(text(finished.headers.get("location"), "OIDC callback redirect"), WEB_ORIGIN)
  return { clientId: authorize.searchParams.get("client_id"), cookie: cookies(finished), error: location.searchParams.get("error") }
}

async function roles(cookie: string) {
  const orgs = await den.request(null, "GET", "/v1/me/orgs", { headers: { cookie } })
  return { status: orgs.status, roles: list(field(orgs.body, "orgs")).map((org) => org.role) }
}

async function adminAccounts() {
  return db.$primary.select({ userId: AuthAccountTable.userId, accountId: AuthAccountTable.accountId, providerId: AuthAccountTable.providerId })
    .from(AuthAccountTable).innerJoin(AuthUserTable, eq(AuthUserTable.id, AuthAccountTable.userId)).where(eq(AuthUserTable.email, ADMIN))
}

function refusal(result: Awaited<ReturnType<typeof job>>["result"]) {
  return result.blocked.find((entry) => entry.area === "settings.auth-security")?.why ?? ""
}

let firstSession = ""
let firstAccounts: Awaited<ReturnType<typeof adminAccounts>> = []

test("setup: the job enables SSO on a new installation and the invited admin signs in", async () => {
  assert.equal((await job({ clientId: "client-one", secret: firstSecret })).result.status, "applied")
  const signedIn = await signIn()
  assert.equal(signedIn.error, null)
  firstSession = signedIn.cookie
  assert.deepEqual(await roles(firstSession), { status: 200, roles: ["admin"] })
  firstAccounts = await adminAccounts()
  assert.equal(firstAccounts.length, 1)
})

test("a new client secret is applied while people are signed in, and sign-in never turns off", async () => {
  const before = await connection()
  accepted.secret = secondSecret

  const plan = await job({ clientId: "client-one", secret: secondSecret }, { dryRun: true })
  assert.equal(plan.result.status, "planned", plan.diagnostic)
  assert.deepEqual({ update: plan.result.summary?.update, create: plan.result.summary?.create }, { update: 1, create: 0 }, plan.diagnostic)
  assert.deepEqual(await connection(), before, "a plan writes nothing")

  const applied = await job({ clientId: "client-one", secret: secondSecret })
  assert.equal(applied.result.status, "applied", applied.diagnostic)
  const after = await connection()
  assert.deepEqual(
    { id: after.id, providerId: after.providerId, status: after.status, domainVerified: after.domainVerified, clientId: after.clientId },
    { id: before.id, providerId: PROVIDER_ID, status: "enabled", domainVerified: true, clientId: "client-one" },
  )
  assert.notEqual(after.configRevision, before.configRevision, "the stored configuration changed")

  assert.deepEqual(await roles(firstSession), { status: 200, roles: ["admin"] }, "the person who was signed in before the rotation still is")
  const again = await signIn()
  assert.equal(again.error, null, "a new sign-in works with the new secret")
  assert.deepEqual(await roles(again.cookie), { status: 200, roles: ["admin"] })
  assert.deepEqual(await adminAccounts(), firstAccounts, "the same person keeps the same account link")

  const converged = await job({ clientId: "client-one", secret: secondSecret }, { dryRun: true })
  assert.equal(converged.result.status, "unchanged", converged.diagnostic)
  assert.equal(converged.result.changeRequestId, null)
})

test("a new client ID and scopes for the same identity provider are applied in place", async () => {
  const before = await connection()
  accepted.clientId = "client-two"
  accepted.secret = thirdSecret
  const applied = await job({ clientId: "client-two", secret: thirdSecret }, { change: { scopes: ["openid", "email", "profile", "groups"] } })
  assert.equal(applied.result.status, "applied", applied.diagnostic)
  const after = await connection()
  assert.deepEqual(
    { id: after.id, providerId: after.providerId, status: after.status, domainVerified: after.domainVerified, clientId: after.clientId },
    { id: before.id, providerId: PROVIDER_ID, status: "enabled", domainVerified: true, clientId: "client-two" },
  )
  const signedIn = await signIn()
  assert.equal(signedIn.clientId, "client-two", "sign-in is sent to the identity provider with the new client ID")
  assert.equal(signedIn.error, null)
  assert.deepEqual(await adminAccounts(), firstAccounts)
  assert.equal((await job({ clientId: "client-two", secret: thirdSecret }, { dryRun: true, change: { scopes: ["openid", "email", "profile", "groups"] } })).result.status, "unchanged")
  assert.equal((await job({ clientId: "client-two", secret: thirdSecret })).result.status, "applied", "the file's own scopes are restored")
})

test("a mistyped secret stops new sign-ins only, and the next run repairs it", async () => {
  const applied = await job({ clientId: "client-two", secret: mistypedSecret })
  assert.equal(applied.result.status, "applied", "the job cannot know a secret is wrong")
  assert.equal((await connection()).status, "enabled")
  assert.ok((await signIn()).error, "a new sign-in fails at the identity provider")
  assert.deepEqual(await roles(firstSession), { status: 200, roles: ["admin"] }, "people already signed in keep working")

  assert.equal((await job({ clientId: "client-two", secret: thirdSecret })).result.status, "applied")
  assert.equal((await signIn()).error, null)
})

test("the operator's DNS record is checked on every credential change", async () => {
  const before = await connection()
  txtPresent = false
  try {
    for (const dryRun of [true, false]) {
      const blocked = await job({ clientId: "client-two", secret: fixtureValue() }, { dryRun })
      assert.equal(blocked.result.status, "blocked", blocked.diagnostic)
      assert.match(refusal(blocked.result), new RegExp(`${DOMAIN_ENV}.*${TXT_NAME.replaceAll(".", "\\.")}`))
      assert.equal(blocked.result.changeRequestId, null)
    }
    assert.equal((await job({ clientId: "client-two", secret: thirdSecret }, { dryRun: true })).result.status, "unchanged", "an unchanged file needs no record")
  } finally {
    txtPresent = true
  }
  const unbound = await job({ clientId: "client-two", secret: fixtureValue(), domainToken: null })
  assert.equal(unbound.result.status, "blocked", unbound.diagnostic)
  assert.match(refusal(unbound.result), new RegExp(`${DOMAIN_ENV} is not set`))
  assert.deepEqual(await connection(), before, "nothing was written")
})

test("a different identity provider or different domains are still refused once people have signed in", async () => {
  const before = await connection()
  const otherDomains = await job({ clientId: "client-two", secret: thirdSecret }, { change: { domains: ["example.test", "other.example.test"] } })
  assert.equal(otherDomains.result.status, "blocked", otherDomains.diagnostic)
  assert.match(refusal(otherDomains.result), /People have already signed in/)

  const otherProvider = await job({ clientId: "client-two", secret: thirdSecret }, { change: { issuer: "https://other-idp.example.test" } })
  assert.equal(otherProvider.result.status, "blocked", otherProvider.diagnostic)
  assert.equal(otherProvider.result.changeRequestId, null)

  assert.deepEqual(await connection(), before, "the working connection is untouched")
  assert.equal((await signIn()).error, null)
})

test("with Require SSO on, credentials are still updated because sign-in never turns off", async () => {
  const [organization] = await db.$primary.select({ id: OrganizationTable.id, metadata: OrganizationTable.metadata }).from(OrganizationTable)
  assert.ok(organization)
  await db.update(OrganizationTable).set({ metadata: { ...organization.metadata, requireSso: true } }).where(eq(OrganizationTable.id, organization.id))
  try {
    accepted.secret = firstSecret
    const applied = await job({ clientId: "client-two", secret: firstSecret })
    assert.equal(applied.result.status, "applied", applied.diagnostic)
    assert.equal((await connection()).status, "enabled")
    assert.equal((await signIn()).error, null)
  } finally {
    await db.update(OrganizationTable).set({ metadata: organization.metadata }).where(eq(OrganizationTable.id, organization.id))
  }
})

test("outside the deployment job the in-place update is refused", async () => {
  const before = await connection()
  const [stored] = await db.$primary.select().from(SsoConnectionTable)
  assert.ok(stored)
  await assert.rejects(replaceActiveDeploymentSsoCredentials({
    kind: "oidc", issuer: stored.issuer, domain: stored.domain, clientId: "client-three", clientSecret: fixtureValue(),
    organizationId: stored.organizationId, organizationSlug: "default", headers: new Headers(), target: stored,
  }), SsoConnectionMustStayActiveError)
  assert.deepEqual(await connection(), before)
  assert.equal((await db.$primary.select({ id: SsoProviderTable.id }).from(SsoProviderTable)).length, 1, "no draft provider is left behind")
})
