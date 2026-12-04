import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { readMigrationFiles } from "drizzle-orm/migrator"
import { historyPrefix } from "../scripts/migration-baseline.ts"
import { receiptMatchesMigration } from "../scripts/superseded-migrations.ts"
import { ensureSchemaRepairs, type Executor } from "../src/schema-repairs.ts"

const when = 1796107266480
const oldHash = "b8143a47aa2b65fd21c1a49059b2c3fbd7fb9a5315b53883c7a15e7c29a17461"
const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) })

test("0235 accepts the v0.18.76 receipt only for its original journal entry", () => {
  const migration = migrations[234]
  const legacySql = readFileSync(new URL("fixtures/0235-v0.18.76.sql", import.meta.url))
  assert.equal(createHash("sha256").update(legacySql).digest("hex"), oldHash)
  assert.equal(migration.folderMillis, when)
  assert.notEqual(migration.hash, oldHash)
  assert.equal(receiptMatchesMigration(migration.hash, migration), true)
  assert.equal(receiptMatchesMigration(oldHash, migration), true)
  assert.equal(receiptMatchesMigration(oldHash, { ...migration, folderMillis: when + 1 }), false)
  assert.equal(receiptMatchesMigration("0".repeat(64), migration), false)
})

test("local receipt validation accepts the old 0235 hash but still checks the stored timestamp", () => {
  const plan = migrations.slice(0, 235).map((entry) => ({ ...entry, tag: "", snapshot: undefined }))
  const receipts = plan.map((entry) => ({ hash: entry.hash, created_at: entry.folderMillis }))
  receipts[234].hash = oldHash
  assert.equal(historyPrefix(plan, receipts), 235)
  receipts[234].created_at++
  assert.throws(() => historyPrefix(plan, receipts), /exact hash\/timestamp prefix at receipt 235/)
})

test("0235 repair skips a missing table or config_id column without issuing DDL", async () => {
  const executor: Executor = {
    async query(sql, args) {
      if (sql.includes("information_schema.TABLES")) {
        return args?.[0] === "managed_opencode_config_assignment" ? [{ present: 1 }] : []
      }
      assert.match(sql, /information_schema\.COLUMNS/)
      assert.deepEqual(args, ["managed_opencode_config_assignment", "config_id"])
      return []
    },
  }
  await ensureSchemaRepairs(executor)
})
