import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { InvitationTable, MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, summary, text } from "./harness.js"

const ownerEmail = "owner@example.test"
const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "true",
  DEN_SINGLE_ORG_OWNER_EMAILS: ownerEmail,
} })
after(() => den.close())
const { db } = await import("../../src/db.js")

const reader = await den.signUp("Early reader")
const invitee = await den.signUp("Early invitee")
assert.deepEqual(await db.select().from(OrganizationTable), [])
const owner = await den.signUp("Fixture owner", ownerEmail)
const organizations = await db.select({ id: OrganizationTable.id }).from(OrganizationTable)
assert.equal(organizations.length, 1)
const [organization] = organizations
assert.ok(organization)
const orgId = organization.id

const memberRows = () => db.select({
  userId: MemberTable.userId,
  organizationId: MemberTable.organizationId,
  role: MemberTable.role,
  removedAt: MemberTable.removedAt,
}).from(MemberTable)
assert.deepEqual(await memberRows(), [{ userId: owner.userId, organizationId: orgId, role: "owner", removedAt: null }])

const membershipsFor = (userId: string) => memberRows().where(eq(MemberTable.userId, normalizeDenTypeId("user", userId)))
const invitationRows = (id: typeof InvitationTable.$inferSelect.id) => db.select({
  email: InvitationTable.email,
  organizationId: InvitationTable.organizationId,
  role: InvitationTable.role,
  status: InvitationTable.status,
}).from(InvitationTable).where(eq(InvitationTable.id, id))

async function inviteAdmin(email: string) {
  const result = await den.request(owner.token, "POST", "/v1/invitations", { orgId, body: { email, role: "admin" } })
  assert.equal(result.status, 201, summary(result))
  return {
    invitationId: normalizeDenTypeId("invitation", text(field(result.body, "invitationId"), "invitation id")),
    inviteToken: text(field(result.body, "inviteToken"), "invite token"),
  }
}

test("listing organizations and workers leaves an admin invitation pending", async () => {
  const { invitationId } = await inviteAdmin(reader.email)
  const assertPendingAndUnjoined = async () => {
    assert.deepEqual(await invitationRows(invitationId), [{ email: reader.email, organizationId: orgId, role: "admin", status: "pending" }])
    assert.deepEqual(await membershipsFor(reader.userId), [])
  }
  await assertPendingAndUnjoined()

  const orgs = await den.request(reader.token, "GET", "/v1/me/orgs")
  assert.equal(orgs.status, 200, summary(orgs))
  assert.deepEqual(field(orgs.body, "orgs"), [])
  await assertPendingAndUnjoined()

  const workers = await den.request(reader.token, "GET", "/v1/workers")
  assert.equal(workers.status, 200, summary(workers))
  assert.deepEqual(field(workers.body, "workers"), [])
  await assertPendingAndUnjoined()
})

test("explicitly accepting an admin invitation joins the organization as an admin", async () => {
  const { invitationId, inviteToken } = await inviteAdmin(invitee.email)
  assert.deepEqual(await invitationRows(invitationId), [{ email: invitee.email, organizationId: orgId, role: "admin", status: "pending" }])
  assert.deepEqual(await membershipsFor(invitee.userId), [])

  const result = await den.request(invitee.token, "POST", "/v1/orgs/invitations/accept", { body: { id: inviteToken } })
  assert.equal(result.status, 200, summary(result))
  assert.equal(field(result.body, "accepted"), true)
  assert.equal(field(result.body, "organizationId"), orgId)
  assert.deepEqual(await membershipsFor(invitee.userId), [{ userId: invitee.userId, organizationId: orgId, role: "admin", removedAt: null }])
  assert.deepEqual(await invitationRows(invitationId), [{ email: invitee.email, organizationId: orgId, role: "admin", status: "accepted" }])
})
