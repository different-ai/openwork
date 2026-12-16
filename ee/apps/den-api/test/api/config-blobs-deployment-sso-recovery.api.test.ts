import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { after, test } from "node:test"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { bootDen, field, list, startFakeHttpServer, text, type Call } from "./harness.js"

const OWNER = "owner@example.test"
const ADMIN = "admin@example.test"
const ISSUER = "https://idp.example.test"
const CLIENT_ID = "client-fixture"
const PROVIDER_ID = "openwork-sso-default"
const CALLBACK = `/api/auth/sso/callback/${PROVIDER_ID}`
const WEB_ORIGIN = "http://localhost:3005"
const TXT_NAME = "_openwork-sso-v1-5988f7d8954b66deaddd6481.example.test"
const SECRET_ENV = "OPENWORK_IMPORT_SSO_COMPANY_CLIENT_SECRET"
const DOMAIN_ENV = "OPENWORK_IMPORT_SSO_COMPANY_DOMAIN_TOKEN"
const fixtureValue = () => randomBytes(24).toString("hex")
const setupCode = fixtureValue()
const domainToken = fixtureValue()
const wrongSecret = fixtureValue()
const correctSecret = fixtureValue()
const replacementSecret = fixtureValue()
const accessToken = fixtureValue()
const signing = await generateKeyPair("RS256")
const jwk = { ...(await exportJWK(signing.publicKey)), kid: "fixture-key", alg: "RS256", use: "sig" }
const profile = { sub: "directory-admin", email: ADMIN, email_verified: true, name: "Directory Admin" }
const tokenResults: Array<"accepted" | "rejected"> = []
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
      ? params.get("client_id") === CLIENT_ID && params.get("client_secret") === correctSecret
      : authorization === `Basic ${Buffer.from(`${CLIENT_ID}:${correctSecret}`).toString("base64")}`
    tokenResults.push(valid ? "accepted" : "rejected")
    if (!valid) return json(401, { error: "invalid_client" })
    const idToken = await new SignJWT({ ...profile, ...(nonce ? { nonce } : {}) })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid }).setIssuer(ISSUER).setAudience(CLIENT_ID)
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
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: setupCode,
  DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST: "OPENWORK_IMPORT_*",
  DEN_BETTER_AUTH_TRUSTED_ORIGINS: `${WEB_ORIGIN},http://127.0.0.1:8790,${idp.url}`,
} })
after(() => den.close())

const { db } = await import("../../src/db.js")
const { applyDeploymentConfig } = await import("../../src/config-blobs/deployment-apply.js")
const { DEPLOYMENT_PRINCIPAL_EMAIL } = await import("../../src/deployment-principal.js")
const { setSsoDomainTxtLookupForTest } = await import("../../src/sso-domain-verification.js")
const { AuthAccountTable, AuthSessionTable, AuthUserTable, OrganizationTable, SsoConnectionTable, SsoProviderTable } = await import("@openwork-ee/den-db/schema")
const { eq } = await import("@openwork-ee/den-db/drizzle")

let txtPresent = true
let txtLookups = 0
setSsoDomainTxtLookupForTest(async (name) => {
  txtLookups += 1
  if (txtPresent && name === TXT_NAME) return [[domainToken]]
  throw Object.assign(new Error("No TXT record"), { code: "ENOTFOUND" })
})
after(() => setSsoDomainTxtLookupForTest(null))

const contents = JSON.stringify({ areas: {
  settings: { "auth-security": { specVersion: 1, items: [{
    key: "company", name: "Company SSO",
    spec: {
      kind: "sso-connection", protocol: "oidc", issuer: ISSUER, domains: ["example.test"], enabled: true,
      oidc: {
        clientId: CLIENT_ID, skipDiscovery: true, tokenEndpointAuthentication: "client_secret_basic",
        authorizationEndpoint: `${idp.url}/authorize`, tokenEndpoint: `${idp.url}/token`,
        jwksEndpoint: `${idp.url}/jwks`, userInfoEndpoint: `${idp.url}/userinfo`,
      },
    },
  }] } },
  members: { people: { specVersion: 1, items: [{ name: profile.name, spec: { email: ADMIN, role: "admin", teams: [] } }] } },
} })

function redact(value: string) {
  return [setupCode, domainToken, wrongSecret, correctSecret, replacementSecret, accessToken]
    .reduce((safe, secret) => safe.replaceAll(secret, "[redacted]"), value)
}

async function job(secret: string, dryRun = false) {
  const previous = { [SECRET_ENV]: process.env[SECRET_ENV], [DOMAIN_ENV]: process.env[DOMAIN_ENV] }
  process.env[SECRET_ENV] = secret
  process.env[DOMAIN_ENV] = domainToken
  try {
    const result = await applyDeploymentConfig({ contents, mode: "merge", allowDelete: false, dryRun, holdMs: 60_000, requireComplete: true })
    const serialized = JSON.stringify(result)
    assert.ok(serialized === redact(serialized), "the job result does not expose a fixture secret")
    return { result, diagnostic: redact(serialized) }
  } finally {
    for (const [name, value] of Object.entries(previous)) {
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
    domainVerified: SsoProviderTable.domainVerified,
    configRevision: SsoConnectionTable.configRevision,
    testStatus: SsoConnectionTable.testStatus,
  }).from(SsoConnectionTable).leftJoin(SsoProviderTable, eq(SsoConnectionTable.providerId, SsoProviderTable.providerId))
  assert.equal(rows.length, 1, "there is exactly one SSO connection")
  const [row] = rows
  assert.ok(row)
  return row
}

function cookies(call: Call) {
  return call.headers.getSetCookie().map((entry) => entry.split(";")[0]).join("; ")
}

async function signIn() {
  const options = await den.request(null, "GET", "/v1/auth/sso-options?organizationSlug=default")
  assert.equal(options.status, 200, redact(options.text))
  assert.deepEqual(list(field(options.body, "providers")).map((entry) => entry.providerId), [PROVIDER_ID])
  const started = await den.request(null, "POST", "/api/auth/sign-in/sso", { body: { providerId: PROVIDER_ID, callbackURL: `${WEB_ORIGIN}/` } })
  assert.equal(started.status, 200, "Den starts an OIDC sign-in")
  const authorize = new URL(text(field(started.body, "url"), "authorization URL"))
  assert.equal(`${authorize.origin}${authorize.pathname}`, `${idp.url}/authorize`)
  const redirectUri = text(authorize.searchParams.get("redirect_uri"), "OIDC redirect URI")
  assert.equal(redirectUri, `${WEB_ORIGIN}${CALLBACK}`)
  const state = text(authorize.searchParams.get("state"), "OIDC state")
  nonce = authorize.searchParams.get("nonce")
  const finished = await den.request(null, "GET", `${new URL(redirectUri).pathname}?${new URLSearchParams({ code: fixtureValue(), state })}`, {
    headers: { cookie: cookies(started) },
  })
  assert.equal(finished.status, 302, redact(finished.text))
  const location = new URL(text(finished.headers.get("location"), "OIDC callback redirect"), WEB_ORIGIN)
  return { call: finished, error: location.searchParams.get("error"), description: location.searchParams.get("error_description") }
}

async function assertAdminSignIn() {
  const finished = await signIn()
  assert.equal(finished.error, null, redact(`OIDC callback error: ${finished.error}: ${finished.description}`))
  const cookie = cookies(finished.call)
  assert.ok(cookie, "the successful callback issues a session cookie")
  const orgs = await den.request(null, "GET", "/v1/me/orgs", { headers: { cookie } })
  assert.equal(orgs.status, 200, redact(orgs.text))
  assert.deepEqual(list(field(orgs.body, "orgs")).map((org) => org.role), ["admin"])
}

test("the deployment job repairs a bad OIDC secret before sign-in, but cannot replace working SSO afterward", async (t) => {
  assert.deepEqual(await db.$primary.select({ id: OrganizationTable.id }).from(OrganizationTable), [], "the installation starts empty")

  const first = await job(wrongSecret)
  assert.equal(first.result.status, "applied", first.diagnostic)
  const initial = await connection()
  assert.equal(initial.status, "enabled")
  assert.equal(initial.providerId, PROVIDER_ID)
  assert.equal(initial.domainVerified, true)
  assert.equal(initial.testStatus, "untested")
  assert.deepEqual(tokenResults, [], "the job has not attempted to authenticate to the IdP")
  t.diagnostic("1. Wrong binding applied and the connection is enabled on a verified domain.")

  const failed = await signIn()
  assert.deepEqual(tokenResults, ["rejected"], redact(`OIDC callback error: ${failed.error}: ${failed.description}`))
  assert.ok(failed.error, "the callback redirects with an error")
  const [users, accounts, sessions] = await Promise.all([
    db.$primary.select({ email: AuthUserTable.email }).from(AuthUserTable),
    db.$primary.select({ id: AuthAccountTable.id }).from(AuthAccountTable),
    db.$primary.select({ id: AuthSessionTable.id }).from(AuthSessionTable),
  ])
  assert.deepEqual(users, [{ email: DEPLOYMENT_PRINCIPAL_EMAIL }], "a failed sign-in creates no human user")
  assert.deepEqual(accounts, [], "a failed sign-in creates no account")
  assert.deepEqual(sessions, [], "a failed sign-in creates no session")
  t.diagnostic(`2. The callback redirected with error=${redact(failed.error)}; only the deployment user exists, with zero accounts and sessions.`)

  const bootstrap = await den.request(null, "GET", "/v1/auth/bootstrap/status")
  assert.equal(bootstrap.status, 200, redact(bootstrap.text))
  assert.equal(field(bootstrap.body, "status"), "available", redact(bootstrap.text))
  t.diagnostic("3. Bootstrap remains available.")

  const plan = await job(correctSecret, true)
  assert.equal(plan.result.status, "planned", plan.diagnostic)
  assert.equal(plan.result.summary?.update, 1, plan.diagnostic)
  assert.equal(plan.result.summary?.create, 0, plan.diagnostic)
  const repair = await job(correctSecret)
  assert.equal(repair.result.status, "applied", repair.diagnostic)
  const repaired = await connection()
  assert.equal(repaired.status, "enabled")
  assert.equal(repaired.domainVerified, true)
  assert.equal(repaired.providerId, PROVIDER_ID)
  assert.equal(repaired.id, initial.id)
  t.diagnostic("4. Plan showed one update; apply re-enabled the same connection and provider ID.")

  await assertAdminSignIn()
  assert.deepEqual(tokenResults, ["rejected", "accepted"])
  t.diagnostic("5. The invited person signed in with role admin.")

  const converged = await job(correctSecret, true)
  assert.equal(converged.result.status, "unchanged", converged.diagnostic)
  t.diagnostic("6. Plan with the repaired binding is unchanged.")

  const beforeRefusal = await connection()
  const refused = await job(replacementSecret)
  assert.equal(refused.result.status, "blocked", refused.diagnostic)
  const blocker = refused.result.blocked.find((entry) => entry.area === "settings.auth-security" && entry.name === "Company SSO")
  assert.ok(blocker?.why.split("; ").some((reason) => reason.startsWith("People have already signed in")), refused.diagnostic)
  assert.equal(refused.result.changeRequestId, null, refused.diagnostic)
  assert.equal(beforeRefusal.status, "enabled")
  assert.deepEqual(await connection(), beforeRefusal)
  await assertAdminSignIn()
  assert.deepEqual(tokenResults, ["rejected", "accepted", "accepted"])
  t.diagnostic("7. The job refused replacement because people have signed in; the working connection was unchanged and admin sign-in still succeeded.")

  txtPresent = false
  const lookupsBefore = txtLookups
  const withoutDns = await job(correctSecret, true)
  assert.equal(withoutDns.result.status, "unchanged", withoutDns.diagnostic)
  assert.equal(txtLookups, lookupsBefore, "an unchanged connection does not trigger a DNS lookup")
  t.diagnostic("8. Plan stayed unchanged with the TXT record removed and did not look up DNS.")
})
