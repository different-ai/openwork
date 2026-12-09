import assert from "node:assert/strict"
import { createCelldStorageBackend } from "../../den-api/src/mcp-app-storage/celld-backend.ts"

const [host, phase] = process.argv.slice(2)
const backend = createCelldStorageBackend({
  url: process.env.OPENWORK_ARTIFACT_STORAGE_CELLD_URL,
  token: process.env.OPENWORK_ARTIFACT_STORAGE_CELLD_TOKEN,
  schema: { version: 1, statements: ["CREATE TABLE IF NOT EXISTS probe (message TEXT NOT NULL)"] },
})
const ref = { organizationId: `org_${"0".repeat(26)}`, appId: `cob_${"0".repeat(26)}` }
const message = "durable across restart"
if (phase === "write") {
  assert.deepEqual((await backend.write(ref, [{ sql: "INSERT INTO probe VALUES (?)", params: [message] }])).changes, [1])
} else if (phase === "read") {
  assert.deepEqual(await backend.query(ref, { sql: "SELECT message FROM probe" }), { rows: [{ message }] })
  console.log(`PASS: ${host} dev preserved the acknowledged row across restart without --clean`)
} else throw new Error("pass write or read")
