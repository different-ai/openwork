import assert from "node:assert/strict"
import { test } from "node:test"
import { McpAppStorageBackendError, type McpAppStorageBackend } from "../src/mcp-app-storage/backend.js"
import { readMcpAppStorage, writeMcpAppStorage, type McpAppStorageAccess, type McpAppStorageClaim } from "../src/mcp-app-storage/service.js"

function host(kind: "celld" | "workerd") {
  const calls: string[] = []
  let down = false
  const call = (operation: string) => {
    calls.push(operation)
    if (down) throw new McpAppStorageBackendError("offline")
  }
  const backend: McpAppStorageBackend = {
    kind,
    async query() { call("query"); return { rows: [] } },
    async write() { call("write"); return { changes: [1], sizeBytes: 100 } },
    async export() { call("export"); return null },
    async delete() { call("delete") },
  }
  return { backend, calls, offline(value: boolean) { down = value } }
}

function world() {
  const primary = host("celld"), secondary = host("workerd")
  const claims: string[] = []
  let binding: McpAppStorageClaim | null = null
  let eligible = false, checks = 0
  const access: McpAppStorageAccess = {
    ref: { organizationId: "org_a", appId: "app_a" },
    actor: { memberId: "m", name: "Member" }, storage: { collections: [{ name: "items", fields: [{ name: "title", type: "text" }] }] },
    limits: { maxRows: 100, maxBytes: 1000 }, backend: primary.backend, workerd: secondary.backend,
    async workerdEligible(ref) { assert.deepEqual(ref, access.ref); checks++; return eligible },
    registry: {
      async read() { return binding },
      async claim(_, backend) { claims.push(backend); return binding ??= { backend, deletedAt: null } },
      async record() {},
    },
  }
  return { access, primary, secondary, claims, checks: () => checks, enable(value: boolean) { eligible = value } }
}
const read = (access: McpAppStorageAccess) => readMcpAppStorage(access, { collection: "items" })
const write = (access: McpAppStorageAccess) => writeMcpAppStorage(access, { collection: "items", action: "insert", values: { title: "Item" } })

test("an absent binding is not a host probe; invalid inserts and non-creating operations do not evaluate placement", async () => {
  const w = world()
  assert.equal((await read(w.access)).total, 0)
  for (const args of [{ action: "delete", id: "gone" }, { action: "update", id: "gone", values: { title: "Edit" } }, { action: "insert", values: { missing: true } }]) {
    await assert.rejects(writeMcpAppStorage(w.access, { collection: "items", ...args }))
  }
  assert.deepEqual([w.primary.calls, w.secondary.calls, w.claims, w.checks()], [[], [], [], 0])
})

for (const enabled of [false, true]) {
  test(`first insert ${enabled ? "on" : "off"} pins later reads and writes regardless of subsequent eligibility`, async () => {
    const w = world()
    w.enable(enabled)
    await write(w.access)
    const [chosen, other] = enabled ? [w.secondary, w.primary] : [w.primary, w.secondary]
    w.enable(!enabled)
    await read(w.access)
    await write(w.access)
    chosen.offline(true)
    await assert.rejects(read(w.access), { code: "storage_failed" })
    await assert.rejects(write(w.access), { code: "storage_failed" })
    assert.deepEqual(w.claims, [chosen.backend.kind])
    assert.equal(w.checks(), 1)
    assert.deepEqual(chosen.calls, ["write", "query", "query", "write", "query", "query", "write"])
    assert.deepEqual(other.calls, [])
  })
}

test("missing workerd config is harmless for new claims but fails closed for existing bindings", async () => {
  const w = world()
  w.enable(true)
  await write({ ...w.access, workerd: undefined })
  assert.deepEqual(w.claims, ["celld"])
  assert.deepEqual(w.secondary.calls, [])
  const v = world()
  v.enable(true)
  v.secondary.offline(true)
  await assert.rejects(write(v.access), { code: "storage_failed" })
  v.enable(false)
  for (const operation of [read, write]) await assert.rejects(operation({ ...v.access, workerd: undefined }), { code: "storage_failed" })
  v.secondary.offline(false)
  await write(v.access)
  assert.deepEqual(v.secondary.calls, ["write", "write", "query"])
  assert.deepEqual(v.primary.calls, [])
  assert.deepEqual(v.claims, ["workerd"])
})

test("neither a failed registry read nor a failed eligibility lookup creates a database", async (t) => {
  const w = world()
  const fail = async (): Promise<never> => { throw new Error("read failed") }
  await assert.rejects(write({ ...w.access, registry: { ...w.access.registry, read: fail } }), /read failed/u)
  const log = t.mock.method(console, "error", () => {})
  await assert.rejects(write({ ...w.access, workerdEligible: fail }), { code: "storage_failed", message: "Saved data could not be reached. Try again in a moment." })
  assert.deepEqual(log.mock.calls.map((call) => call.arguments), [["mcp_app_storage_eligibility_failed", w.access.ref]])
  assert.deepEqual([w.primary.calls, w.secondary.calls, w.claims], [[], [], []])
})

test("two first inserts that chose opposite hosts send all requests to the winning claim", async () => {
  const w = world()
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const losing = write({ ...w.access, workerdEligible: async () => { entered.resolve(); await release.promise; return true } })
  await entered.promise
  try { await write(w.access) } finally { release.resolve() }
  await losing
  assert.deepEqual(w.claims, ["celld", "workerd"])
  assert.deepEqual(w.secondary.calls, [])
  assert.deepEqual(w.primary.calls, ["write", "query", "write", "query"])
})
