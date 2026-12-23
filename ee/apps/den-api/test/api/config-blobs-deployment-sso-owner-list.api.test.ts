import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { after, test } from "node:test"
import { bootDen } from "./harness.js"

const TOKEN_NAME = "OPENWORK_IMPORT_SSO_COMPANY_DOMAIN_TOKEN"
const SECRET_NAME = "OPENWORK_IMPORT_SSO_COMPANY_CLIENT_SECRET"
const TXT_NAME = "_openwork-sso-v1-5988f7d8954b66deaddd6481.example.test"
const token = randomBytes(24).toString("hex")
const clientSecret = randomBytes(24).toString("hex")

const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_DEPLOYMENT: "self_hosted",
  DEN_SINGLE_ORG_NAME: "Example Co",
  DEN_SINGLE_ORG_SLUG: "default",
  DEN_SINGLE_ORG_OWNER_EMAILS: "",
  DEN_BOOTSTRAP_ADMIN_EMAILS: "owner@example.test",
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

// Manual endpoints on a synthetic issuer suffice: there is no browser sign-in in this test.
const issuer = "https://company.idp.example.test"
const contents = JSON.stringify({ areas: {
  settings: { "auth-security": { specVersion: 1, items: [{
    key: "company",
    name: "Company SSO",
    spec: {
      kind: "sso-connection",
      protocol: "oidc",
      issuer,
      domains: ["example.test"],
      enabled: true,
      oidc: {
        clientId: "fixture-client",
        skipDiscovery: true,
        authorizationEndpoint: `${issuer}/authorize`,
        tokenEndpoint: `${issuer}/token`,
        jwksEndpoint: `${issuer}/jwks`,
        userInfoEndpoint: `${issuer}/userinfo`,
      },
    },
  }] } },
} })

async function run(dryRun: boolean) {
  const values = {
    OPENWORK_IMPORT_SSO_COMPANY_ISSUER: undefined,
    OPENWORK_IMPORT_SSO_COMPANY_CLIENT_ID: undefined,
    [TOKEN_NAME]: token,
    [SECRET_NAME]: clientSecret,
  }
  const previous = Object.keys(values).map((name) => [name, process.env[name]] as const)
  function setBinding(name: string, value: string | undefined) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }

  try {
    for (const [name, value] of Object.entries(values)) setBinding(name, value)
    setSsoDomainTxtLookupForTest(async (name) => {
      if (name === TXT_NAME) return [[token]]
      throw Object.assign(new Error("No fixture TXT record"), { code: "ENOTFOUND" })
    })
    return await applyDeploymentConfig({ contents, mode: "merge", allowDelete: false, dryRun, holdMs: 60_000, requireComplete: true })
  } finally {
    setSsoDomainTxtLookupForTest(null)
    for (const [name, value] of previous) setBinding(name, value)
  }
}

for (const dryRun of [true, false]) {
  test(`an empty owner list blocks ${dryRun ? "plan" : "apply"} even with valid DNS proof`, async () => {
    const result = await run(dryRun)
    const json = JSON.stringify(result)
    for (const value of [token, clientSecret]) {
      assert.equal(json.includes(value), false, "the result must not contain a token or client secret value")
    }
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
    const message = result.blocked.map(({ why }) => why).join(" ")
    assert.equal(result.status, "blocked", [...result.errors, message].join(" "))
    assert.match(message, /DEN_SINGLE_ORG_OWNER_EMAILS/)
    assert.equal(result.changeRequestId, null)
  })
}
