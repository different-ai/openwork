import assert from "node:assert/strict"
import { after, test } from "node:test"
import { AuthUserTable, MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { eq } from "@openwork-ee/den-db/drizzle"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_ORG_MODE: "single_org", DEN_SINGLE_ORG_OWNER_EMAILS: "" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { env } = await import("../../src/env.js")
const { ensureSingletonOrganizationForUser, getSingletonOrganization } = await import("../../src/orgs.js")
const { exchangePreclaimAssertion } = await import("../../src/workspace-preclaim.js")

test("single-org mode disables bootstrap and assertion exchange", async () => {
  const result = await den.request(null, "POST", "/v1/bootstrap/workspace", { body: { workspaceName: "Fixture workspace" } })
  assert.equal(result.status, 409, summary(result))
  assert.deepEqual(result.body, { error: "single_org_mode", message: "Workspace bootstrap is disabled in single-org mode." })
  assert.deepEqual(await exchangePreclaimAssertion("fixture-assertion"), {
    ok: false,
    status: 400,
    body: { error: "invalid_grant", error_description: "Anonymous workspace bootstrap is disabled in single-org mode." },
  })
})

test("forced ownership does not enroll a user without an email address", async () => {
  const organizationId = createDenTypeId("organization")
  const check = async (expectedOrganizationIds: string[]) => {
    for (const email of ["", " "]) {
      const userId = createDenTypeId("user")
      await db.insert(AuthUserTable).values({ id: userId, name: "Fixture user", email })
      try {
        assert.equal(await ensureSingletonOrganizationForUser(userId, { forceOwner: true }), null)
        const organizations = await db.select({ id: OrganizationTable.id }).from(OrganizationTable)
        assert.deepEqual(organizations.map(({ id }) => id), expectedOrganizationIds)
        assert.deepEqual(await db.select().from(MemberTable), [])
      } finally {
        await db.delete(AuthUserTable).where(eq(AuthUserTable.id, userId))
      }
    }
  }
  try {
    await check([])
    await db.insert(OrganizationTable).values({ id: organizationId, name: env.singleOrg.name, slug: env.singleOrg.slug })
    await check([organizationId])
  } finally {
    await db.delete(OrganizationTable).where(eq(OrganizationTable.id, organizationId))
  }
})

test("only a human can initialize or join the singleton, even with forced ownership", async () => {
  const agent = createDenTypeId("user")
  const owner = createDenTypeId("user")
  await db.insert(AuthUserTable).values([
    { id: agent, name: "Setup fixture", email: "agent+fixture@agents.openwork.invalid" },
    { id: owner, name: "Fixture owner", email: "owner@example.test", emailVerified: true },
  ])
  assert.equal(await getSingletonOrganization(), null)
  assert.equal(await ensureSingletonOrganizationForUser(agent), null)
  assert.equal(await ensureSingletonOrganizationForUser(agent, { forceOwner: true }), null)
  assert.equal(await getSingletonOrganization(), null)

  const orgId = await ensureSingletonOrganizationForUser(owner)
  assert.ok(orgId)
  const [membership] = await db.select().from(MemberTable).where(eq(MemberTable.userId, owner))
  assert.equal(membership?.role, "owner")
  assert.equal(membership?.organizationId, orgId)
  assert.equal(await ensureSingletonOrganizationForUser(agent), null)
  assert.deepEqual(await db.select().from(MemberTable).where(eq(MemberTable.userId, agent)), [])
})
