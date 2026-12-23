import assert from "node:assert/strict"
import { after, test } from "node:test"
import { MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { bootDen, field, list, summary } from "./harness.js"

const ownerEmail = "owner@example.test"
const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "true",
  DEN_SINGLE_ORG_OWNER_EMAILS: ownerEmail,
} })
after(() => den.close())
const { db } = await import("../../src/db.js")

const person = await den.signUp("Early signup")
assert.deepEqual(await db.select().from(OrganizationTable), [])
const owner = await den.signUp("Fixture owner", ownerEmail)
const organizations = await db.select({ id: OrganizationTable.id, slug: OrganizationTable.slug }).from(OrganizationTable)
assert.equal(organizations.length, 1)
const [organization] = organizations
assert.ok(organization)
const ownerOnly = await db.select().from(MemberTable)
assert.deepEqual(ownerOnly.map(({ userId, organizationId, role, removedAt }) => ({ userId, organizationId, role, removedAt })), [
  { userId: owner.userId, organizationId: organization.id, role: "owner", removedAt: null },
])

async function assertEmptyOrganizationList() {
  const result = await den.request(person.token, "GET", "/v1/me/orgs")
  assert.equal(result.status, 200, summary(result))
  assert.deepEqual(result.body, { orgs: [], activeOrgId: null, activeOrgSlug: null })
  assert.deepEqual(await db.select().from(MemberTable), ownerOnly)
}

async function assertEmptyWorkerList() {
  const result = await den.request(person.token, "GET", "/v1/workers")
  assert.equal(result.status, 200, summary(result))
  assert.deepEqual(result.body, { workers: [], nextCursor: null })
  assert.deepEqual(await db.select().from(MemberTable), ownerOnly)
}

test("listing organizations does not enroll a signed-in person who has no membership", async () => {
  await assertEmptyOrganizationList()
})

test("listing workers does not enroll a signed-in person who has no membership", async () => {
  await assertEmptyWorkerList()
})

test("the owner still sees their organization and owner role", async () => {
  const result = await den.request(owner.token, "GET", "/v1/me/orgs")
  assert.equal(result.status, 200, summary(result))
  assert.equal(field(result.body, "activeOrgId"), organization.id)
  assert.equal(field(result.body, "activeOrgSlug"), organization.slug)
  assert.deepEqual(list(field(result.body, "orgs")).map(({ id, slug, role, isActive }) => ({ id, slug, role, isActive })), [
    { id: organization.id, slug: organization.slug, role: "owner", isActive: true },
  ])
})
