import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { after, test } from "node:test"
import { bootDen } from "./harness.js"

const owner = "platform-admin@example.test"
const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_SINGLE_ORG_NAME: "Example Co",
  DEN_SINGLE_ORG_SLUG: "default",
  DEN_SINGLE_ORG_OWNER_EMAILS: owner,
  DEN_BOOTSTRAP_ADMIN_EMAILS: owner,
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: randomBytes(18).toString("base64url"),
  DEN_DEPLOYMENT: "self_hosted",
  DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST: "OPENWORK_IMPORT_*",
} })
after(async () => { await den.close() })

const { deploymentSsoProviderId, isDeploymentSsoProviderId } = await import("../../src/sso.js")
const { previewSsoDomainRecords, seedSsoDomainChallenge, validSsoDomainVerificationToken } = await import("../../src/sso-domain-verification.js")
const { deploymentSsoActivationBlocker, deploymentSsoTrust, normalizeDeploymentSsoItems, runWithDeploymentSsoTrust } = await import("../../src/config-blobs/deployment-sso.js")
const { enableDeploymentVerifiedSsoConnection } = await import("../../src/sso-test-lifecycle.js")
const { db } = await import("../../src/db.js")
const { count, eq } = await import("@openwork-ee/den-db/drizzle")
const { AuthVerificationTable } = await import("@openwork-ee/den-db/schema")
const { getSsoDomainVerificationChallengeKey } = await import("@openwork-ee/den-sso")

const providerId = "openwork-sso-default"
const issuer = "https://idp.example.test/tenant"
const discoveryUrl = `${issuer}/.well-known/openid-configuration`
const scopes = ["openid", "email", "profile"]
const emptyTrust = { domainToken: null, domainTokenBinding: null, domainTokenDomains: [] } as const
const trustRequired = "SSO deployment activation requires a self-hosted, single-organization deployment job."

function oidcIntent(issuer: string, oidc: {
  skipDiscovery: boolean
  scopes?: string[]
  tokenEndpointAuthentication?: "client_secret_basic" | "client_secret_post" | null
}) {
  return { spec: { kind: "sso-connection", protocol: "oidc", issuer, oidc } }
}

test("deployment SSO provider IDs use only valid organization slugs", () => {
  for (const slug of ["default", "7", "example-012", "x".repeat(63)]) {
    const id = `openwork-sso-${slug}`
    assert.equal(deploymentSsoProviderId(slug), id)
    assert.equal(isDeploymentSsoProviderId(id), true)
  }
  for (const slug of ["Example", "example_co", "-example", "", "x".repeat(64)]) {
    assert.throws(() => deploymentSsoProviderId(slug), /invalid organization slug/i)
    assert.equal(isDeploymentSsoProviderId(`openwork-sso-${slug}`), false)
  }
  assert.equal(isDeploymentSsoProviderId("openwork-sso-org_fixture"), false)
  assert.equal(isDeploymentSsoProviderId("ssc_fixture"), false)
})

test("domain verification tokens allow 32 to 255 characters from the permitted alphabet", () => {
  const allowed = "Aa0._=-"
  for (const [length, valid] of [[31, false], [32, true], [255, true], [256, false]] as const) {
    assert.equal(validSsoDomainVerificationToken(allowed.padEnd(length, "x")), valid, `length ${length}`)
  }
  assert.equal(validSsoDomainVerificationToken("x".repeat(31) + "/"), false)
})

test("DNS preview reports verified, missing and wrong TXT values without writing a verification row", async () => {
  const token = randomBytes(24).toString("hex")
  const label = "_openwork-sso-v1-5988f7d8954b66deaddd6481"
  const verificationCount = async () => (await db.$primary.select({ n: count() }).from(AuthVerificationTable))[0]?.n
  const before = await verificationCount()
  const checks = await previewSsoDomainRecords({
    providerId,
    domains: ["example.test", "missing-example.test", "wrong.example.test"],
    token,
    lookup: async (name) => {
      if (name === `${label}.example.test`) return [[token.slice(0, 24), token.slice(24)]]
      if (name === `${label}.wrong.example.test`) return [["wrong-fixture-value"]]
      throw Object.assign(new Error("No TXT record"), { code: "ENOTFOUND" })
    },
  })
  assert.deepEqual(checks.map(({ dnsName, status }) => [dnsName, status]), [
    [`${label}.example.test`, "verified"],
    [`${label}.missing-example.test`, "not_found"],
    [`${label}.wrong.example.test`, "wrong_value"],
  ])
  assert.equal(await verificationCount(), before)
})

test("only the deployment job can seed or replace a 15-minute challenge", async () => {
  const connection = { providerId }
  const identifier = getSsoDomainVerificationChallengeKey(providerId)
  const rows = () => db.$primary.select().from(AuthVerificationTable).where(eq(AuthVerificationTable.identifier, identifier))
  const first = randomBytes(24).toString("hex")
  const second = randomBytes(24).toString("hex")
  const now = new Date()
  const later = new Date(now.getTime() + 60_000)
  const seedAsJob = (token: string, at: Date) => runWithDeploymentSsoTrust({
    domainToken: token,
    domainTokenBinding: "OPENWORK_IMPORT_COMPANY_DOMAIN_TOKEN",
    domainTokenDomains: ["example.test"],
  }, () => seedSsoDomainChallenge(connection, token, at))

  await assert.rejects(seedSsoDomainChallenge(connection, first, now), /accepted only from the deployment job/i)
  assert.equal((await rows()).length, 0)

  await seedAsJob(first, now)
  const initial = await rows()
  assert.equal(initial.length, 1)
  assert.ok(initial[0]?.value === first, "the first value is stored")

  await seedAsJob(second, later)
  const replaced = await rows()
  assert.equal(replaced.length, 1)
  assert.ok(replaced[0]?.value === second, "the replacement value is stored")
  assert.equal(replaced[0]?.expiresAt.getTime(), later.getTime() + 15 * 60_000)

  await assert.rejects(seedAsJob("too-short", later), /invalid SSO domain verification token/i)
  const afterRejection = await rows()
  assert.equal(afterRejection.length, 1)
  assert.ok(afterRejection[0]?.value === second, "invalid input leaves the last good challenge in place")
})

test("OIDC discovery stores the document issuer and endpoints and fills missing or empty scopes", async () => {
  const authorizationEndpoint = `${issuer}/authorize`
  const tokenEndpoint = `${issuer}/token`
  const jwksEndpoint = `${issuer}/keys`
  const userInfoEndpoint = `${issuer}/userinfo`
  for (const withUserInfo of [true, false]) {
    const item = oidcIntent(discoveryUrl, withUserInfo
      ? { skipDiscovery: false, scopes: [], tokenEndpointAuthentication: null }
      : { skipDiscovery: false })
    const requests: string[] = []
    await normalizeDeploymentSsoItems([item], async (url) => {
      requests.push(String(url))
      return Response.json({
        issuer,
        authorization_endpoint: authorizationEndpoint,
        token_endpoint: tokenEndpoint,
        jwks_uri: jwksEndpoint,
        ...(withUserInfo ? { userinfo_endpoint: userInfoEndpoint } : {}),
      })
    })
    assert.deepEqual(requests, [discoveryUrl])
    assert.equal(item.spec.issuer, issuer)
    assert.deepEqual(item.spec.oidc, {
      skipDiscovery: true, scopes, authorizationEndpoint, tokenEndpoint, jwksEndpoint,
      userInfoEndpoint: withUserInfo ? userInfoEndpoint : null,
      tokenEndpointAuthentication: "client_secret_basic",
    })
  }
})

test("explicit OIDC endpoints are not fetched, and SAML items are not normalized", async () => {
  const oidc = oidcIntent(issuer, { skipDiscovery: true, scopes: ["openid", "custom"], tokenEndpointAuthentication: "client_secret_post" })
  const saml = { spec: { kind: "sso-connection", protocol: "saml", issuer, saml: { entryPoint: `${issuer}/saml` } } }
  const items = [oidc, saml]
  const before = structuredClone(items)
  let calls = 0
  await normalizeDeploymentSsoItems(items, async () => {
    calls += 1
    return new Response(null, { status: 404 })
  })
  assert.equal(calls, 0)
  assert.deepEqual(items, before)
})

test("a missing discovery document reports a fixed reason without the issuer host or query", async () => {
  const url = new URL(discoveryUrl)
  url.search = "fixture_parameter=fixture_value&fixture_tail=tail_value"
  const item = oidcIntent(url.toString(), { skipDiscovery: false })
  await assert.rejects(normalizeDeploymentSsoItems([item], async () => new Response(null, { status: 404 })), (error: Error) => {
    assert.ok(!error.message.includes(url.host), "the issuer host is omitted from the discovery error")
    assert.ok(!/\?|fixture_parameter|fixture_value|fixture_tail|tail_value/.test(error.message), "the query is omitted from the discovery error")
    assert.equal(error.message, "OIDC discovery failed for the SSO connection: the issuer has no discovery document.")
    return true
  })
})

test("an HTTP discovery error reports its own fixed reason without issuer credentials", async () => {
  const url = new URL(discoveryUrl)
  url.username = "fixture-user"
  url.password = "fixture-password"
  const item = oidcIntent(url.toString(), { skipDiscovery: false })
  await assert.rejects(normalizeDeploymentSsoItems([item], async () => new Response(null, { status: 503 })), (error: Error) => {
    assert.ok(!error.message.includes(url.username) && !error.message.includes(url.password), "URL credentials are omitted from the discovery error")
    assert.equal(error.message, "OIDC discovery failed for the SSO connection: the issuer's discovery document returned an error.")
    return true
  })
})

test("deployment trust is scoped to its async callback", async () => {
  const trust = { ...emptyTrust, domainTokenDomains: ["example.test"] }
  assert.equal(deploymentSsoTrust(), null)
  await runWithDeploymentSsoTrust(trust, async () => {
    assert.equal(deploymentSsoTrust(), trust)
    await Promise.resolve()
    assert.equal(deploymentSsoTrust(), trust)
  })
  assert.equal(deploymentSsoTrust(), null)
})

test("activation is blocked outside deployment trust but allowed on a fresh install with a pinned owner", async () => {
  assert.equal(await deploymentSsoActivationBlocker(), trustRequired)
  await runWithDeploymentSsoTrust(emptyTrust, async () => {
    assert.equal(await deploymentSsoActivationBlocker(), null)
    assert.equal(await deploymentSsoActivationBlocker(db.$primary), null)
  })
})

test("deployment enable requires trust before checking whether the connection exists", async () => {
  assert.deepEqual(await enableDeploymentVerifiedSsoConnection(null), { ok: false, message: trustRequired })
  const result = await runWithDeploymentSsoTrust(emptyTrust, () => enableDeploymentVerifiedSsoConnection(null))
  assert.deepEqual(result, { ok: false, message: "SSO configuration was not found." })
})
