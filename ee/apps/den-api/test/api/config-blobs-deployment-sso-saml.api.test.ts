import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { after, test } from "node:test"
import { bootDen, field, list, text, type Call } from "./harness.js"
import { samlIdentityProvider } from "./saml-idp.js"

const AUTH_BASE = "http://localhost:3005"
const ISSUER = "https://idp.example.test/saml"
const ENTRY_POINT = "https://idp.example.test/saml/login"
const OWNER_EMAIL = "owner@example.test"
const ADMIN_EMAIL = "admin@example.test"
const PROVIDER_ID = "openwork-sso-default"
const ACS_URL = `${AUTH_BASE}/api/auth/sso/saml2/sp/acs/${PROVIDER_ID}`
const TXT_NAME = "_openwork-sso-v1-5988f7d8954b66deaddd6481.example.test"
const txtValue = randomBytes(24).toString("hex")
const idp = samlIdentityProvider()
const renewedIdp = samlIdentityProvider()

const den = await bootDen({ env: {
  BETTER_AUTH_URL: AUTH_BASE,
  DEN_DEPLOYMENT: "self_hosted",
  DEN_ORG_MODE: "single_org",
  DEN_SINGLE_ORG_NAME: "Example Co",
  DEN_SINGLE_ORG_SLUG: "default",
  DEN_SINGLE_ORG_OWNER_EMAILS: OWNER_EMAIL,
  DEN_BOOTSTRAP_ADMIN_EMAILS: OWNER_EMAIL,
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: randomBytes(18).toString("base64url"),
  DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST: "OPENWORK_IMPORT_*",
} })

const { applyDeploymentConfig, ensureDeploymentCaller } = await import("../../src/config-blobs/deployment-apply.js")
const { exportBlob } = await import("../../src/config-blobs/service.js")
const { db } = await import("../../src/db.js")
const { setSsoDomainTxtLookupForTest } = await import("../../src/sso-domain-verification.js")
const { count } = await import("@openwork-ee/den-db/drizzle")
const { AuthAccountTable, AuthSessionTable, AuthUserTable, AuthVerificationTable, ConfigChangeRequestTable,
  DenInstanceTable, InvitationTable, MemberTable, OrganizationTable, SsoConnectionTable, SsoProviderTable,
} = await import("@openwork-ee/den-db/schema")

setSsoDomainTxtLookupForTest(async (name) => {
  if (name === TXT_NAME) return [[txtValue]]
  throw Object.assign(new Error("TXT record not found"), { code: "ENOTFOUND" })
})
after(async () => {
  setSsoDomainTxtLookupForTest(null)
  await den.close()
})

const contents = JSON.stringify({ areas: {
  settings: { "auth-security": { specVersion: 1, items: [{
    key: "company",
    name: "Company SSO",
    spec: { kind: "sso-connection", protocol: "saml", issuer: ISSUER, domains: ["example.test"], enabled: true },
  }] } },
  members: { people: { specVersion: 1, items: [{
    name: "Example Admin", spec: { email: ADMIN_EMAIL, role: "admin", teams: [] },
  }] } },
} })

async function runJob(dryRun: boolean, includeCert = true, cert = idp.cert) {
  const bindings = {
    OPENWORK_IMPORT_SSO_COMPANY_ENTRY_POINT: ENTRY_POINT,
    OPENWORK_IMPORT_SSO_COMPANY_CERT: includeCert ? cert.trim() : undefined,
    OPENWORK_IMPORT_SSO_COMPANY_DOMAIN_TOKEN: txtValue,
  }
  const previous = Object.keys(bindings).map((name) => [name, process.env[name]] as const)
  try {
    for (const [name, value] of Object.entries(bindings)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    const result = await applyDeploymentConfig({ contents, mode: "merge", allowDelete: false, dryRun, holdMs: 60_000, requireComplete: true })
    assert.ok(!JSON.stringify(result).includes(txtValue), "the job result never includes the TXT value")
    return result
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

const tables = {
  accounts: AuthAccountTable, sessions: AuthSessionTable, users: AuthUserTable, verifications: AuthVerificationTable,
  changeRequests: ConfigChangeRequestTable, instance: DenInstanceTable, invitations: InvitationTable, members: MemberTable,
  organizations: OrganizationTable, connections: SsoConnectionTable, providers: SsoProviderTable,
}
async function rowCounts() {
  const entries = await Promise.all(Object.entries(tables).map(async ([name, table]) => {
    const [row] = await db.$primary.select({ rows: count() }).from(table)
    return [name, row?.rows] as const
  }))
  return Object.fromEntries(entries)
}

function cookies(call: Call) {
  return call.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ")
}

test("a missing SAML signing certificate is refused before writing deployment configuration", async () => {
  const before = await rowCounts()
  assert.equal(before.organizations, 0, "the installation starts without an organization")

  const result = await runJob(false, false)
  const refusal = result.blocked.map(({ why }) => why).concat(result.errors).join("; ")
  assert.equal(result.status, "blocked", refusal)
  assert.match(refusal, /signing certificate|OPENWORK_IMPORT_SSO_COMPANY_CERT/i)
  assert.deepEqual({ organization: result.organization?.slug ?? null, createdChangeRequest: result.changeRequestId !== null,
    rows: await rowCounts(),
  }, { organization: null, createdChangeRequest: false, rows: before }, `the missing certificate must be refused without writes: ${refusal}`)
})

test("deployment enables SAML from its bindings and exports the configured ACS URL", async () => {
  const plan = await runJob(true)
  assert.equal(plan.status, "planned", JSON.stringify(plan))
  assert.equal(plan.changeRequestId, null)

  const result = await runJob(false)
  assert.equal(result.status, "applied", JSON.stringify(result))
  assert.ok(result.warnings.some((message) => message.includes("identity provider") && message.includes("ACS") && message.includes(ACS_URL)),
    `apply must advertise the ACS URL ${ACS_URL}: ${JSON.stringify(result.warnings)}`)

  const connections = await db.$primary.select({ kind: SsoConnectionTable.kind, issuer: SsoConnectionTable.issuer,
    status: SsoConnectionTable.status, testStatus: SsoConnectionTable.testStatus, providerId: SsoConnectionTable.providerId,
  }).from(SsoConnectionTable)
  assert.deepEqual(connections, [{ kind: "saml", issuer: ISSUER, status: "enabled", testStatus: "untested", providerId: PROVIDER_ID }])

  const [provider] = await db.$primary.select({ providerId: SsoProviderTable.providerId, domainVerified: SsoProviderTable.domainVerified,
    samlConfig: SsoProviderTable.samlConfig,
  }).from(SsoProviderTable)
  assert.ok(provider, "the SAML connection has a registered provider")
  assert.equal(provider.providerId, PROVIDER_ID)
  assert.equal(provider.domainVerified, true)
  const saml: unknown = JSON.parse(text(provider.samlConfig, "stored SAML configuration"))
  assert.equal(field(saml, "entryPoint"), ENTRY_POINT)
  assert.ok(field(saml, "cert") === idp.cert.trim(), "the stored signing certificate comes from the binding")
  assert.equal(field(saml, "idpMetadata", "entityID"), ISSUER)
  assert.equal(field(saml, "callbackUrl"), ACS_URL)
  assert.equal(field(saml, "audience"), AUTH_BASE)
  assert.equal(field(saml, "spMetadata", "entityID"), AUTH_BASE)

  const { org, caller } = await ensureDeploymentCaller()
  const exported = await exportBlob(org, caller, ["settings.auth-security"])
  const item = list(field(exported, "areas", "settings", "auth-security", "items"))
    .find(({ spec }) => field(spec, "kind") === "sso-connection")
  assert.equal(field(item, "spec", "setup", "acsUrl"), ACS_URL)

  const invitations = await db.$primary.select({ email: InvitationTable.email, role: InvitationTable.role,
    status: InvitationTable.status,
  }).from(InvitationTable)
  assert.deepEqual(invitations, [{ email: ADMIN_EMAIL, role: "admin", status: "pending" }])
  const rows = await rowCounts()
  assert.deepEqual({ accounts: rows.accounts, sessions: rows.sessions }, { accounts: 0, sessions: 0 })
})

let adminSession = ""

async function signIn(provider: ReturnType<typeof samlIdentityProvider>) {
  const callbackURL = `${AUTH_BASE}/`
  const started = await den.request(null, "POST", "/api/auth/sign-in/sso", { body: { providerId: PROVIDER_ID, callbackURL } })
  assert.equal(started.status, 200, String(field(started.body, "code") ?? field(started.body, "error") ?? "SAML sign-in start"))
  const authorize = new URL(text(field(started.body, "url"), "IdP login URL"))
  assert.equal(`${authorize.origin}${authorize.pathname}`, ENTRY_POINT)
  const response = provider.respond({ authorizationUrl: authorize.href, issuer: ISSUER, audience: AUTH_BASE, email: ADMIN_EMAIL, acs: ACS_URL })
  assert.ok(response.RelayState.length > 0, "the AuthnRequest includes RelayState")

  const finished = await den.request(null, "POST", ACS_URL, {
    headers: { "content-type": "application/x-www-form-urlencoded", origin: authorize.origin, cookie: cookies(started) },
    rawBody: new URLSearchParams(response).toString(),
  })
  return { finished, callbackURL, cookie: cookies(finished) }
}

async function adminRoles(cookie: string) {
  const [org] = await db.$primary.select({ id: OrganizationTable.id }).from(OrganizationTable)
  const orgs = await den.request(null, "GET", "/v1/me/orgs", { headers: { cookie } })
  assert.equal(orgs.status, 200)
  assert.deepEqual(list(field(orgs.body, "orgs")).map(({ id, slug, role }) => ({ id, slug, role })),
    [{ id: org?.id, slug: "default", role: "admin" }])
}

test("the first SAML sign-in grants the invited admin role", async () => {
  const { finished, callbackURL, cookie } = await signIn(idp)
  assert.equal(finished.status, 302, `SAML ACS: ${field(finished.body, "code") ?? field(finished.body, "error") ?? "no error code"}`)
  const redirect = new URL(text(finished.headers.get("location"), "post-sign-in redirect"), AUTH_BASE)
  assert.equal(redirect.searchParams.get("error"), null, `SAML ACS HTTP ${finished.status}: ${redirect.searchParams.get("error_description") ?? "no error description"}`)
  assert.equal(redirect.href, callbackURL)
  assert.ok(cookie, "the ACS sets a session cookie")
  await adminRoles(cookie)
  adminSession = cookie
})

test("planning the same SAML deployment configuration again is unchanged", async () => {
  const repeat = await runJob(true)
  assert.equal(repeat.status, "unchanged", JSON.stringify(repeat))
  assert.equal(repeat.changeRequestId, null)
})

test("a renewed SAML signing certificate is applied while people are signed in", async () => {
  const accountsBefore = await db.$primary.select({ id: AuthAccountTable.id, providerId: AuthAccountTable.providerId }).from(AuthAccountTable)
  const plan = await runJob(true, true, renewedIdp.cert)
  assert.equal(plan.status, "planned", JSON.stringify(plan))

  const applied = await runJob(false, true, renewedIdp.cert)
  assert.equal(applied.status, "applied", JSON.stringify(applied))
  const [connection] = await db.$primary.select({ status: SsoConnectionTable.status, providerId: SsoConnectionTable.providerId }).from(SsoConnectionTable)
  assert.deepEqual(connection, { status: "enabled", providerId: PROVIDER_ID })
  const providers = await db.$primary.select({ providerId: SsoProviderTable.providerId, domainVerified: SsoProviderTable.domainVerified, samlConfig: SsoProviderTable.samlConfig }).from(SsoProviderTable)
  assert.deepEqual(providers.map(({ providerId, domainVerified }) => ({ providerId, domainVerified })), [{ providerId: PROVIDER_ID, domainVerified: true }])
  assert.ok(field(JSON.parse(text(providers[0]?.samlConfig, "stored SAML configuration")), "cert") === renewedIdp.cert.trim(), "the renewed certificate is stored")

  await adminRoles(adminSession)
  const renewed = await signIn(renewedIdp)
  assert.equal(renewed.finished.status, 302)
  assert.equal(new URL(text(renewed.finished.headers.get("location"), "post-sign-in redirect"), AUTH_BASE).href, renewed.callbackURL)
  await adminRoles(renewed.cookie)
  assert.deepEqual(await db.$primary.select({ id: AuthAccountTable.id, providerId: AuthAccountTable.providerId }).from(AuthAccountTable), accountsBefore, "the same person keeps the same account link")

  const retired = await signIn(idp)
  const retiredRedirect = retired.finished.status === 302 ? new URL(text(retired.finished.headers.get("location"), "redirect"), AUTH_BASE) : null
  assert.ok(retired.finished.status >= 400 || retiredRedirect?.searchParams.get("error"), "an assertion signed with the retired certificate is refused")

  assert.equal((await runJob(true, true, renewedIdp.cert)).status, "unchanged")
})
