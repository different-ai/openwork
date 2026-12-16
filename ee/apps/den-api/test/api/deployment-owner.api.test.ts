import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field } from "./harness.js"

const email = "pilot@corp.example.test"
const subject = "pinned-pilot"
const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org", DEN_DEPLOYMENT: "self_hosted",
  DEN_SINGLE_ORG_OWNER_EMAILS: email, DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: "fixture-bootstrap", DEN_BOOTSTRAP_OIDC_SUBJECT: subject,
  DEN_BOOTSTRAP_OIDC_CLIENT_ID: "organization", DEN_BOOTSTRAP_OIDC_ISSUER: "https://fixture.okta.com",
  DEN_SSO_OPERATOR_VERIFIED_DOMAINS: "corp.example.test",
} })
after(() => den.close())
const { applyDeploymentConfig, ensureDeploymentCaller } = await import("../../src/config-blobs/deployment-apply.js")
const { db } = await import("../../src/db.js")
const { AuthAccountTable, AuthUserTable, MemberTable, OrganizationTable } = await import("@openwork-ee/den-db/schema")
const { eq } = await import("@openwork-ee/den-db/drizzle")
const { claimFirstDeploymentOwner, ensureSingletonOrganizationForUser } = await import("../../src/orgs.js")
const { provisionSsoMembership } = await import("../../src/identity-provisioning.js")

test("only the single linked pinned identity can claim an imported invitation, even with verified email", async () => {
  const contents = JSON.stringify({ areas: { members: { people: { specVersion: 1, items: [
    { name: email, spec: { email, role: "owner", status: "active", teams: [], managedBy: "manual" } },
  ] } } } })
  const result = await applyDeploymentConfig({ contents, mode: "merge", allowDelete: false, dryRun: false, holdMs: 60_000 })
  assert.equal(result.status, "applied", JSON.stringify(result))
  const status = await den.request(null, "GET", "/v1/auth/bootstrap/status")
  assert.equal(field(status.body, "status"), "unavailable")
  const [{ id: organizationId }] = await db.select({ id: OrganizationTable.id }).from(OrganizationTable)
  const userId = createDenTypeId("user")
  await db.insert(AuthUserTable).values({ id: userId, name: "Pilot", email, emailVerified: true })
  const providerId = "company"
  const other = createDenTypeId("account")
  await db.insert(AuthAccountTable).values([
    { id: createDenTypeId("account"), userId, accountId: subject, providerId },
    { id: other, userId, accountId: "other", providerId: "other" },
  ])
  await provisionSsoMembership({ organizationId, userId, email })
  const role = async () => (await db.select({ role: MemberTable.role }).from(MemberTable).where(eq(MemberTable.userId, userId)))[0].role
  await ensureSingletonOrganizationForUser(userId)
  assert.equal(await role(), "admin")
  const claim = (provider: string) => claimFirstDeploymentOwner(organizationId, userId, email, { subject, providerId: provider })
  await claim(providerId)
  assert.equal(await role(), "admin")
  await db.delete(AuthAccountTable).where(eq(AuthAccountTable.id, other))
  await claim("other")
  assert.equal(await role(), "admin")
  await Promise.all([claim(providerId), claim(providerId)])
  assert.equal(await role(), "owner")
})

test("a linked account cannot be reused as the deployment identity", async () => {
  const { caller } = await ensureDeploymentCaller()
  const { auth } = await import("../../src/auth.js")
  const { internalAdapter } = await auth.$context
  await assert.rejects(internalAdapter.createSession(caller.userId, true), { status: "FORBIDDEN" })
  await db.insert(AuthAccountTable).values({
    id: createDenTypeId("account"), userId: caller.userId, accountId: "unexpected", providerId: "other",
  })
  await assert.rejects(ensureDeploymentCaller(), /linked to a sign-in account/)
})
