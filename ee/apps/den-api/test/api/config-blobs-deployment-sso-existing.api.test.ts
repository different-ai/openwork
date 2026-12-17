import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { after, test } from "node:test"
import { bootDen, field, isRecord, list, text, type Call, type Method, type Session } from "./harness.js"

const OWNER = "owner@example.test"
const SETUP_CODE = randomBytes(18).toString("base64url")
const SECRET_BINDING = "OPENWORK_IMPORT_SSO_CLIENT_SECRET"
const CLIENT_ID_BINDING = "OPENWORK_IMPORT_SSO_COMPANY_CLIENT_ID"
const DOMAIN_BINDING = "OPENWORK_IMPORT_SSO_COMPANY_DOMAIN_TOKEN"
const CLIENT_SECRET = randomBytes(24).toString("hex")
const CLIENT_ID = "dashboard-client"
const ISSUER = "https://idp.example.test"
const AREA = "settings.auth-security"
const UPDATED_NAME = "Renamed Company SSO"
const registration = {
  name: "Company SSO",
  issuer: ISSUER,
  domain: "example.test",
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  skipDiscovery: true,
  authorizationEndpoint: `${ISSUER}/authorize`,
  tokenEndpoint: `${ISSUER}/token`,
  jwksEndpoint: `${ISSUER}/jwks`,
}

const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_DEPLOYMENT: "self_hosted",
  DEN_SINGLE_ORG_NAME: "Example Co",
  DEN_SINGLE_ORG_SLUG: "default",
  DEN_SINGLE_ORG_OWNER_EMAILS: OWNER,
  DEN_BOOTSTRAP_ADMIN_EMAILS: OWNER,
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: SETUP_CODE,
  DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST: "OPENWORK_IMPORT_*",
} })

const { applyDeploymentConfig } = await import("../../src/config-blobs/deployment-apply.js")
const { db } = await import("../../src/db.js")
const { setSsoDomainTxtLookupForTest } = await import("../../src/sso-domain-verification.js")
const { buildOrganizationSsoProviderId, isDeploymentSsoProviderId } = await import("../../src/sso.js")
const { normalizeDenTypeId } = await import("@openwork-ee/utils/typeid")
const { AuthSessionTable, SsoConnectionTable, SsoProviderTable } = await import("@openwork-ee/den-db/schema")
const { eq } = await import("@openwork-ee/den-db/drizzle")

after(async () => {
  setSsoDomainTxtLookupForTest(null)
  await den.close()
})

let owner: Session
let orgId: string
let connectionId: string
let providerId: string
let redirectUrl: string
let exportedItem: Record<string, unknown>
let dashboardRecord: { name: string; value: string }

function asOwner(method: Method, path: string, body?: unknown) {
  assert.ok(owner && orgId, "the setup-code owner is signed in")
  return den.as(owner, orgId)(method, path, body)
}

function expectStatus(call: Call, status: number, label: string) {
  const error = { error: field(call.body, "error"), message: field(call.body, "message"), details: field(call.body, "details") }
  assert.equal(call.status, status, `${label}: ${JSON.stringify(error).replaceAll(CLIENT_SECRET, "[redacted]").replaceAll(SETUP_CODE, "[redacted]")}`)
}

function connectionPath() {
  assert.ok(connectionId, "the dashboard connection exists")
  return `/v1/sso/connections/${connectionId}`
}

function identity(connection: unknown) {
  return {
    id: field(connection, "id"),
    providerId: field(connection, "providerId"),
    redirectUrl: field(connection, "redirectUrl"),
  }
}

async function assertReady() {
  const loaded = await asOwner("GET", connectionPath())
  expectStatus(loaded, 200, "read dashboard connection")
  const connection = field(loaded.body, "connection")
  assert.deepEqual(identity(connection), { id: connectionId, providerId, redirectUrl })
  assert.equal(field(connection, "status"), "enabled")
  assert.equal(field(connection, "domainVerified"), true)
  const options = await den.request(null, "GET", "/v1/auth/sso-options?organizationSlug=default")
  expectStatus(options, 200, "public SSO options")
  assert.deepEqual(list(field(options.body, "providers")).map((option) => option.providerId), [providerId])
}

async function verifyAndEnable(saved: Call) {
  const path = connectionPath()
  const challenge = text(field(saved.body, "domainVerificationToken"), "server-issued DNS value")
  const dnsName = text(field(saved.body, "connection", "domainVerificationDnsName"), "DNS record name")
  dashboardRecord = { name: dnsName, value: challenge }
  const queried: string[] = []
  setSsoDomainTxtLookupForTest(async (name) => {
    queried.push(name)
    if (name === dnsName) return [[challenge]]
    throw Object.assign(new Error("TXT record not found"), { code: "ENOTFOUND" })
  })
  const verified = await asOwner("POST", `${path}/verify-domain`, {})
  expectStatus(verified, 204, "prove the domain")
  assert.deepEqual(queried, [dnsName])

  // Fixture for a completed test sign-in at the current revision; the dashboard still performs the enable.
  const id = normalizeDenTypeId("ssoConnection", connectionId)
  const [current] = await db.$primary.select({ revision: SsoConnectionTable.configRevision })
    .from(SsoConnectionTable).where(eq(SsoConnectionTable.id, id)).limit(1)
  assert.ok(current?.revision, "the saved connection has a revision")
  await db.update(SsoConnectionTable).set({
    testStatus: "succeeded", lastTestedRevision: current.revision, lastTestedAt: new Date(),
  }).where(eq(SsoConnectionTable.id, id))
  expectStatus(await asOwner("POST", `${path}/enable`, {}), 204, "enable the tested connection")
  await assertReady()
}

async function job(blob: unknown, dryRun: boolean, clientId?: string, dnsValue?: string) {
  const bindings = { [SECRET_BINDING]: CLIENT_SECRET, [CLIENT_ID_BINDING]: clientId, [DOMAIN_BINDING]: dnsValue }
  const previous = new Map(Object.keys(bindings).map((name) => [name, process.env[name]]))
  try {
    for (const [name, value] of Object.entries(bindings)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    const contents = JSON.stringify(blob)
    assert.equal(contents.includes(CLIENT_SECRET), false, "the config file contains no client secret value")
    const result = await applyDeploymentConfig({ contents, mode: "merge", allowDelete: false, dryRun, holdMs: 60_000, requireComplete: true })
    assert.equal(JSON.stringify(result).includes(CLIENT_SECRET), false, "the job result contains no client secret value")
    return result
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

async function storedClientId() {
  const [provider] = await db.$primary.select({ oidc: SsoProviderTable.oidcConfig })
    .from(SsoProviderTable).where(eq(SsoProviderTable.providerId, providerId)).limit(1)
  assert.ok(provider?.oidc, "the dashboard provider still has OIDC configuration")
  return field(JSON.parse(provider.oidc), "clientId")
}

test("1. setup-code sign-up and sign-in make the first person owner", async () => {
  const status = await den.request(null, "GET", "/v1/auth/bootstrap/status")
  expectStatus(status, 200, "bootstrap status")
  assert.equal(field(status.body, "status"), "available")
  const verified = await den.request(null, "POST", "/v1/auth/bootstrap/verify", { body: { email: OWNER, code: SETUP_CODE } })
  expectStatus(verified, 200, "verify setup code")
  const signedUp = await den.request(null, "POST", "/api/auth/sign-up/email", { body: {
    email: OWNER, name: "Platform Admin", password: den.password, bootstrapGrant: text(field(verified.body, "grant"), "setup grant"),
  } })
  expectStatus(signedUp, 200, "sign up with setup grant")
  const signedIn = await den.signIn(OWNER)
  expectStatus(signedIn, 200, "sign in as the first person")
  owner = {
    token: text(field(signedIn.body, "token"), "owner session token"),
    cookie: text(signedIn.headers.get("set-cookie")?.split(";")[0]?.trim(), "owner session cookie"),
    email: OWNER,
    name: "Platform Admin",
    userId: text(field(signedIn.body, "user", "id"), "owner user id"),
  }
  const orgs = await den.request(owner.token, "GET", "/v1/me/orgs")
  expectStatus(orgs, 200, "list owner organizations")
  const memberships = list(field(orgs.body, "orgs"))
  assert.deepEqual(memberships.map((org) => org.role), ["owner"])
  orgId = text(memberships[0]?.id, "organization id")
})

test("2. the owner registers, verifies and enables dashboard OIDC with the organization-ID callback", async () => {
  const saved = await asOwner("POST", "/v1/sso/oidc", registration)
  expectStatus(saved, 201, "register dashboard OIDC")
  connectionId = text(field(saved.body, "connection", "id"), "connection id")
  providerId = text(field(saved.body, "connection", "providerId"), "provider id")
  redirectUrl = text(field(saved.body, "connection", "redirectUrl"), "redirect URL")
  assert.equal(providerId, `openwork-sso-${orgId}`)
  assert.match(providerId, /^openwork-sso-org_/)
  assert.equal(redirectUrl, `http://localhost:3005/api/auth/sso/callback/${providerId}`)
  assert.equal(field(saved.body, "connection", "domainVerified"), false)
  await verifyAndEnable(saved)
})

test("3. the owner's own export with the same bound secret plans unchanged", async () => {
  const exported = await asOwner("GET", "/v1/config-blobs/export")
  expectStatus(exported, 200, "export configuration as owner")
  assert.equal(exported.text.includes(CLIENT_SECRET), false, "the export redacts the client secret")
  const auth = field(exported.body, "areas", "settings", "auth-security")
  const item = list(field(auth, "items")).find((entry) => field(entry, "spec", "kind") === "sso-connection")
  assert.ok(item, "the export includes the dashboard connection")
  assert.equal(item.id, connectionId)
  assert.equal(field(item, "spec", "enabled"), true)
  const oidc = field(item, "spec", "oidc")
  assert.ok(isRecord(oidc), "the exported connection has OIDC configuration")
  assert.equal(field(oidc, "clientSecret", "set"), true)
  const secretId = text(field(oidc, "clientSecret", "$secret"), "redacted secret id")
  oidc.clientSecret = { $secret: secretId, env: SECRET_BINDING }
  exportedItem = item

  const planned = await job(exported.body, true)
  await assertReady()
  assert.equal(planned.status, "unchanged", JSON.stringify(planned))
  assert.equal(planned.changeRequestId, null)
})

test("4. a dashboard configuration edit retains the existing connection and callback", async () => {
  const edited = await asOwner("POST", `${connectionPath()}/oidc`, { ...registration, name: UPDATED_NAME })
  expectStatus(edited, 201, "edit dashboard OIDC configuration")
  const connection = field(edited.body, "connection")
  assert.equal(field(connection, "name"), UPDATED_NAME)
  assert.deepEqual(identity(connection), { id: connectionId, providerId, redirectUrl })
  await verifyAndEnable(edited)
})

test("5. the organization-ID callback is not a deployment ID", () => {
  assert.equal(providerId, buildOrganizationSsoProviderId(normalizeDenTypeId("organization", orgId)))
  assert.equal(isDeploymentSsoProviderId(providerId), false)
  assert.equal(isDeploymentSsoProviderId("openwork-sso-default"), true)
})

function keyedContents() {
  assert.ok(exportedItem, "the job uses a copy of the dashboard export")
  return { areas: { settings: { "auth-security": { specVersion: 1, items: [
    { ...exportedItem, key: "company", name: UPDATED_NAME },
  ] } } } }
}

test("6. a keyed client ID override is blocked while the job has no DNS value for the domain", async () => {
  assert.ok((await db.$primary.select({ id: AuthSessionTable.id }).from(AuthSessionTable).limit(1)).length, "a human sign-in is recorded")
  assert.equal(await storedClientId(), CLIENT_ID)
  const blocked = await job(keyedContents(), false, "rotated-dashboard-client")
  assert.equal(await storedClientId(), CLIENT_ID)
  await assertReady()
  assert.equal(blocked.status, "blocked", JSON.stringify(blocked))
  assert.equal(blocked.changeRequestId, null)
  const refusal = blocked.blocked.find((entry) => entry.area === AREA && entry.name === UPDATED_NAME)
  assert.ok(refusal, JSON.stringify(blocked))
  assert.ok(refusal.why.includes(`${DOMAIN_BINDING} is not set`), JSON.stringify(blocked))
})

test("7. with the operator's own DNS value published and bound, the client ID is replaced on the same enabled dashboard connection", async () => {
  const operatorValue = randomBytes(24).toString("hex")
  setSsoDomainTxtLookupForTest(async (name) => {
    if (name === dashboardRecord.name) return [[dashboardRecord.value], [operatorValue]]
    throw Object.assign(new Error("TXT record not found"), { code: "ENOTFOUND" })
  })
  const applied = await job(keyedContents(), false, "rotated-dashboard-client", operatorValue)
  assert.equal(JSON.stringify(applied).includes(operatorValue), false, "the job result does not contain the DNS value")
  assert.equal(applied.status, "applied", JSON.stringify(applied))
  assert.equal(await storedClientId(), "rotated-dashboard-client")
  await assertReady()
  assert.equal((await job(keyedContents(), true, "rotated-dashboard-client", operatorValue)).status, "unchanged")
})
