import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { after, test } from "node:test"
import { and, eq, sql } from "@openwork-ee/den-db/drizzle"
import { AuthAccountTable, MemberTable, RateLimitTable, ScimGroupTable, ScimProviderTable, ScimUserTombstoneTable, SsoProviderTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, text } from "./harness.js"

const scale = process.env.DEN_SCIM_PAGINATION_SCALE === "1"
const den = await bootDen(scale ? { http: true, env: {
  OPENWORK_DEV_MODE: "0",
  NODE_ENV: "production",
  DEN_SCIM_RATE_LIMIT_MAX: "",
} } : {})
after(() => den.close())
const { db } = await import("../../src/db.js")
const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User"

async function directory(label: string) {
  const { orgId, owner } = await den.createOrg(await den.signUp(`${label} Owner`), `${label} Directory`)
  const organizationId = normalizeDenTypeId("organization", orgId)
  const domain = `${label.toLowerCase()}-${den.stamp}.test`
  const saml = await den.as(owner, orgId)("POST", "/v1/sso/saml", {
    issuer: `http://127.0.0.1/saml/${label}-${den.stamp}`,
    domain,
    entryPoint: `https://login.example.test/${label}/saml2`,
    cert: "fixture-signing-certificate",
    audience: "http://127.0.0.1:8790",
  })
  assert.equal(saml.status, 201)
  await db.update(SsoProviderTable).set({ domainVerified: true }).where(eq(SsoProviderTable.organizationId, organizationId))
  await den.arrangeSsoConnectionEnabled(orgId)
  async function rotate() {
    const issued = await den.as(owner, orgId)("POST", "/v1/scim/token")
    assert.equal(issued.status, 201)
    return text(field(issued.body, "scimToken"), "SCIM token")
  }
  const token = await rotate()
  const request = (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown, origin = "", bearer: string | null = token) => den.request(null, method, `${origin}/api/auth/scim/v2${path}`, {
    headers: {
      ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
      "x-real-ip": "192.0.2.62",
      accept: "application/scim+json, application/json",
      "content-type": "application/scim+json",
      "user-agent": "Okta SCIM Client 1.0.0",
    },
    body,
  })
  const email = (index: number) => `directory-${index}@${domain}`
  const post = (index: number, origin = "") => request("POST", "/Users", {
    schemas: [USER_SCHEMA],
    userName: email(index),
    name: { formatted: `Directory ${index}` },
    emails: [{ primary: true, value: email(index), type: "work" }],
    externalId: `directory-${index}`,
    active: true,
  }, origin)
  async function create(index: number, origin = "") {
    const result = await post(index, origin)
    assert.equal(result.status, 201, `create directory user ${index}`)
    return text(field(result.body, "id"), "SCIM user ID")
  }
  async function page(query = "", origin = "") {
    const result = await request("GET", `/Users${query ? `?${query}` : ""}`, undefined, origin)
    assert.equal(result.status, 200)
    return result.body
  }
  return { admin: den.as(owner, orgId), create, email, join: (person: Awaited<ReturnType<typeof den.signUp>>) => den.join(owner, orgId, person), organizationId, page, post, request, rotate, token }
}

async function directoryOrder(org: Awaited<ReturnType<typeof directory>>) {
  const [provider] = await db.select().from(ScimProviderTable).where(eq(ScimProviderTable.organizationId, org.organizationId))
  assert.ok(provider)
  const rows = await db.select({ userId: AuthAccountTable.userId }).from(AuthAccountTable)
    .where(eq(AuthAccountTable.providerId, provider.providerId)).orderBy(AuthAccountTable.id)
  return rows.map((row) => row.userId)
}

test("SCIM keeps admin-removed members visible until an explicit reprovision", async () => {
  const org = await directory("Removed")
  const id = normalizeDenTypeId("user", await org.create(0))
  const membership = () => db.select().from(MemberTable).where(and(eq(MemberTable.organizationId, org.organizationId), eq(MemberTable.userId, id)))
  const [before] = await membership()
  assert.ok(before)
  assert.equal((await org.admin("DELETE", `/v1/members/${before.id}`)).status, 204)
  assert.ok((await membership())[0]?.removedAt)

  const single = await org.request("GET", `/Users/${id}`)
  assert.equal(single.status, 200)
  assert.equal(field(single.body, "active"), true)
  for (const query of ["", lookup(`userName eq "${org.email(0)}"`)]) {
    const page = await org.page(query)
    assertPage(page, 1, 1, [id])
    assert.deepEqual(list(field(page, "Resources"), "SCIM Resources"), [single.body])
  }
  assert.ok((await membership())[0]?.removedAt, "reads do not restore membership")
  const created = await org.post(0)
  assert.equal(created.status, 201)
  assert.equal(field(created.body, "id"), id)
  const [restored] = await membership()
  assert.ok(restored)
  assert.equal(restored.removedAt, null)
  assert.notEqual(restored.id, before.id)
})

test("both Users list paths reject missing, malformed and rotated SCIM tokens", async () => {
  const org = await directory("Rotation")
  const valid = await org.rotate()
  for (const path of ["/Users", "/Users/"]) {
    for (const token of [null, "not%base64", org.token]) {
      const response = await org.request("GET", path, undefined, "", token)
      assert.equal(response.status, 401)
      assert.deepEqual(field(response.body, "schemas"), ["urn:ietf:params:scim:api:messages:2.0:Error"])
      assert.equal(field(response.body, "status"), "401")
    }
    assert.equal((await org.request("GET", path, undefined, "", valid)).status, 200)
  }
  if (scale) {
    const invalid = await db.select({ count: RateLimitTable.count }).from(RateLimitTable).where(sql`${RateLimitTable.key} like 'scim:invalid:%'`)
    assert.deepEqual(invalid, [{ count: 4 }])
    const [quota] = await db.select().from(RateLimitTable).where(eq(RateLimitTable.key, `scim:organization:${org.organizationId}`))
    assert.equal(quota?.count, 2)
  }
})

function resourceIds(body: unknown) {
  return list(field(body, "Resources"), "SCIM Resources").map((resource) => text(field(resource, "id"), "SCIM resource ID"))
}

async function provision(org: Awaited<ReturnType<typeof directory>>, size: number, origins = [""]) {
  const ids: string[] = []
  for (let index = 0; index < size; index += 8) {
    ids.push(...await Promise.all(Array.from({ length: Math.min(8, size - index) }, (_, offset) => {
      const n = index + offset
      return org.create(n, origins[n % origins.length])
    })))
  }
  return ids
}

function assertPage(body: unknown, startIndex: number, total: number, expected: string[]) {
  assert.equal(field(body, "startIndex"), startIndex)
  assert.equal(field(body, "totalResults"), total)
  assert.equal(field(body, "itemsPerPage"), expected.length)
  assert.deepEqual(resourceIds(body), expected)
}

function lookup(filter: string, startIndex = 1, count = 100) {
  return new URLSearchParams({ filter, startIndex: String(startIndex), count: String(count) }).toString()
}

test("SCIM pages a 250-user directory while preserving filtering, organization scope, and resource shape", { timeout: 90_000 }, async () => {
  const org = await directory("Alpha")
  const beta = await directory("Beta")
  const betaUser = await beta.create(0)
  const existing = await den.signUp("Existing Directory Member", org.email(253))
  await org.join(existing)
  const created = await provision(org, 250)
  const expected = await directoryOrder(org)
  assert.deepEqual([...expected].sort(), [...created].sort())
  assert.ok(existing.userId < [...created].sort()[0], "existing global user predates the first page")
  for (const [query, start, size] of [
    ["", 1, 100], ["startIndex=1&count=100", 1, 100], ["startIndex=100&count=2", 100, 2],
    ["startIndex=101&count=100", 101, 100], ["startIndex=200&count=2", 200, 2],
    ["startIndex=201", 201, 50], ["startIndex=251", 251, 0],
    ["startIndex=0&count=1", 1, 1], ["startIndex=-9&count=1", 1, 1],
    ["startIndex=101&count=0", 101, 0], ["count=-8", 1, 0], ["count=200", 1, 100],
  ] as const) {
    assertPage(await org.page(query), start, 250, expected.slice(start - 1, start - 1 + size))
  }
  const trailingSlash = await org.request("GET", "/Users/?startIndex=101&count=100")
  assert.equal(trailingSlash.status, 200)
  assertPage(trailingSlash.body, 101, 250, expected.slice(100, 200))

  const lateIndex = created.indexOf(expected[231])
  const lateUser = created[lateIndex]
  const byName = `userName eq "${org.email(lateIndex).toUpperCase()}"`
  assertPage(await org.page(lookup(byName)), 1, 1, [lateUser])
  assertPage(await org.page(lookup(byName, 2)), 2, 1, [])
  assertPage(await org.page(lookup(byName, 1, 0)), 1, 1, [])
  assertPage(await org.page(lookup(`externalId eq directory-${lateIndex}`)), 1, 1, [lateUser])
  assertPage(await org.page(lookup(`externalId eq "DIRECTORY-${lateIndex}"`)), 1, 0, [])
  assertPage(await beta.page(), 1, 1, [betaUser])
  assertPage(await beta.page(lookup(byName)), 1, 0, [])
  assertPage(await org.page(lookup(`userName eq "${beta.email(0)}"`, 2)), 2, 0, [])
  const invalid = await org.request("GET", `/Users?${lookup('userName sw "directory"')}`)
  assert.equal(invalid.status, 400)
  assert.equal(field(invalid.body, "scimType"), "invalidFilter")
  const single = await org.request("GET", `/Users/${lateUser}`)
  assert.equal(single.status, 200)
  assert.deepEqual(list(field(await org.page(lookup(byName)), "Resources"), "SCIM Resources"), [single.body])

  const first = resourceIds(await org.page())
  const [secondDuringCreation, ...added] = await Promise.all([
    org.page("startIndex=101"), org.create(250), org.create(251), org.create(252), org.create(253),
  ])
  const last = await org.page("startIndex=201")
  const enumerated = [...first, ...resourceIds(secondDuringCreation), ...resourceIds(last)]
  assert.equal(added[3], existing.userId)
  assert.deepEqual(enumerated, await directoryOrder(org))
  assert.deepEqual(enumerated.slice(0, 250), expected)
  assert.deepEqual(enumerated.slice(250).sort(), [...added].sort())

  // The separate Den Groups route already pages Group resources; count does not
  // truncate a Group's embedded members array.
  const [provider] = await db.select().from(ScimProviderTable).where(eq(ScimProviderTable.organizationId, org.organizationId))
  assert.ok(provider)
  await db.insert(ScimGroupTable).values(Array.from({ length: 104 }, (_, i) => {
    const id = createDenTypeId("scimGroup")
    return { id, scimGroupId: id, organizationId: org.organizationId, providerId: provider.providerId, displayName: `Group ${i}` }
  }))
  const grouped = expected.slice(0, 120)
  const group = await org.request("POST", "/Groups", {
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
    displayName: "Large Group",
    members: grouped.map((value) => ({ value })),
  })
  assert.equal(group.status, 201)
  const groupId = text(field(group.body, "id"), "SCIM group ID")
  const groupFirst = await org.request("GET", "/Groups?startIndex=1&count=100")
  const groupLast = await org.request("GET", "/Groups?startIndex=101&count=100")
  assert.equal(groupFirst.status, 200)
  assert.equal(groupLast.status, 200)
  assert.equal(field(groupLast.body, "startIndex"), 101)
  assert.equal(field(groupLast.body, "itemsPerPage"), 5)
  assert.equal(field(groupLast.body, "totalResults"), 105)
  assert.equal(new Set([...resourceIds(groupFirst.body), ...resourceIds(groupLast.body)]).size, 105)
  const groupQuery = await org.request("GET", `/Groups?${lookup('displayName eq "Large Group"', 1, 1)}`)
  assert.equal(groupQuery.status, 200)
  assertPage(groupQuery.body, 1, 1, [groupId])
  const [groupResource] = list(field(groupQuery.body, "Resources"), "groups")
  assert.deepEqual(list(field(groupResource, "members"), "group members").map((row) => field(row, "value")).sort(), [...grouped].sort())
  const groupedSingle = await org.request("GET", `/Users/${grouped[0]}`)
  assert.equal(groupedSingle.status, 200)
  assert.equal(list(field(groupedSingle.body, "groups"), "user groups").length, 1)
  assert.deepEqual(list(field(await org.page("count=1"), "Resources"), "SCIM Resources"), [groupedSingle.body])

  // A real SCIM deactivation leaves a tombstone, not a resource to enumerate.
  const deactivated = await org.request("PATCH", `/Users/${lateUser}`, {
    schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
    Operations: [{ op: "replace", path: "active", value: false }],
  })
  assert.equal(deactivated.status, 204)
  const [tombstone] = await db.select().from(ScimUserTombstoneTable).where(eq(ScimUserTombstoneTable.deprovisionedUserId, normalizeDenTypeId("user", lateUser)))
  assert.equal(tombstone?.organizationId, org.organizationId)
  assertPage(await org.page(lookup(byName)), 1, 0, [])
  assertPage(await org.page("startIndex=201"), 201, 253, enumerated.filter((id) => id !== lateUser).slice(200))
})

// Run on the combined rate-limit + pagination code with DEN_SCIM_PAGINATION_SCALE=1.
test("SCIM imports 1200 users exactly once across two HTTP processes", { skip: !scale, timeout: 300_000 }, async (t) => {
  assert.equal(process.env.DATABASE_REDIS_URL, "")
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
  const org = await directory("Scale")
  const before = performance.now()
  const created = await provision(org, 1200, origins)
  const provisioningMs = Math.round(performance.now() - before)
  const quotaKey = `scim:organization:${org.organizationId}`
  const [beforeImport] = await db.select().from(RateLimitTable).where(eq(RateLimitTable.key, quotaKey))
  assert.ok(beforeImport && beforeImport.count > 0 && beforeImport.count <= 1200)
  const listed: string[] = []
  const importStart = performance.now()
  const expected = await directoryOrder(org)
  assert.deepEqual([...expected].sort(), [...created].sort())
  for (let page = 0; page < 12; page++) {
    const index = page * 100 + 1
    const response = await org.page(`startIndex=${index}&count=100`, origins[page % origins.length])
    assertPage(response, index, 1200, expected.slice(index - 1, index + 99))
    listed.push(...resourceIds(response))
  }
  assert.equal(new Set(listed).size, 1200)
  assert.deepEqual(listed, expected)
  const importMs = Math.round(performance.now() - importStart)
  const [quota] = await db.select().from(RateLimitTable).where(eq(RateLimitTable.key, quotaKey))
  assert.ok(quota)
  if (quota.lastRequest === beforeImport.lastRequest) {
    assert.equal(quota.count, beforeImport.count + 12, "both processes and reads/writes shared the organization quota")
  } else {
    assert.ok(quota.count > 0 && quota.count <= 12, "only import requests can start a new quota window")
  }
  t.diagnostic(`1200 creates in ${provisioningMs} ms; 12 pages in ${importMs} ms; 1200 unique IDs, no errors or duplicates; quota before/after import: ${beforeImport.count}/${quota.count}`)
})
