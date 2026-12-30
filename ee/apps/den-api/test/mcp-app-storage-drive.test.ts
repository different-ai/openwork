import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import { test } from "node:test"
import { changeDatabase, queryDatabase, restoreDatabase } from "../src/drives/artifact-sqlite.js"
import { ArtifactRevisionConflict, MCP_APP_STORAGE_SCHEMA, type DriveDatabaseHead } from "../src/mcp-app-storage/backend.js"
import { createCelldStorageBackend } from "../src/mcp-app-storage/celld-backend.js"

const url = process.env.OPENWORK_ARTIFACT_STORAGE_CELLD_URL
const token = process.env.OPENWORK_ARTIFACT_STORAGE_CELLD_TOKEN
const id = (prefix: string) => prefix + "_" + randomBytes(13).toString("hex")
const row = (index: number) => ["notes", String(index), null, "member", "Zoë", "member", "Zoë", "today", "today", JSON.stringify({ index })]
const insert = (index: number) => ({ sql: "INSERT INTO artifact_rows VALUES (?,?,?,?,?,?,?,?,?,?)", params: row(index) })
const count = { sql: "SELECT count(*) AS n FROM artifact_rows" }

test("SQLite changes are isolated until publication and invalid input cannot become an empty database", async () => {
  const blank = await changeDatabase(null, [])
  const first = await changeDatabase(blank, [insert(1)])
  await assert.rejects(changeDatabase(first, [insert(2), insert(1)]))
  assert.deepEqual(await queryDatabase(blank.bytes, blank.head, count), { rows: [{ n: 0 }] })
  assert.deepEqual(await queryDatabase(first.bytes, first.head, count), { rows: [{ n: 1 }] })
  await assert.rejects(changeDatabase({ head: first.head, bytes: blank.bytes }, [insert(2)]))
  await assert.rejects(changeDatabase({ head: first.head, bytes: new Uint8Array([1, 2]) }, []))
})

test("workerd exposes only complete Drive generations across partial imports, retries and cell loss", {
  skip: !url || !token ? "Run the workerd contract to exercise the cell" : false,
}, async t => {
  const backend = createCelldStorageBackend({ url: url!, token: token!, schema: MCP_APP_STORAGE_SCHEMA, kind: "workerd" })
  const drive = backend.drive!
  const ref = { organizationId: id("org"), appId: id("cob") }
  t.after(() => backend.delete(ref))
  const app = new TextEncoder().encode(JSON.stringify({ app: { html: "雪".repeat(370_000) } }))
  const digest = createHash("sha256").update(app).digest("hex")
  const cache = backend.driveApp!
  assert.equal(await cache(ref, digest), null)
  await assert.rejects(cache(ref, digest, new Uint8Array([0])))
  await cache(ref, digest, app)
  assert.deepEqual(await cache(ref, digest), app)
  assert.equal(await cache(ref, "b".repeat(64)), null)
  assert.equal(await cache({ ...ref, appId: id("cob") }, digest), null)
  const query = (head: DriveDatabaseHead) => drive(ref, { action: "query", head, statement: count })
  const empty = await changeDatabase(null, [])
  assert.equal(await query(empty.head), null)
  await restoreDatabase(drive, ref, empty.head, empty.bytes)
  assert.deepEqual(await query(empty.head), { rows: [{ n: 0 }] })
  const next = await changeDatabase(empty, [insert(1), insert(2)])
  const page = (offset: number, index: number) => drive(ref, { action: "restore", head: next.head, rows: [row(index)], offset })
  await assert.rejects(page(1, 2))
  await page(0, 1)
  assert.equal(await query(next.head), null)
  assert.deepEqual(await query(empty.head), { rows: [{ n: 0 }] })
  await assert.rejects(backend.write(ref, [insert(3)]))
  await page(0, 1)
  await page(1, 2)
  await page(1, 2)
  assert.deepEqual(await query(next.head), { rows: [{ n: 2 }] })
  await assert.rejects(restoreDatabase(drive, ref, empty.head, empty.bytes), ArtifactRevisionConflict)
  await assert.rejects(query({ ...next.head, sha256: "f".repeat(64) }))
  const third = await changeDatabase(next, [insert(3)])
  await drive(ref, { action: "advance", head: third.head, previous: next.head, statements: [insert(3)] })
  assert.deepEqual(await query(third.head), { rows: [{ n: 3 }] })
  const fourth = await changeDatabase(third, [insert(4)])
  const restorePage = (offset: number, ...indexes: number[]) => drive(ref, {
    action: "restore", head: fourth.head, offset, rows: indexes.map(row),
  })
  await restorePage(0, 1)
  await restorePage(1, 2)
  await restorePage(0, 1)
  await restorePage(1, 2)
  await restorePage(1, 2)
  await assert.rejects(restorePage(3, 4))
  assert.equal(await query(fourth.head), null)
  assert.deepEqual(await query(third.head), { rows: [{ n: 3 }] })
  await restorePage(2, 3, 4)
  assert.deepEqual(await query(fourth.head), { rows: [{ n: 4 }] })
  await backend.delete(ref)
  assert.equal(await cache(ref, digest), null)
  assert.equal(await query(third.head), null)
  const large = await changeDatabase(third, Array.from({ length: 999 }, (_, i) => insert(4 + i)))
  let pages = 0
  await restoreDatabase((ref, request) => { pages++; return drive(ref, request) }, ref, large.head, large.bytes)
  assert.equal(pages, 3)
  assert.deepEqual(await query(large.head), { rows: [{ n: 1002 }] })
  const restored = await backend.query(ref, { sql: "SELECT created_by_name,owner FROM artifact_rows WHERE id='1002'" })
  assert.deepEqual(restored.rows, [{ created_by_name: "Zoë", owner: null }])
})
