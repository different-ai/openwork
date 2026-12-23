import assert from "node:assert/strict"
import { after, test } from "node:test"
import { count, eq } from "@openwork-ee/den-db/drizzle"
import { MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { resolveUserOrganizations } = await import("../../src/orgs.js")
const { db } = await import("../../src/db.js")

async function rowCounts() {
  const [organizations] = await db.$primary.select({ total: count() }).from(OrganizationTable)
  const [members] = await db.$primary.select({ total: count() }).from(MemberTable)
  return { organizations: organizations.total, members: members.total }
}

test("a person with no organization sees none without creating organization or membership rows", async () => {
  const person = await den.signUp("Person without a workspace")
  const userId = normalizeDenTypeId("user", person.userId)
  assert.deepEqual(await db.$primary.select({ id: MemberTable.id }).from(MemberTable).where(eq(MemberTable.userId, userId)), [])
  const before = await rowCounts()

  assert.deepEqual(await resolveUserOrganizations({ userId }), { orgs: [], activeOrgId: null, activeOrgSlug: null })
  assert.deepEqual(await rowCounts(), before)
})

test("a person's only organization is selected without a preference", async () => {
  const person = await den.signUp("Person with one workspace")
  const { orgId } = await den.createOrg(person, "Only workspace")
  const userId = normalizeDenTypeId("user", person.userId)
  const before = await rowCounts()

  const { orgs, activeOrgId, activeOrgSlug } = await resolveUserOrganizations({ userId })
  assert.deepEqual(orgs.map(({ id, name, slug }) => ({ id, name, slug })), [{ id: orgId, name: "Only workspace", slug: orgId }])
  assert.equal(activeOrgId, orgId)
  assert.equal(activeOrgSlug, orgId)
  assert.deepEqual(await rowCounts(), before)
})

test("a person with two organizations only gets an active one for a valid preference they belong to", async () => {
  const person = await den.signUp("Person with two workspaces")
  const first = await den.createOrg(person, "Z workspace")
  const second = await den.createOrg(person, "A workspace")
  const outsider = await den.signUp("Outside owner")
  const outside = await den.createOrg(outsider, "Outside workspace")
  const userId = normalizeDenTypeId("user", person.userId)
  const before = await rowCounts()

  const preferences = [
    { preference: {}, expected: null },
    { preference: { activeOrganizationId: second.orgId }, expected: second.orgId },
    { preference: { activeOrganizationId: outside.orgId }, expected: null },
    { preference: { activeOrganizationId: "malformed-id" }, expected: null },
  ]
  for (const { preference, expected } of preferences) {
    const { orgs, activeOrgId, activeOrgSlug } = await resolveUserOrganizations({ userId, ...preference })
    assert.deepEqual(orgs.map(({ id }) => id).sort(), [first.orgId, second.orgId].sort())
    assert.equal(activeOrgId, expected, `preference: ${preference.activeOrganizationId ?? "none"}`)
    assert.equal(activeOrgSlug, expected, `preference: ${preference.activeOrganizationId ?? "none"}`)
    assert.deepEqual(await rowCounts(), before)
  }
})
