import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { ScimUserTombstoneTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen } from "./harness.js"

const den = await bootDen()
after(() => den.close())
await import("../../src/auth.js").then(({ auth }) => auth.$context)
const { db } = await import("../../src/db.js")
const { recordScimUserTombstone } = await import("../../src/scim-deprovisioning.js")

async function tombstoneFixture(identifiers: { externalId: string | null; email: string | null }) {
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
  assert.equal(original.externalId, input.externalId)
  assert.equal(original.email, input.email)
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
