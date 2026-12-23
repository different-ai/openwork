import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, summary } from "./harness.js"

const ownerEmail = "owner@example.test"
const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "true",
  DEN_SINGLE_ORG_OWNER_EMAILS: ownerEmail,
} })
after(() => den.close())
const { db } = await import("../../src/db.js")

const defaultPerson = await den.signUp("Default Organization Person")
const namedPerson = await den.signUp("Named Organization Person")
const switchPerson = await den.signUp("Switch Organization Person")
const owner = await den.signUp("Workspace Owner", ownerEmail)
const organizations = await db.select({ id: OrganizationTable.id }).from(OrganizationTable)
assert.equal(organizations.length, 1)
const [organization] = organizations
assert.ok(organization)
const orgId = organization.id
const members = await db.select().from(MemberTable)
assert.deepEqual(members.map(({ organizationId, userId, role }) => ({ organizationId, userId, role })), [
  { organizationId: orgId, userId: owner.userId, role: "owner" },
])

async function assertNoMembership(userId: string) {
  const rows = await db.select({ id: MemberTable.id }).from(MemberTable)
    .where(eq(MemberTable.userId, normalizeDenTypeId("user", userId)))
  assert.deepEqual(rows, [])
}

test("a signed-in non-member cannot open the default organization", async () => {
  const result = await den.request(defaultPerson.token, "GET", "/v1/org")
  assert.equal(result.status, 404, summary(result))
  assert.deepEqual(result.body, { error: "organization_not_found" })
  await assertNoMembership(defaultPerson.userId)
})

test("a signed-in non-member cannot open the organization by explicitly naming it", async () => {
  const result = await den.request(namedPerson.token, "GET", "/v1/org", { orgId })
  assert.equal(result.status, 404, summary(result))
  assert.deepEqual(result.body, { error: "organization_not_found" })
  await assertNoMembership(namedPerson.userId)
})

test("a signed-in non-member cannot make the organization active", async () => {
  const result = await den.request(switchPerson.token, "POST", "/v1/me/active-organization", { body: { organizationId: orgId } })
  assert.equal(result.status, 403, summary(result))
  assert.deepEqual(result.body, { error: "forbidden", message: "You do not have access to this organization." })
  await assertNoMembership(switchPerson.userId)
})

test("the owner can open the organization and sees their own membership", async () => {
  const result = await den.request(owner.token, "GET", "/v1/org")
  assert.equal(result.status, 200, summary(result))
  assert.equal(field(result.body, "organization", "id"), orgId)
  const membership = list(field(result.body, "members")).find((member) => field(member, "user", "id") === owner.userId)
  assert.equal(membership?.role, "owner")
})
