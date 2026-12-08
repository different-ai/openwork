// Run against a fresh contract fixture, with cell transfer disabled.
import assert from "node:assert/strict"

const base = process.env.OPENWORK_ARTIFACT_STORAGE_CELLD_URL
const headers = { authorization: `Bearer ${process.env.OPENWORK_ARTIFACT_STORAGE_CELLD_TOKEN}` }
const database = `${base}/v1/databases/org_${"counts".padEnd(26, "0")}/cob_${"counts".padEnd(26, "0")}`
const schema = { version: 1, statements: [
  "CREATE TABLE entries (id INTEGER PRIMARY KEY, value TEXT)",
  "CREATE INDEX by_value ON entries(value)",
  "CREATE TABLE audit (id INTEGER)",
] }
const sql = [
  "INSERT INTO entries VALUES (1, 'a')",
  "UPDATE entries SET value='b' WHERE id=2",
  "DELETE FROM entries WHERE id=1",
  "INSERT INTO entries VALUES (1, 'a')",
  "INSERT OR REPLACE INTO entries VALUES (1, 'b')",
  "INSERT INTO entries VALUES (1, 'a') ON CONFLICT(id) DO UPDATE SET value=excluded.value",
  "CREATE TRIGGER record_insert AFTER INSERT ON entries BEGIN INSERT INTO audit VALUES(new.id); END",
  "INSERT INTO entries VALUES (2, 'c')",
  "INSERT INTO entries VALUES (3, 'd'), (4, 'e') RETURNING id",
  "SELECT * FROM entries",
  "CREATE TABLE other (id INTEGER)",
]
const response = await fetch(`${database}/write`, {
  method: "POST", headers, body: JSON.stringify({ schema, statements: sql.map((sql) => ({ sql })) }),
})
assert.equal(response.status, 200)
assert.deepEqual((await response.json()).changes, [1, 0, 1, 1, 1, 1, 0, 1, 2, 0, 0])
console.log("PASS: write counts exclude indexes and trigger effects; DDL and SELECT report zero")

for (const path of ["/cell-transfer/v1/health", "/cell-transfer/v1/cells/bad/import", "/cell-transfer/unknown"]) {
  const unauthenticated = await fetch(base + path)
  assert.equal(unauthenticated.status, 401)
  assert.deepEqual(await unauthenticated.json(), { error: "unauthorized", message: "A valid storage token is required." })
  const authenticated = await fetch(base + path, { headers })
  assert.equal(authenticated.status, 404)
  assert.deepEqual(await authenticated.json(), { error: "not_found", message: "Route not found." })
}
console.log("PASS: disabled transfer paths retain the storage router's responses")
