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
  const access: McpAppStorageAccess = {
    ref: { organizationId: "org_a", appId: "app_a" },
    actor: { memberId: "m", name: "Member" }, storage: { collections: [{ name: "items", fields: [{ name: "title", type: "text" }] }] },
    limits: { maxRows: 100, maxBytes: 1000 }, backend: secondary.backend, legacyCelld: primary.backend,
    registry: {
      async read() { return binding },
      async claim(_, backend) { claims.push(backend); return binding ??= { backend, deletedAt: null } },
      async record() {},
    },
  }
  return { access, primary, secondary, claims, bind(backend: string) { binding = { backend, deletedAt: null } } }
}
const read = (access: McpAppStorageAccess) => readMcpAppStorage(access, { collection: "items" })
const write = (access: McpAppStorageAccess) => writeMcpAppStorage(access, { collection: "items", action: "insert", values: { title: "Item" } })

test("an absent binding is not a host probe; invalid inserts and non-creating operations do not evaluate placement", async () => {
  const w = world()
  assert.equal((await read(w.access)).total, 0)
  for (const args of [{ action: "delete", id: "gone" }, { action: "update", id: "gone", values: { title: "Edit" } }, { action: "insert", values: { missing: true } }]) {
    await assert.rejects(writeMcpAppStorage(w.access, { collection: "items", ...args }))
  }
  assert.deepEqual([w.primary.calls, w.secondary.calls, w.claims], [[], [], []])
})

test("first saves claim workerd and keep that binding across outages", async () => {
  const w = world()
  w.secondary.offline(true)
  await assert.rejects(write(w.access), { code: "storage_failed" })
  w.secondary.offline(false)
  await write(w.access)
  await read(w.access)
  assert.deepEqual(w.claims, ["workerd"])
  assert.deepEqual(w.primary.calls, [])
})

test("a winning legacy claim is honored, including when its host is unavailable", async () => {
  const w = world()
  const access = { ...w.access, registry: { ...w.access.registry, async claim() {
    w.bind("celld")
    return { backend: "celld", deletedAt: null }
  } } }
  await write(access)
  assert.deepEqual(w.primary.calls, ["write", "query"])
  for (const op of [read, write]) await assert.rejects(op({ ...access, legacyCelld: undefined }), { code: "storage_failed" })
  assert.deepEqual(w.secondary.calls, [])
})

test("a failed registry lookup does not create storage", async () => {
  const w = world()
  await assert.rejects(write({ ...w.access, registry: { ...w.access.registry, async read() { throw new Error("lookup failed") } } }), /lookup failed/u)
  assert.deepEqual([w.primary.calls, w.secondary.calls, w.claims], [[], [], []])
})
