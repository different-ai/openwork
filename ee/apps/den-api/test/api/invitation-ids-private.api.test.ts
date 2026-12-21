import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, list, summary, text } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { client } = await import("../../src/db.js")
if (!("getConnection" in client)) throw new Error("Invitation fixtures require the disposable MySQL harness")
const org = await den.createOrg(await den.signUp("Roster Owner"), "Roster workspace")
const admin = await den.newMember(org.owner, org.orgId, "Roster Admin", "admin")
const member = await den.newMember(org.owner, org.orgId, "Roster Member")
const pendingEmail = `pending+${den.stamp}@example.test`
const invited = await den.request(org.owner.token, "POST", "/v1/invitations", { orgId: org.orgId, body: { email: pendingEmail, role: "admin" } })
assert.ok(invited.status < 300, summary(invited))
const invitationId = text(field(invited.body, "invitationId"), "invitation id")
const inviteToken = text(field(invited.body, "inviteToken"), "invite token")

test("only people who may manage invitations see invitation ids in the roster", async () => {
  for (const manager of [org.owner, admin]) {
    const roster = await den.request(manager.token, "GET", "/v1/org", { orgId: org.orgId })
    assert.equal(roster.status, 200, summary(roster))
    assert.ok(list(field(roster.body, "invitations")).some((entry) => entry.id === invitationId))
    assert.ok(list(field(roster.body, "members")).some((entry) => entry.inviteId === invitationId))
  }

  const roster = await den.request(member.token, "GET", "/v1/org", { orgId: org.orgId })
  assert.equal(roster.status, 200, summary(roster))
  assert.ok(!roster.text.includes(invitationId))
  assert.ok(!roster.text.includes(inviteToken))
  assert.deepEqual(field(roster.body, "invitations"), [])
  const pending = list(field(roster.body, "members")).find((entry) => field(entry, "user", "email") === pendingEmail)
  assert.equal(pending?.joinedAt, null)
  assert.equal(pending?.inviteId, null)
})

test("the authentication API's own invitation list follows the same rule", async () => {
  const url = `/api/auth/organization/list-invitations?organizationId=${encodeURIComponent(org.orgId)}`
  const asAdmin = await den.request(null, "GET", url, { headers: { cookie: admin.cookie } })
  assert.equal(asAdmin.status, 200, summary(asAdmin))
  assert.ok(list(asAdmin.body).some((entry) => entry.id === invitationId))
  const asMember = await den.request(null, "GET", url, { headers: { cookie: member.cookie } })
  assert.equal(asMember.status, 200, summary(asMember))
  assert.deepEqual(asMember.body, [])
})

test("an invitation id lets in only the verified recipient, while the link works as before", async () => {
  const claimant = await den.signUp("Pending Claimant", pendingEmail)
  const accept = (id: string) => den.request(claimant.token, "POST", "/v1/orgs/invitations/accept", { body: { id } })
  const unverified = await accept(invitationId)
  assert.equal(unverified.status, 404, summary(unverified))

  await client.execute("UPDATE user SET email_verified = true WHERE id = ?", [claimant.userId])
  const { cache } = await import("../../src/cache.js")
  await cache.auth.deleteSession(claimant.token)
  const verified = await accept(invitationId)
  assert.equal(verified.status, 200, summary(verified))

  const linkEmail = `link+${den.stamp}@example.test`
  const linked = await den.request(org.owner.token, "POST", "/v1/invitations", { orgId: org.orgId, body: { email: linkEmail, role: "member" } })
  const person = await den.signUp("Link Person", linkEmail)
  const joined = await den.request(person.token, "POST", "/v1/orgs/invitations/accept", { body: { id: text(field(linked.body, "inviteToken"), "invite token") } })
  assert.equal(joined.status, 200, summary(joined))
})

test("the authentication API's full organization leaves out invitations for members", async () => {
  await client.execute("DELETE FROM member WHERE organization_id = ? AND user_id IS NULL", [org.orgId])
  const url = `/api/auth/organization/get-full-organization?organizationId=${encodeURIComponent(org.orgId)}`
  const asAdmin = await den.request(null, "GET", url, { headers: { cookie: admin.cookie } })
  assert.equal(asAdmin.status, 200, summary(asAdmin))
  assert.ok(list(field(asAdmin.body, "invitations")).some((entry) => entry.id === invitationId))
  const asMember = await den.request(null, "GET", url, { headers: { cookie: member.cookie } })
  assert.equal(asMember.status, 200, summary(asMember))
  assert.equal(field(asMember.body, "id"), org.orgId)
  assert.deepEqual(field(asMember.body, "invitations"), [])
})
