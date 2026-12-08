import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readdirSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { createCelldStorageBackend } from "../../den-api/src/mcp-app-storage/celld-backend.ts"

const [work, source, destination] = process.argv.slice(2)
const schema = { version: 1, statements: [
  "CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, label TEXT, score REAL)",
  "CREATE INDEX IF NOT EXISTS by_label ON items(label)",
] }
const backend = (url, next = schema) => createCelldStorageBackend({ url, token: process.env.ARTIFACT_STORAGE_TOKEN, schema: next })
const src = backend(source), dst = backend(destination)
const refs = [1, 2, 3].map((i) => ({ organizationId: `org_${String(i).padStart(26, "0")}`, appId: `cob_${String(i).padStart(26, "0")}` }))
const names = refs.map(({ organizationId, appId }) => `${organizationId}/${appId}`)
const count = 2500
for (const [i, ref] of refs.entries()) {
  const result = await src.write(ref, [{ sql: `WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM n WHERE i<?)
    INSERT INTO items SELECT i, CASE WHEN i%3<>0 THEN ? || i END, i*0.25 FROM n`, params: [count, `東京 · café ${i}/`] }])
  assert.deepEqual(result.changes, [count])
}
const exec = (...args) => execFileSync("pnpm", ["exec", ...args], { cwd: resolve(import.meta.dirname, ".."), encoding: "utf8" })
const output = exec("cell-host", "ids", "--script", "openwork-artifact-storage", "--class", "ArtifactDatabase", ...names)
const ids = output.trim().split("\n").map((line, i) => {
  const [id, name] = line.split("\t")
  assert.match(id, /^[a-f0-9]{64}$/)
  assert.equal(name, names[i])
  return id
})
assert.equal(new Set(ids).size, refs.length)
const all = join(work, "ids.txt"), one = join(work, "first.txt"), archive = join(work, "archive")
writeFileSync(all, ids.join("\n")); writeFileSync(one, ids[0])
const from = (url) => ["--from", url, "--from-token-env", "CELL_TRANSFER_TOKEN"]
const to = (url) => ["--to", url, "--to-token-env", "CELL_TRANSFER_TOKEN"]
const forward = [...from(source), ...to(destination), "--ids-file", all]
function transfer(...args) {
  const { failures, rows, cells, bytes } = JSON.parse(exec("cell-transfer", ...args, "--json"))
  assert.equal(failures, 0)
  console.log(`${args[0]}${args.includes("--dry-run") ? " (dry run)" : ""}: ${cells} cells, ${rows} rows, ${bytes} bytes`)
  return rows
}
const diskIds = () => readdirSync(join(work, "destination/do-storage"), { recursive: true })
  .map((path) => basename(path, ".sqlite")).filter((file) => /^[a-f0-9]{64}$/.test(file)).sort()
assert.deepEqual(diskIds(), [])
assert.equal(transfer("copy", ...forward, "--dry-run"), refs.length * count)
assert.deepEqual(diskIds(), [], "dry run must not create a destination database")
transfer("copy", ...forward)
assert.deepEqual(diskIds(), [...ids].sort())
transfer("verify", ...forward)

async function compare(ref, expectedCount) {
  const a = await src.export(ref), b = await dst.export(ref)
  assert.ok(a?.length)
  assert.deepEqual(b, a, "Den's rebuilt SQLite file must be byte-identical")
  let seen = 0
  for (let offset = 0; offset <= expectedCount; offset += 500) {
    const page = { sql: "SELECT * FROM items ORDER BY id LIMIT 500 OFFSET ?", params: [offset] }
    const left = await src.query(ref, page), right = await dst.query(ref, page)
    assert.deepEqual(right, left)
    seen += left.rows.length
  }
  assert.equal(seen, expectedCount)
}
for (const ref of refs) await compare(ref, count)
console.log("PASS: every page and all three Den SQLite exports match")
const ref = refs[0]
const warm = (url) => backend(url, { version: 9, statements: [] }).query(ref, { sql: "SELECT 1" })
const readUpgrade = (url, table) => backend(url, { version: 2, statements: [`CREATE TABLE IF NOT EXISTS ${table} (value TEXT)`] })
  .query(ref, { sql: `SELECT * FROM ${table}` })
await warm(destination)
transfer("copy", ...from(source), ...to(destination), "--ids-file", one, "--replace")
assert.deepEqual(await readUpgrade(destination, "after_copy"), { rows: [] })
assert.deepEqual((await dst.write(ref, [{ sql: "INSERT INTO items VALUES (?, 'after copy', NULL)", params: [count + 1] }])).changes, [1])
await warm(source)
const reverse = [...from(destination), ...to(source), "--ids-file", one]
transfer("copy", ...reverse, "--replace")
transfer("verify", ...reverse)
await compare(ref, count + 1)
assert.deepEqual(await readUpgrade(source, "after_return"), { rows: [] })
console.log("PASS: reverse replacement kept the new row and accepted the next schema version")

transfer("export", ...from(destination), "--ids-file", all, "--out", archive)
for (const ref of refs) {
  await dst.delete(ref)
  assert.equal(await dst.export(ref), null)
}
transfer("import", ...to(destination), "--in", archive)
transfer("verify", ...to(destination), "--in", archive)
assert.deepEqual(await dst.query(ref, { sql: "SELECT label FROM items WHERE id=?", params: [count + 1] }), { rows: [{ label: "after copy" }] })
console.log("PASS: delete, archive restore, digest verification and read after import")

// Exercise the same fenced transfer used by Den's background loop, including a failed
// cutover, a fresh source write, and a retry after a successful target write.
const { migrationHosts } = await import("../../den-api/src/mcp-app-storage/migration-hosts.ts")
const move = { organizationId: refs[0].organizationId, appId: `cob_${"7".repeat(26)}`, attempt: 1 }
const transferHosts = migrationHosts({ url: source, token: process.env.CELL_TRANSFER_TOKEN }, { url: destination, token: process.env.CELL_TRANSFER_TOKEN })
const insert = (db, label) => db.write(move, [{ sql: "INSERT INTO items(label,score) VALUES(?,0)", params: [label] }])
const labels = async db => (await db.query(move, { sql: "SELECT label FROM items ORDER BY id" })).rows.map(row => row.label)
await insert(src, "before")
await transferHosts.copy(move)
assert.deepEqual(await labels(src), ["before"])
await assert.rejects(insert(src, "late source write"))
await assert.rejects(insert(dst, "early target write"))
await transferHosts.release(move)
await insert(src, "after failed move")
const next = { ...move, attempt: 2 }
await transferHosts.copy(next)
await transferHosts.activate(next)
await insert(dst, "after cutover")
await transferHosts.activate(next)
assert.deepEqual(await labels(dst), ["before", "after failed move", "after cutover"])
await assert.rejects(insert(src, "stale route"))
console.log("Verified source reads, fenced writes, abort, resumed copy, activation and post-cutover write.")
