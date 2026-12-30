import assert from "node:assert/strict"
import { beforeEach, mock, test } from "node:test"
import { MemberTable, OrganizationExtensionsTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { shouldReadFromPrimary } from "../src/read-routing.js"

const actor = {
  organizationId: createDenTypeId("organization"),
  userId: createDenTypeId("user"),
  memberId: createDenTypeId("member"),
}
let role: string | null
let managed: boolean
let grant: unknown
let revisionReads: number
const primary = {
  select: () => ({
    from: (table: unknown) => ({ where: () => ({ limit: async () => {
      if (table === MemberTable) return role ? [{ role }] : []
      assert.equal(table, OrganizationExtensionsTable)
      revisionReads++
      return [{ revision: 7 }]
    } }) }),
  }),
}
const enabled = mock.fn(async (org: string, feature: string, options: unknown) => {
  assert.equal(org, actor.organizationId)
  assert.equal(feature, "openworkModules")
  assert.deepEqual(options, { userId: actor.userId, database: primary })
  if (grant instanceof Error) throw grant
  return grant
})
const manifest = { id: "example", version: "1", name: "Example", reason: "Example", actions: [], permissions: [] }
const write = mock.fn(async () => {})
const tx = {
  select: () => ({
    from: (table: unknown) => ({ where: () => ({ limit: () => ({ for: async () => {
      if (table === OrganizationTable) return [{ id: actor.organizationId }]
      if (table === MemberTable) return role ? [{ role }] : []
      assert.equal(table, OrganizationExtensionsTable)
      return [{ revision: 7, extensions: [manifest] }]
    } }) }) }),
  }),
  update: () => ({ set: () => ({ where: write }) }),
}
const transaction = (run: (db: typeof tx) => Promise<unknown>) => run(tx)
const lockFeatureForMutation = mock.fn(async (db: unknown, org: string, user: string, key: string) => {
  assert.equal(db, tx)
  assert.deepEqual([org, user, key], [actor.organizationId, actor.userId, "openworkModules"])
  if (grant instanceof Error) throw grant
  return grant
})
const permissions = mock.fn(async ({ database }: { database?: unknown }) => {
  if (database) assert.equal(database, tx)
  else assert.equal(shouldReadFromPrimary(), true)
  return new Set(managed ? ["agent_permissions.manage"] : [])
})

mock.module("@openwork-ee/den-db/organization-features", { exports: { lockFeatureForMutation } })
mock.module(new URL("../src/db.ts", import.meta.url), { exports: { db: { $primary: primary, transaction } } })
mock.module(new URL("../src/env.ts", import.meta.url), { exports: { env: { features: {} } } })
mock.module(new URL("../src/features.ts", import.meta.url), { exports: { organizationFeatureEnabled: enabled } })
mock.module(new URL("../src/permissions/resolve.ts", import.meta.url), { exports: { resolvePermissionsForMember: permissions } })
const { assertCurrent, change, moduleAccess } = await import("../src/modules/registry.js")

beforeEach(() => {
  role = "owner"
  grant = true
  managed = true
  revisionReads = 0
  enabled.mock.resetCalls()
  permissions.mock.resetCalls()
})

test("a previous grant never authorizes a read or execution after revocation or a lookup failure", async () => {
  await assertCurrent(actor, 7)
  await assert.rejects(assertCurrent(actor, 6), /revision_conflict/)
  for (grant of [false, undefined, "true"]) {
    assert.equal(await moduleAccess(actor), false)
    assert.equal(await moduleAccess(actor, "source"), false)
    await assert.rejects(assertCurrent(actor, 7), /forbidden/)
  }
  grant = new Error("unavailable")
  await assert.rejects(moduleAccess(actor), /unavailable/)
  await assert.rejects(assertCurrent(actor, 7), /unavailable/)
  assert.equal(revisionReads, 2)
})

test("discovery needs a live membership and source additionally needs both current role and management permission", async () => {
  assert.equal(await moduleAccess(actor, "source"), true)
  managed = false
  assert.equal(await moduleAccess(actor, "source"), false)
  assert.equal(await moduleAccess(actor), true)
  managed = true
  role = "member"
  assert.equal(await moduleAccess(actor, "source"), false)
  assert.equal(permissions.mock.callCount(), 2)
  role = null
  enabled.mock.resetCalls()
  assert.equal(await moduleAccess(actor), false)
  await assert.rejects(assertCurrent(actor, 7), /forbidden/)
  assert.equal(enabled.mock.callCount(), 0)
  assert.equal(revisionReads, 0)
})

test("publication and removal require a positive locked grant inside the write transaction", async () => {
  const update = { expectedRevision: 7, moduleId: manifest.id, manifest }
  const remove = { ...update, manifest: null }
  for (grant of [false, undefined, "true", new Error("unavailable")]) {
    await assert.rejects(change(actor, update), /feature_disabled|unavailable/)
    await assert.rejects(change(actor, remove), /feature_disabled|unavailable/)
  }
  assert.equal(write.mock.callCount(), 0)
  grant = true
  managed = false
  await assert.rejects(change(actor, update), /forbidden/)
  assert.equal(write.mock.callCount(), 0)
  managed = true
  assert.deepEqual(await change(actor, update), { revision: 8 })
  assert.deepEqual(await change(actor, remove), { revision: 8 })
  assert.equal(write.mock.callCount(), 2)
})
