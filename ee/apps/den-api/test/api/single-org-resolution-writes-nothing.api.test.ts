import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, DesktopPolicyTable, GatewayKeyTable, MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { gatewayBearerKey, gatewayBearerKeyMatchesDigest } from "@openwork-ee/utils/gateway-bearer-key"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen } from "./harness.js"

const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_SINGLE_ORG_OWNER_EMAILS: "",
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "true",
} })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { resolveUserOrganizations } = await import("../../src/orgs.js")

test("resolving organizations on a fresh install creates no organization", async () => {
  assert.deepEqual(await db.select().from(OrganizationTable), [])
  const userId = createDenTypeId("user")
  await db.insert(AuthUserTable).values({ id: userId, name: "Fixture user", email: "eligible@example.test", emailVerified: true })

  assert.deepEqual(await resolveUserOrganizations({ userId }), { orgs: [], activeOrgId: null, activeOrgSlug: null })
  assert.deepEqual(await db.select().from(OrganizationTable), [])
  assert.deepEqual(await db.select().from(MemberTable), [])
})

test("resolving organizations for a member does not recreate their gateway key or the default desktop policy", async () => {
  const owner = await den.signUp("Fixture owner")
  const userId = normalizeDenTypeId("user", owner.userId)
  const [organization] = await db.select().from(OrganizationTable)
  assert.ok(organization)
  const [member] = await db.select().from(MemberTable).where(and(
    eq(MemberTable.organizationId, organization.id),
    eq(MemberTable.userId, userId),
    isNull(MemberTable.removedAt),
  ))
  assert.ok(member)
  assert.equal(member.role, "owner")

  const ownerKeys = and(
    eq(GatewayKeyTable.organization_id, organization.id),
    eq(GatewayKeyTable.org_membership_id, member.id),
  )
  const defaultPolicies = and(
    eq(DesktopPolicyTable.organizationId, organization.id),
    eq(DesktopPolicyTable.isDefault, true),
    isNull(DesktopPolicyTable.deletedAt),
  )
  const [key] = await db.select().from(GatewayKeyTable).where(ownerKeys)
  assert.ok(key)
  assert.equal(key.status, "active")
  assert.equal(key.revoked_at, null)
  assert.ok(await gatewayBearerKeyMatchesDigest(gatewayBearerKey(key.encrypted_key), key.key_hash))
  const readDefaultPolicies = () => db.select({ id: DesktopPolicyTable.id }).from(DesktopPolicyTable).where(defaultPolicies)
  assert.equal((await readDefaultPolicies()).length, 1)

  await db.delete(GatewayKeyTable).where(ownerKeys)
  await db.delete(DesktopPolicyTable).where(defaultPolicies)

  const result = await resolveUserOrganizations({ userId })
  assert.deepEqual(result.orgs.map((org) => org.id), [organization.id])
  assert.equal(result.activeOrgId, organization.id)
  assert.equal(result.activeOrgSlug, organization.slug)
  assert.deepEqual(await db.select({ id: GatewayKeyTable.id }).from(GatewayKeyTable).where(ownerKeys), [])
  assert.deepEqual(await readDefaultPolicies(), [])
})
