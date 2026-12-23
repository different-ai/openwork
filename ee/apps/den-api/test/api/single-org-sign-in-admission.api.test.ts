import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuthSessionTable, MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, summary, text } from "./harness.js"

const ownerEmail = "owner@example.test"
const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "true",
  DEN_SINGLE_ORG_OWNER_EMAILS: ownerEmail,
} })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { sessionTokenDigest } = await import("../../src/session-token.js")

const early = await den.signUp("Early signup")
assert.deepEqual(await db.select().from(OrganizationTable), [])
assert.deepEqual(await db.select().from(MemberTable), [])
const owner = await den.signUp("Fixture owner", ownerEmail)
const organizations = await db.select({ id: OrganizationTable.id }).from(OrganizationTable)
const [organization] = organizations
assert.ok(organization)
const organizationId = organization.id

function readMemberships(userId: string) {
  return db.select({ organizationId: MemberTable.organizationId, role: MemberTable.role })
    .from(MemberTable).where(eq(MemberTable.userId, normalizeDenTypeId("user", userId)))
}

async function assertMemberOrganization(token: string) {
  const listed = await den.request(token, "GET", "/v1/me/orgs")
  assert.equal(listed.status, 200, summary(listed))
  assert.deepEqual(list(field(listed.body, "orgs")).map(({ id, role }) => ({ id, role })), [{ id: organizationId, role: "member" }])
}

test("the listed owner's sign-up creates the organization with them as owner", async () => {
  assert.equal(organizations.length, 1)
  assert.deepEqual(await readMemberships(owner.userId), [{ organizationId, role: "owner" }])

  const sessions = await db.select({ token: AuthSessionTable.token, activeOrganizationId: AuthSessionTable.activeOrganizationId })
    .from(AuthSessionTable).where(eq(AuthSessionTable.userId, normalizeDenTypeId("user", owner.userId)))
  const ownerSession = sessions.find(({ token }) => token === sessionTokenDigest(owner.token))
  assert.equal(ownerSession?.activeOrganizationId, organizationId)
})

test("a person who signs up after the organization exists is a member straight away", async () => {
  const later = await den.signUp("Later signup")
  assert.deepEqual(await readMemberships(later.userId), [{ organizationId, role: "member" }])
  await assertMemberOrganization(later.token)
})

test("a person who signed in before the organization existed joins by signing in again, not by reading", async () => {
  assert.deepEqual(await readMemberships(early.userId), [])
  const listed = await den.request(early.token, "GET", "/v1/me/orgs")
  assert.equal(listed.status, 200, summary(listed))
  assert.deepEqual(field(listed.body, "orgs"), [])
  assert.deepEqual(await readMemberships(early.userId), [])

  const signedIn = await den.signIn(early.email)
  assert.equal(signedIn.status, 200, summary(signedIn))
  assert.equal(field(signedIn.body, "user", "id"), early.userId)
  assert.deepEqual(await readMemberships(early.userId), [{ organizationId, role: "member" }])
  const token = text(field(signedIn.body, "token"), "session token")
  assert.notEqual(token, early.token)
  await assertMemberOrganization(token)
})

test("a member whose live session has no active organization still loads their workspace", async () => {
  const member = await den.signUp("Continuing member")
  await db.update(AuthSessionTable).set({ activeOrganizationId: null })
    .where(eq(AuthSessionTable.userId, normalizeDenTypeId("user", member.userId)))
  const { cache } = await import("../../src/cache.js")
  await cache.auth.deleteSession(member.token)
  await assertMemberOrganization(member.token)
  const loaded = await den.request(member.token, "GET", "/v1/org")
  assert.equal(loaded.status, 200, summary(loaded))
  assert.equal(field(loaded.body, "organization", "id"), organizationId)
})
