import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { after, test } from "node:test"
import { bootDen } from "./harness.js"

const OWNER = "owner@example.test"
const DOMAIN = "example.test"
const SECOND_DOMAIN = "other.test"
const TXT_LABEL = "_openwork-sso-v1-5988f7d8954b66deaddd6481"
const TXT_NAME = `${TXT_LABEL}.${DOMAIN}`
const SECOND_TXT_NAME = `${TXT_LABEL}.${SECOND_DOMAIN}`
const TOKEN_NAME = "OPENWORK_IMPORT_SSO_COMPANY_DOMAIN_TOKEN"
const SECRET_NAME = "OPENWORK_IMPORT_SSO_COMPANY_CLIENT_SECRET"
const SECOND_SECRET_NAME = "OPENWORK_IMPORT_SSO_OTHER_CLIENT_SECRET"
const MISSING_SECRET_NAME = "OPENWORK_IMPORT_MISSING"
const token = randomBytes(24).toString("hex")
const shortToken = randomBytes(12).toString("hex")
const wrongToken = randomBytes(24).toString("hex")
const clientSecret = randomBytes(24).toString("hex")

const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_DEPLOYMENT: "self_hosted",
  DEN_SINGLE_ORG_NAME: "Example Co",
  DEN_SINGLE_ORG_SLUG: "default",
  DEN_SINGLE_ORG_OWNER_EMAILS: OWNER,
  DEN_BOOTSTRAP_ADMIN_EMAILS: OWNER,
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: randomBytes(18).toString("base64url"),
  DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST: "OPENWORK_IMPORT_*",
} })

after(() => den.close())

const { applyDeploymentConfig } = await import("../../src/config-blobs/deployment-apply.js")
const { setSsoDomainTxtLookupForTest } = await import("../../src/sso-domain-verification.js")
const { db } = await import("../../src/db.js")
const { AuthUserTable, ConfigChangeRequestTable, MemberTable, OrganizationTable, SsoConnectionTable, SsoProviderTable } = await import("@openwork-ee/den-db/schema")
const { count } = await import("@openwork-ee/den-db/drizzle")

function connection({ key = "company", domains = [DOMAIN], secretEnv }: { key?: string; domains?: string[]; secretEnv?: string } = {}) {
  // These jobs use manual endpoints and do not attempt a sign-in.
  const issuer = `https://${key}.idp.example.test`
  return {
    key,
    name: key === "company" ? "Company SSO" : "Other SSO",
    spec: {
      kind: "sso-connection",
      protocol: "oidc",
      issuer,
      domains,
      enabled: true,
      oidc: {
        clientId: "fixture-client",
        skipDiscovery: true,
        authorizationEndpoint: `${issuer}/authorize`,
        tokenEndpoint: `${issuer}/token`,
        jwksEndpoint: `${issuer}/jwks`,
        userInfoEndpoint: `${issuer}/userinfo`,
        ...(secretEnv === undefined ? {} : { clientSecret: { env: secretEnv } }),
      },
    },
  }
}

type Fixture = {
  items?: ReturnType<typeof connection>[]
  bindings?: Record<string, string | undefined>
  records?: Record<string, string>
}

async function run(dryRun: boolean, { items = [connection()], bindings = {}, records = { [TXT_NAME]: token } }: Fixture = {}) {
  const values: Record<string, string | undefined> = {
    OPENWORK_IMPORT_SSO_COMPANY_ISSUER: undefined,
    OPENWORK_IMPORT_SSO_COMPANY_CLIENT_ID: undefined,
    OPENWORK_IMPORT_SSO_OTHER_ISSUER: undefined,
    OPENWORK_IMPORT_SSO_OTHER_CLIENT_ID: undefined,
    OPENWORK_IMPORT_SSO_OTHER_DOMAIN_TOKEN: undefined,
    [TOKEN_NAME]: token,
    [SECRET_NAME]: clientSecret,
    [SECOND_SECRET_NAME]: undefined,
    [MISSING_SECRET_NAME]: undefined,
    ...bindings,
  }
  const previous = Object.keys(values).map((name) => [name, process.env[name]] as const)
  function setBinding(name: string, value: string | undefined) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }

  try {
    for (const [name, value] of Object.entries(values)) setBinding(name, value)
    setSsoDomainTxtLookupForTest(async (name) => {
      if (Object.hasOwn(records, name)) return [[records[name]!]]
      throw Object.assign(new Error("No fixture TXT record"), { code: "ENOTFOUND" })
    })
    const contents = JSON.stringify({ areas: { settings: { "auth-security": { specVersion: 1, items } } } })
    return await applyDeploymentConfig({ contents, mode: "merge", allowDelete: false, dryRun, holdMs: 60_000, requireComplete: true })
  } finally {
    setSsoDomainTxtLookupForTest(null)
    for (const [name, value] of previous) setBinding(name, value)
  }
}

function assertNoSecretValues(result: Awaited<ReturnType<typeof run>>) {
  const json = JSON.stringify(result)
  for (const value of [token, shortToken, wrongToken, clientSecret]) {
    assert.equal(json.includes(value), false, "the result must not contain a token or client secret value")
  }
}

async function assertNoWrites() {
  const tables = {
    organization: OrganizationTable,
    ssoConnection: SsoConnectionTable,
    ssoProvider: SsoProviderTable,
    changeRequest: ConfigChangeRequestTable,
    deploymentUser: AuthUserTable,
    membership: MemberTable,
  }
  const rows = await Promise.all(Object.entries(tables).map(async ([name, table]) => {
    const [row] = await db.$primary.select({ total: count() }).from(table)
    return [name, row?.total] as const
  }))
  assert.deepEqual(Object.fromEntries(rows), {
    organization: 0, ssoConnection: 0, ssoProvider: 0, changeRequest: 0, deploymentUser: 0, membership: 0,
  }, "a refused job must not write any installation or SSO rows")
}

const cases: Array<{ name: string; fixture: Fixture; status: "blocked" | "invalid"; details: Array<string | RegExp> }> = [
  {
    name: "a. no domain token binding",
    fixture: { bindings: { [TOKEN_NAME]: undefined } },
    status: "blocked",
    details: [TXT_NAME, /_DOMAIN_TOKEN.*is not set/i],
  },
  {
    name: "b. domain token is too short",
    fixture: { bindings: { [TOKEN_NAME]: shortToken }, records: { [TXT_NAME]: shortToken } },
    status: "blocked",
    details: [TOKEN_NAME, TXT_NAME, /32 to 255 characters/i],
  },
  {
    name: "c. no TXT record",
    fixture: { records: {} },
    status: "blocked",
    details: [TOKEN_NAME, TXT_NAME, /No TXT record was found/i],
  },
  {
    name: "d. TXT record contains a different value",
    fixture: { records: { [TXT_NAME]: wrongToken } },
    status: "blocked",
    details: [TOKEN_NAME, TXT_NAME, /value is not this connection's current verification value/i],
  },
  {
    name: "e. TXT record is on the bare domain",
    fixture: { records: { [DOMAIN]: token } },
    status: "blocked",
    details: [TOKEN_NAME, TXT_NAME, /published on example\.test itself.*move it/i],
  },
  {
    name: "f. new OIDC connection lacks a client secret",
    fixture: { bindings: { [SECRET_NAME]: undefined } },
    status: "blocked",
    details: [SECRET_NAME],
  },
  {
    name: "g. explicit client secret binding is missing",
    fixture: { items: [connection({ secretEnv: MISSING_SECRET_NAME })] },
    status: "invalid",
    details: [MISSING_SECRET_NAME, /Missing, empty or disallowed binding/i],
  },
  {
    name: "h. one domain token with two keyed connections",
    fixture: { items: [connection(), connection({ key: "other", domains: [SECOND_DOMAIN] })], bindings: { [SECOND_SECRET_NAME]: clientSecret }, records: { [TXT_NAME]: token, [SECOND_TXT_NAME]: token } },
    status: "invalid",
    details: [TOKEN_NAME, /exactly one keyed SSO connection/i],
  },
  {
    name: "i. only one of two domains has a TXT record",
    fixture: { items: [connection({ domains: [DOMAIN, SECOND_DOMAIN] })] },
    status: "blocked",
    details: [TOKEN_NAME, `${TXT_NAME}: Verified.`, `${SECOND_TXT_NAME}: No TXT record was found`],
  },
]

for (const { name, fixture, status, details } of cases) {
  for (const dryRun of [true, false]) {
    test(`${name} (${dryRun ? "plan" : "apply"})`, async () => {
      const result = await run(dryRun, fixture)
      assertNoSecretValues(result)
      await assertNoWrites()
      const message = [...result.blocked.map(({ why }) => why), ...result.errors].join(" ")
      assert.equal(result.status, status, message)
      assert.equal(result.changeRequestId, null)
      for (const detail of details) {
        if (typeof detail === "string") assert.ok(message.includes(detail), `expected refusal to name ${detail}; got: ${message}`)
        else assert.match(message, detail)
      }
    })
  }
}

test("correcting the bindings and both TXT records enables the connection", async () => {
  await assertNoWrites()
  const result = await run(false, {
    items: [connection({ domains: [DOMAIN, SECOND_DOMAIN] })],
    records: { [TXT_NAME]: token, [SECOND_TXT_NAME]: token },
  })
  assertNoSecretValues(result)
  assert.equal(result.status, "applied", [...result.blocked.map(({ why }) => why), ...result.errors].join(" "))
  const rows = await db.$primary.select({ status: SsoConnectionTable.status, providerId: SsoConnectionTable.providerId }).from(SsoConnectionTable)
  assert.deepEqual(rows, [{ status: "enabled", providerId: "openwork-sso-default" }])
  const providers = await db.$primary.select({ domainVerified: SsoProviderTable.domainVerified }).from(SsoProviderTable)
  assert.deepEqual(providers, [{ domainVerified: true }])
})
