import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { after, test } from "node:test"
import { and, eq, sql } from "@openwork-ee/den-db/drizzle"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { AuthAccountTable, AuthUserTable, ExternalIdentityTable, MemberTable, RateLimitTable, SsoProviderTable } from "@openwork-ee/den-db/schema"
import { bootDen, field, list, text } from "./harness.js"

const DEFAULT_SCIM_MAX = 1500
const den = await bootDen({ http: true, env: {
  OPENWORK_DEV_MODE: "0",
  NODE_ENV: "production",
  DEN_SCIM_RATE_LIMIT_MAX: "",
} })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { parseScimRateLimitMax } = await import("../../src/env.js")
const { SCIM_RATE_LIMIT_WINDOW_MS } = await import("../../src/scim-rate-limit.js")

const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User"
const ERROR_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:Error"
const USERS = "/api/auth/scim/v2/Users"
const IP = "192.0.2.41"

async function scimOrg(label: string) {
  const { orgId, owner } = await den.createOrg(await den.signUp(`${label} Owner`), `${label} Directory`)
  const domain = `${label.toLowerCase()}-${den.stamp}.test`
  const saml = await den.as(owner, orgId)("POST", "/v1/sso/saml", {
    issuer: `http://127.0.0.1/saml/${label}-${den.stamp}`,
    domain,
    entryPoint: `https://login.example.test/${label}/saml2`,
    cert: "fixture-signing-certificate",
    audience: "http://127.0.0.1:8790",
  })
  assert.equal(saml.status, 201, "configure fixture SAML")
  await db.update(SsoProviderTable).set({ domainVerified: true }).where(eq(SsoProviderTable.organizationId, normalizeDenTypeId("organization", orgId)))
  await den.arrangeSsoConnectionEnabled(orgId)
  const issued = await den.as(owner, orgId)("POST", "/v1/scim/token")
  assert.equal(issued.status, 201, "issue fixture SCIM token")
  return { orgId: normalizeDenTypeId("organization", orgId), domain, bearer: text(field(issued.body, "scimToken"), "SCIM token") }
}

function scim(origin: string, method: "GET" | "POST", path: string, bearer?: string, body?: unknown) {
  return den.request(null, method, `${origin}${path}`, {
    headers: {
      "x-real-ip": IP,
      "user-agent": "Okta SCIM Client 1.0.0",
      accept: "application/scim+json, application/json",
      "content-type": "application/scim+json",
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body,
  })
}

function assertThrottled(call: Awaited<ReturnType<typeof scim>>) {
  assert.equal(call.status, 429)
  assert.deepEqual(field(call.body, "schemas"), [ERROR_SCHEMA])
  assert.equal(field(call.body, "status"), "429")
  assert.equal(call.headers.get("content-type"), "application/scim+json")
  assert.equal(call.headers.get("cache-control"), "no-store")
  const retryAfter = call.headers.get("retry-after") ?? ""
  assert.match(retryAfter, /^[1-9]\d*$/)
  assert.ok(Number(retryAfter) <= 60)
}

test("the SCIM limit defaults to 1500 and only accepts whole numbers in the operator range", () => {
  for (const missing of [undefined, "", "  "]) assert.equal(parseScimRateLimitMax(missing), DEFAULT_SCIM_MAX)
  for (const limit of [60, 600, 1500, 2400, 6000]) assert.equal(parseScimRateLimitMax(String(limit)), limit)
  for (const bad of ["0", "59", "6001", "60.1", "1e3", "0xff", "-100", "oops"]) {
    assert.throws(() => parseScimRateLimitMax(bad), /DEN_SCIM_RATE_LIMIT_MAX/)
  }
})

test("SCIM admits an Okta-shaped burst across two API processes, with isolated quotas and intact sign-in limits", { timeout: 90_000 }, async (t) => {
  // The harness has already set the disposable MySQL URL and cleared Redis.
  // A second OS process serves the same app and has no in-memory state in common.
  const replica = spawn(process.execPath, ["--conditions=development", "--import", "tsx", "--input-type=module", "-e", `
    import { serve } from "@hono/node-server"
    import app from "./src/app.ts"
    serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, ({ port }) => process.send?.(port))
  `], { cwd: new URL("../../", import.meta.url), stdio: ["ignore", "ignore", "ignore", "ipc"] })
  const exited = once(replica, "close")
  t.after(async () => {
    replica.kill()
    await exited
  })
  const [port] = await Promise.race([
    once(replica, "message"),
    exited.then(([code]) => { throw new Error(`Second Den API process exited (${code})`) }),
  ])
  assert.ok(typeof port === "number" && port > 0)
  const origins = ["", `http://127.0.0.1:${port}`]
  const alpha = await scimOrg("Alpha")
  const beta = await scimOrg("Beta")
  const before = Date.now()
  const createdIds: string[] = []
  const cohortSize = 700
  const usersPerBatch = 8
  for (let start = 0; start < cohortSize; start += usersPerBatch) {
    const ids = await Promise.all(Array.from({ length: Math.min(usersPerBatch, cohortSize - start) }, async (_, offset) => {
      const index = start + offset
      const email = `directory-${index}@${alpha.domain}`
      const query = new URLSearchParams({ filter: `userName eq "${email}"`, startIndex: "1", count: "100" })
      const lookup = await scim(origins[index % 2]!, "GET", `${USERS}?${query}`, alpha.bearer)
      assert.equal(lookup.status, 200, `lookup ${index}`)
      assert.equal(field(lookup.body, "totalResults"), 0)
      const created = await scim(origins[(index + 1) % 2]!, "POST", USERS, alpha.bearer, {
        schemas: [USER_SCHEMA],
        userName: email,
        name: { givenName: `Directory ${index}`, familyName: "Test" },
        displayName: `Directory ${index} Test`,
        emails: [{ primary: true, value: email, type: "work" }],
        externalId: `directory-${index}`,
        active: true,
      })
      assert.equal(created.status, 201, `creation ${index}`)
      return text(field(created.body, "id"), "provisioned user ID")
    }))
    createdIds.push(...ids)
  }
  const durationMs = Date.now() - before
  assert.ok(durationMs < SCIM_RATE_LIMIT_WINDOW_MS, "provisioning must finish within one rate-limit window")
  t.diagnostic(`${cohortSize} lookups (200) + ${cohortSize} creations (201) across two HTTP processes in ${durationMs} ms; zero 429`)

  const users = await db.select({ id: AuthUserTable.id }).from(AuthUserTable)
    .where(sql`${AuthUserTable.email} like ${`directory-%@${alpha.domain}`}`)
  const members = await db.select({ id: MemberTable.userId, removed: MemberTable.removedAt }).from(MemberTable)
    .where(eq(MemberTable.organizationId, alpha.orgId)).then((rows) => rows.filter((row) => row.id !== null && createdIds.includes(row.id) && !row.removed))
  const identities = await db.select({ id: ExternalIdentityTable.userId, externalId: ExternalIdentityTable.externalId }).from(ExternalIdentityTable)
    .where(and(eq(ExternalIdentityTable.organizationId, alpha.orgId), eq(ExternalIdentityTable.active, true)))
  const accounts = await db.select({ id: AuthAccountTable.userId }).from(AuthAccountTable)
    .innerJoin(AuthUserTable, eq(AuthAccountTable.userId, AuthUserTable.id))
    .where(sql`${AuthUserTable.email} like ${`directory-%@${alpha.domain}`}`)
  const expected = [...new Set(createdIds)].sort()
  assert.equal(expected.length, cohortSize)
  for (const projection of [users, members, identities, accounts]) {
    assert.deepEqual(projection.map((row) => row.id).sort(), expected)
  }
  assert.equal(new Set(identities.map((row) => row.externalId)).size, cohortSize)
  t.diagnostic(`MySQL: ${cohortSize} distinct and matching users, SCIM accounts, active memberships, and external identities`)

  const key = `scim:organization:${alpha.orgId}`
  const [quota] = await db.select().from(RateLimitTable).where(eq(RateLimitTable.key, key))
  assert.ok(quota)
  assert.equal(quota.count, cohortSize * 2, "both processes consumed the same MySQL quota")
  const oneUser = `${USERS}/${expected[0]}`
  const userSchema = `/api/auth/scim/v2/Schemas/${USER_SCHEMA}`
  for (let index = 0; index < 22; index += 1) {
    const origin = origins[index % 2]!
    assert.equal((await scim(origin, "GET", oneUser, alpha.bearer)).status, 200, `same-user read ${index + 1}`)
    assert.equal((await scim(origin, "GET", userSchema, alpha.bearer)).status, 200, `same-schema read ${index + 1}`)
    const otherAuth = await den.request(null, "GET", `${origin}/api/auth/ok`, { headers: { "x-real-ip": IP } })
    assert.equal(otherAuth.status, index < 20 ? 200 : 429, `non-SCIM default limit, request ${index + 1}`)
  }
  const nestedReads = 44
  const remainingBeforeLastSlot = DEFAULT_SCIM_MAX - quota.count - nestedReads - 1
  for (let index = 0; index < remainingBeforeLastSlot; index += 1) {
    assert.equal((await scim(origins[index % 2]!, "GET", oneUser, alpha.bearer)).status, 200)
  }
  const windowEnds = quota.lastRequest + SCIM_RATE_LIMIT_WINDOW_MS
  const capSent = Date.now()
  const capped = await Promise.all(origins.map((origin) => scim(origin, "GET", oneUser, alpha.bearer)))
  const capReceived = Date.now()
  assert.deepEqual(capped.map((call) => call.status).sort(), [200, 429])
  const throttled = capped.find((call) => call.status === 429)!
  assertThrottled(throttled)
  const retry = Number(throttled.headers.get("retry-after"))
  assert.ok(capReceived < windowEnds, "request 1501 was sent and rejected within the original window")
  assert.ok(retry >= Math.ceil((windowEnds - capReceived) / 1000)
    && retry <= Math.ceil((windowEnds - capSent) / 1000), "Retry-After counts down to the original window end")
  const [atCap] = await db.select().from(RateLimitTable).where(eq(RateLimitTable.key, key))
  assert.equal(atCap?.count, DEFAULT_SCIM_MAX)
  assert.equal(atCap.lastRequest, quota.lastRequest)
  t.diagnostic(`request ${DEFAULT_SCIM_MAX + 1} returned 429 after ${capReceived - quota.lastRequest} ms; Retry-After: ${retry}s`)

  const groups = "/api/auth/scim/v2/Groups"
  await db.update(RateLimitTable).set({ lastRequest: Date.now() + 10_000 }).where(eq(RateLimitTable.key, key))
  const skewed = await scim(origins[1]!, "GET", groups, alpha.bearer)
  assertThrottled(skewed)
  assert.equal(skewed.headers.get("retry-after"), "60", "a future window timestamp does not inflate Retry-After")
  const unrelated = await scim(origins[1]!, "GET", USERS, beta.bearer)
  assert.equal(unrelated.status, 200, "another organization on the same IP is not throttled")
  assert.equal(list(field(unrelated.body, "Resources")).length, 0)

  const discovery = "/api/auth/scim/v2/ServiceProviderConfig"
  const invalidOrganization = Buffer.from("fixture:provider:not-an-org-id").toString("base64url")
  const stale = Buffer.from(`fixture:openwork-scim-${alpha.orgId}:${alpha.orgId}`).toString("base64url")
  for (let index = 0; index < 22; index += 1) {
    const malformed = index % 2 ? "not%base64" : invalidOrganization
    assert.equal((await scim(origins[index % 2]!, "GET", USERS, malformed)).status, 401)
  }
  assert.equal((await scim(origins[0]!, "GET", discovery)).status, 200, "malformed tokens did not drain the public discovery quota")
  for (let index = 1; index < 21; index += 1) {
    const call = await scim(origins[index % 2]!, "GET", index % 2 ? USERS : groups, index % 2 ? stale : undefined)
    if (index === 20) assertThrottled(call)
    else assert.equal(call.status, 401)
  }
  assertThrottled(await scim(origins[0]!, "GET", discovery))
  assert.equal((await scim(origins[0]!, "GET", USERS, invalidOrganization)).status, 401, "malformed tokens always return 401")
  assert.equal((await scim(origins[1]!, "GET", USERS, beta.bearer)).status, 200, "invalid traffic does not consume a valid organization's quota")

  await db.update(RateLimitTable).set({ lastRequest: Date.now() - SCIM_RATE_LIMIT_WINDOW_MS }).where(eq(RateLimitTable.key, key))
  assert.equal((await scim(origins[1]!, "GET", `${USERS}/${expected[0]}`, alpha.bearer)).status, 200, "requests recover at the window boundary")

  for (let index = 0; index < 6; index += 1) {
    const signIn = await den.request(null, "POST", `${origins[index % 2]}/api/auth/sign-in/email`, {
      headers: { "x-real-ip": IP },
      body: { email: `not-a-user@${alpha.domain}`, password: "Unsuccessful-fixture-password!" },
    })
    assert.equal(signIn.status, index < 5 ? 401 : 429, `sign-in attempt ${index + 1}`)
    if (index === 5) assert.match(signIn.headers.get("retry-after") ?? "", /^[1-9]\d*$/)
  }
  t.diagnostic("one slot claimed once across processes; standard countdown, tenant/IP separation, reset and strict sign-in verified")
})
