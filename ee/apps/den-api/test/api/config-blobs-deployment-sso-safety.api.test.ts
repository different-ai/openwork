import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { after, test } from "node:test"
import { CONFIG_BLOB_FORMAT, CONFIG_BLOB_FORMAT_VERSION, type ConfigBlob, type ConfigPlan } from "@openwork/types/den/config-blobs"
import { bootDen, field, list, text, type Call, type Method } from "./harness.js"

const owner = "owner@example.test"
const setupCode = randomBytes(18).toString("base64url")
const domainToken = randomBytes(24).toString("hex")
const jobSecret = randomBytes(24).toString("hex")
const importSecret = randomBytes(24).toString("hex")
const fileIssuer = "https://file-idp.example.test"
const jobIssuer = "https://idp.example.test"
const area = "settings.auth-security"
const name = "Company SSO"
const requests = "/v1/config-blobs/change-requests"
const bindings = {
  OPENWORK_IMPORT_SSO_COMPANY_ISSUER: jobIssuer,
  OPENWORK_IMPORT_SSO_COMPANY_CLIENT_ID: "job-client",
  OPENWORK_IMPORT_SSO_COMPANY_CLIENT_SECRET: jobSecret,
  OPENWORK_IMPORT_SSO_COMPANY_DOMAIN_TOKEN: domainToken,
}

// The issuer override forces discovery in the job. No IdP sign-in is needed here.
const realFetch = globalThis.fetch
let discoveryRequests = 0
globalThis.fetch = async (input, init) => {
  if (String(input) === `${jobIssuer}/.well-known/openid-configuration`) {
    discoveryRequests += 1
    return Response.json({
      issuer: jobIssuer,
      authorization_endpoint: `${jobIssuer}/authorize`,
      token_endpoint: `${jobIssuer}/token`,
      jwks_uri: `${jobIssuer}/jwks`,
      userinfo_endpoint: `${jobIssuer}/userinfo`,
    })
  }
  return realFetch(input, init)
}
after(() => { globalThis.fetch = realFetch })

const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_DEPLOYMENT: "self_hosted",
  DEN_SINGLE_ORG_NAME: "Example Co",
  DEN_SINGLE_ORG_SLUG: "default",
  DEN_SINGLE_ORG_OWNER_EMAILS: owner,
  DEN_BOOTSTRAP_ADMIN_EMAILS: owner,
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: setupCode,
  DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST: "OPENWORK_IMPORT_*",
} })
after(() => den.close())

const { applyDeploymentConfig } = await import("../../src/config-blobs/deployment-apply.js")
const { activateDeploymentSso, deploymentSsoTrust } = await import("../../src/config-blobs/deployment-sso.js")
const { runConfigBlobWorkerOnce } = await import("../../src/config-blobs/worker.js")
const { db } = await import("../../src/db.js")
const { setSsoDomainTxtLookupForTest, ssoDomainVerificationRecordsFor } = await import("../../src/sso-domain-verification.js")
const { SsoConnectionTable } = await import("@openwork-ee/den-db/schema")

const records = new Set(["_openwork-sso-v1-5988f7d8954b66deaddd6481.example.test"])
const queries: string[] = []
setSsoDomainTxtLookupForTest(async (dnsName) => {
  queries.push(dnsName)
  if (records.has(dnsName)) return [[domainToken]]
  throw Object.assign(new Error("No such TXT record"), { code: "ENOTFOUND" })
})
after(() => setSsoDomainTxtLookupForTest(null))

function blob(enabled: boolean): ConfigBlob {
  return {
    format: CONFIG_BLOB_FORMAT,
    formatVersion: CONFIG_BLOB_FORMAT_VERSION,
    scope: [area],
    areas: { settings: { "auth-security": { specVersion: 1, items: [{
      key: "company",
      name,
      spec: {
        kind: "sso-connection",
        protocol: "oidc",
        issuer: fileIssuer,
        domains: ["example.test"],
        enabled,
        oidc: {
          clientId: "file-client",
          clientSecret: { $secret: `${area}/company/oidc.clientSecret`, set: true },
          skipDiscovery: true,
          authorizationEndpoint: `${fileIssuer}/authorize`,
          tokenEndpoint: `${fileIssuer}/token`,
          jwksEndpoint: `${fileIssuer}/jwks`,
          userInfoEndpoint: `${fileIssuer}/userinfo`,
        },
      },
    }] } } },
  }
}

async function withBindings<T>(fn: () => Promise<T>): Promise<T> {
  const previous = Object.keys(bindings).map((key) => [key, process.env[key]] as const)
  Object.assign(process.env, bindings)
  try {
    return await fn()
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function redacted(value: string) {
  for (const secret of [setupCode, domainToken, jobSecret, importSecret]) value = value.replaceAll(secret, "[redacted]")
  return value
}

function expectStatus(response: Call, status: number) {
  assert.equal(response.status, status, redacted(response.text))
  return response.body
}

let ownerToken: string
let orgId: string
const api = (method: Method, path: string, body?: unknown) => den.request(ownerToken, method, path, { orgId, body })
const storedConnections = () => db.$primary.select().from(SsoConnectionTable)

async function currentConnection() {
  const rows = await storedConnections()
  assert.equal(rows.length, 1)
  const [row] = rows
  assert.ok(row)
  assert.equal(row.organizationId, orgId)
  return row
}

function planFrom(body: unknown) {
  const plan = field(body, "plan") as ConfigPlan | undefined
  assert.ok(plan?.planHash, "the response contains a plan")
  return plan
}

async function runJob(enabled: boolean, dryRun: boolean) {
  return withBindings(() => applyDeploymentConfig({
    contents: JSON.stringify(blob(enabled)), mode: "merge", allowDelete: false, dryRun, holdMs: 60_000, requireComplete: true,
  }))
}

test("the first person signs in as owner through the setup-code path", async () => {
  const status = await den.request(null, "GET", "/v1/auth/bootstrap/status")
  assert.equal(field(status.body, "status"), "available")
  const verified = await den.request(null, "POST", "/v1/auth/bootstrap/verify", { body: { email: owner, code: setupCode } })
  assert.equal(verified.status, 200, "setup-code verification")
  const signedUp = await den.request(null, "POST", "/api/auth/sign-up/email", { body: {
    email: owner, name: "Platform Admin", password: den.password, bootstrapGrant: text(field(verified.body, "grant"), "setup grant"),
  } })
  assert.equal(signedUp.status, 200, "owner sign-up")
  const signedIn = await den.signIn(owner)
  assert.equal(signedIn.status, 200, "owner sign-in")
  ownerToken = text(field(signedIn.body, "token"), "owner session token")
  const orgs = list(field(expectStatus(await den.request(ownerToken, "GET", "/v1/me/orgs"), 200), "orgs"))
  assert.deepEqual(orgs.map(({ role, slug }) => ({ role, slug })), [{ role: "owner", slug: "default" }])
  orgId = text(orgs[0]?.id, "organization id")
  const [record] = ssoDomainVerificationRecordsFor({ providerId: `openwork-sso-${orgId}`, domain: "example.test" })
  assert.ok(record)
  records.add(record.dnsName)
})

test("the owner's API import ignores deployment bindings and starts disabled", async () => {
  await withBindings(async () => {
    const submitted = expectStatus(await api("POST", requests, { blob: blob(true), mode: "merge" }), 202)
    const path = `${requests}/${text(field(submitted, "changeRequest", "id"), "change request id")}`
    await runConfigBlobWorkerOnce()
    const initial = planFrom(expectStatus(await api("GET", `${path}/plan`), 200))
    const item = initial.areas.find((entry) => entry.area === area)?.items[0]
    const input = item?.secrets?.find((secret) => secret.field === "oidc.clientSecret")
    assert.ok(input, "the API asks for a client secret instead of resolving the conventional binding")
    assert.equal(input.decision, null)
    const plan = planFrom(expectStatus(await api("PUT", `${path}/inputs`, {
      inputs: [{ path: input.path, decision: "value", value: importSecret }],
    }), 200))
    assert.equal(plan.summary.blocking, 0)
    assert.match(plan.areas.flatMap((entry) => entry.items.flatMap((planned) => planned.reasons ?? [])).join("\n"), /will start disabled here/)

    const queued = await api("POST", `${path}/apply`, { planHash: plan.planHash })
    assert.equal(field(expectStatus(queued, 200), "changeRequest", "status"), "queued")
    await runConfigBlobWorkerOnce()
    const detail = expectStatus(await api("GET", path), 200)
    assert.equal(field(detail, "changeRequest", "status"), "applied", redacted(JSON.stringify(detail)))

    const row = await currentConnection()
    assert.equal(row.status, "disabled")
    assert.match(orgId, /^org_/)
    assert.equal(row.providerId, `openwork-sso-${orgId}`)
    const connection = field(expectStatus(await api("GET", "/v1/sso"), 200), "connection")
    assert.equal(field(connection, "domainVerified"), false)
    assert.equal(field(connection, "issuer"), fileIssuer)
    assert.equal(field(connection, "oidc", "clientId"), "file-client")
    assert.ok(row.domainVerificationToken !== domainToken, "the deployment token was not installed as the normal challenge")
    assert.deepEqual(queries, [], "normal import does not attempt DNS domain verification")
    assert.equal(discoveryRequests, 0, "normal import did not use the bound issuer")
  })
})

test("the owner deletes the connection through the API", async () => {
  const row = await currentConnection()
  expectStatus(await api("DELETE", `/v1/sso/connections/${row.id}`), 204)
  assert.equal((await storedConnections()).length, 0)
  assert.deepEqual(field(expectStatus(await api("GET", "/v1/sso/connections"), 200), "connections"), [])
})

test("job plan and apply refuse to enable SSO after a person signed in", async () => {
  for (const dryRun of [true, false]) {
    const result = await runJob(true, dryRun)
    const label = dryRun ? "plan" : "apply"
    assert.equal(result.status, "blocked", `${label}: ${redacted(JSON.stringify(result))}`)
    const blocker = result.blocked.find((entry) => entry.area === area && entry.name === name)
    // The job prefixes an item's preflight message with its blocking flag.
    assert.match(blocker?.why.replace(/^blocked; /, "") ?? "", /^People have already signed in/, label)
    assert.equal(result.changeRequestId, null, label)
    assert.equal((await storedConnections()).length, 0, label)
  }
})

test("the job can create disabled SSO after sign-in and the second apply is unchanged", async () => {
  const result = await runJob(false, false)
  assert.equal(result.status, "applied", redacted(JSON.stringify(result)))
  const row = await currentConnection()
  assert.equal(row.status, "disabled")
  assert.equal(row.providerId, "openwork-sso-default")
  const connection = field(expectStatus(await api("GET", "/v1/sso"), 200), "connection")
  assert.equal(field(connection, "issuer"), jobIssuer)
  assert.equal(field(connection, "oidc", "clientId"), "job-client")
  assert.equal(field(connection, "domainVerified"), false)

  const again = await runJob(false, false)
  let diff: unknown
  if (again.status !== "unchanged" && again.changeRequestId) {
    const detail = await api("GET", `${requests}/${again.changeRequestId}/plan`)
    const plan = field(detail.body, "plan") as ConfigPlan | undefined
    diff = plan?.areas.flatMap((entry) => entry.items.flatMap((item) => item.fields.map((change) => change.path)))
  }
  assert.equal(again.status, "unchanged", redacted(JSON.stringify({ result: again, changedFields: diff })))
  assert.equal(again.changeRequestId, null)
})

test("deployment trust and activation are unavailable outside the job", async () => {
  await withBindings(async () => {
    assert.ok(deploymentSsoTrust() === null, "trust is not available just because bindings are set")
    const row = await currentConnection()
    const activation = await activateDeploymentSso(row, null)
    assert.equal(activation.ok, false)
    assert.match(!activation.ok ? activation.message : "", /requires a self-hosted, single-organization deployment job/)
    assert.equal((await currentConnection()).status, "disabled")
  })
})
