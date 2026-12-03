import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { AuthAccountTable, AuthUserTable, ExternalIdentityTable, MemberTable, ScimUserTombstoneTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen } from "./harness.js"

const den = await bootDen()
after(() => den.close())
await import("../../src/auth.js").then(({ auth }) => auth.$context)
const { db } = await import("../../src/db.js")
const { recordScimUserTombstone } = await import("../../src/scim-deprovisioning.js")
const { deleteScimProvisionedAccessForProvider } = await import("../../src/scim.js")
const { dbQueryCounter } = await import("../../src/observability/db-query-count.js")

function testProvider(organizationId: typeof ScimUserTombstoneTable.$inferSelect.organizationId) {
  return {
    id: createDenTypeId("scimProvider"),
    organizationId,
    providerId: "test-directory",
    scimToken: "unused-test-token",
    userId: null,
    groupMappingMode: "metadata_only",
    createdAt: new Date(),
    updatedAt: new Date(),
  }
}

type TombstoneIdentifiers = Pick<typeof ScimUserTombstoneTable.$inferSelect, "externalId" | "email">

async function tombstoneFixture(identifiers: TombstoneIdentifiers, expected = identifiers) {
  const input = {
    organizationId: createDenTypeId("organization"),
    providerId: "test-directory",
    userId: createDenTypeId("user"),
    ...identifiers,
  }
  const key = and(
    eq(ScimUserTombstoneTable.organizationId, input.organizationId),
    eq(ScimUserTombstoneTable.deprovisionedUserId, input.userId),
  )
  const deprovisionedAt = new Date("2024-01-02T03:04:05.678Z")
  await recordScimUserTombstone(input)
  await db.update(ScimUserTombstoneTable).set({ deprovisionedAt }).where(key)
  const read = async () => {
    const rows = await db.$primary.select().from(ScimUserTombstoneTable).where(key)
    assert.equal(rows.length, 1, "exactly one tombstone for this organization and user")
    return rows[0]
  }
  const original = await read()
  assert.equal(original.externalId, expected.externalId)
  assert.equal(original.email, expected.email)
  assert.deepEqual(original.deprovisionedAt, deprovisionedAt)
  return { input, original, read }
}

const known = { externalId: "directory-user", email: "member@example.test" }

test("repeat SCIM tombstone writes preserve known identifiers and the original timestamp", async () => {
  const { input, original, read } = await tombstoneFixture(known)

  await recordScimUserTombstone({ ...input, externalId: null, email: null })
  assert.deepEqual(await read(), original)

  await recordScimUserTombstone({ ...input, providerId: "another-test-directory", externalId: "different-user", email: "different@example.test" })
  assert.deepEqual(await read(), original)
})

test("repeat SCIM tombstone writes can fill either missing identifier", async () => {
  const missingExternalId = await tombstoneFixture({ externalId: null, email: known.email })
  await recordScimUserTombstone({ ...missingExternalId.input, externalId: known.externalId, email: null })
  assert.deepEqual(await missingExternalId.read(), { ...missingExternalId.original, ...known })

  const missingEmail = await tombstoneFixture({ externalId: known.externalId, email: null })
  await recordScimUserTombstone({ ...missingEmail.input, externalId: null, email: known.email })
  assert.deepEqual(await missingEmail.read(), { ...missingEmail.original, ...known })
})

test("SCIM tombstone writes normalize identifiers and can fill legacy blanks", async () => {
  const blank = { externalId: " \t", email: " \n" }
  const padded = { externalId: " Directory-User ", email: " MEMBER@EXAMPLE.TEST " }
  const normalized = { externalId: "Directory-User", email: known.email }
  const { input, original, read } = await tombstoneFixture(blank, { externalId: null, email: null })
  await recordScimUserTombstone({ ...input, ...blank })
  assert.deepEqual(await read(), original)

  const key = eq(ScimUserTombstoneTable.id, original.id)
  await db.update(ScimUserTombstoneTable).set({ externalId: "\t ", email: "" }).where(key)
  await recordScimUserTombstone({ ...input, ...padded })
  assert.deepEqual(await read(), { ...original, ...normalized })

  const newRow = await tombstoneFixture(padded, normalized)
  await recordScimUserTombstone({ ...newRow.input, externalId: " ", email: "\t" })
  assert.deepEqual(await newRow.read(), newRow.original)
})

test("SCIM offboarding uses nonblank account identifiers when the identity has blanks", async () => {
  const provider = testProvider(createDenTypeId("organization"))
  const userId = createDenTypeId("user")
  const membershipId = createDenTypeId("member")
  await db.insert(AuthUserTable).values({ id: userId, name: "Fixture User", email: "Fallback@Example.Test" })
  await db.insert(MemberTable).values({ id: membershipId, organizationId: createDenTypeId("organization"), userId })
  await db.insert(AuthAccountTable).values({ id: createDenTypeId("account"), userId, providerId: provider.providerId, accountId: " Directory-User " })
  await db.insert(ExternalIdentityTable).values({ id: createDenTypeId("externalIdentity"), organizationId: provider.organizationId, userId, source: "scim", scimProviderId: provider.providerId, externalId: "\t", email: " " })

  assert.deepEqual(await deleteScimProvisionedAccessForProvider({ provider, userId }), { ok: true, userDeleted: false })
  const [tombstone] = await db.$primary.select().from(ScimUserTombstoneTable).where(eq(ScimUserTombstoneTable.deprovisionedUserId, userId))
  assert.equal(tombstone?.organizationId, provider.organizationId)
  assert.equal(tombstone?.externalId, "Directory-User")
  assert.equal(tombstone?.email, "fallback@example.test")
  const [otherMembership] = await db.$primary.select().from(MemberTable).where(eq(MemberTable.id, membershipId))
  assert.equal(otherMembership?.userId, userId)
  assert.equal(otherMembership?.removedAt, null)
})

test("SCIM offboarding returns success without writes when only a tombstone remains", async (t) => {
  const { input, original, read } = await tombstoneFixture(known)
  const provider = testProvider(input.organizationId)
  const queries = t.mock.method(dbQueryCounter, "logQuery")

  assert.deepEqual(await deleteScimProvisionedAccessForProvider({ provider, userId: input.userId }), { ok: true, userDeleted: false })
  assert.deepEqual(await deleteScimProvisionedAccessForProvider({ provider: { ...provider, organizationId: createDenTypeId("organization") }, userId: input.userId }), {
    ok: false, status: 404, body: { detail: "User not found" },
  })
  assert.ok(queries.mock.callCount() > 0)
  for (const { arguments: [query] } of queries.mock.calls) assert.match(query, /^select\b/i)
  assert.deepEqual(await read(), original)
})
