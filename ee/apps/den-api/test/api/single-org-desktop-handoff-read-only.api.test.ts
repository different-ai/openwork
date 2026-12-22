import assert from "node:assert/strict"
import { after, test } from "node:test"
import { MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { bootDen, field, summary, text } from "./harness.js"

const ownerEmail = "owner@example.test"
const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "true",
  DEN_SINGLE_ORG_OWNER_EMAILS: ownerEmail,
} })
after(() => den.close())
const { db } = await import("../../src/db.js")

async function desktopHandoff(browserToken: string, userId: string) {
  const created = await den.request(browserToken, "POST", "/v1/auth/desktop-handoff", { body: { desktopScheme: "openwork" } })
  assert.equal(created.status, 200, summary(created))
  const grant = text(field(created.body, "grant"), "grant")
  const exchanged = await den.request(null, "POST", "/v1/auth/desktop-handoff/exchange", { body: { grant } })
  assert.equal(exchanged.status, 200, summary(exchanged))
  assert.equal(field(exchanged.body, "user", "id"), userId)
  const token = text(field(exchanged.body, "token"), "desktop session token")
  assert.notEqual(token, browserToken)
  return { token, organization: field(exchanged.body, "organization") }
}

test("desktop sign-in reports existing organization membership without adding anyone", async () => {
  const person = await den.signUp("Early Person")
  const owner = await den.signUp("Singleton Owner", ownerEmail)
  const organizations = await db.select({ id: OrganizationTable.id, slug: OrganizationTable.slug, name: OrganizationTable.name }).from(OrganizationTable)
  assert.equal(organizations.length, 1)
  const [organization] = organizations
  assert.ok(organization)

  const members = () => db.select({ userId: MemberTable.userId, organizationId: MemberTable.organizationId, role: MemberTable.role }).from(MemberTable)
  const expectedMembers = [{ userId: owner.userId, organizationId: organization.id, role: "owner" }]
  assert.deepEqual(await members(), expectedMembers)

  const desktop = await desktopHandoff(person.token, person.userId)
  assert.deepEqual(await members(), expectedMembers)
  assert.equal(desktop.organization, null)

  const listed = await den.request(desktop.token, "GET", "/v1/me/orgs")
  assert.equal(listed.status, 200, summary(listed))
  assert.deepEqual(await members(), expectedMembers)
  assert.deepEqual(field(listed.body, "orgs"), [])

  const ownerDesktop = await desktopHandoff(owner.token, owner.userId)
  assert.deepEqual(ownerDesktop.organization, organization)
  assert.deepEqual(await members(), expectedMembers)
})
