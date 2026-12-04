import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { readMigrationFiles } from "drizzle-orm/migrator"
import { historyPrefix } from "../scripts/migration-baseline.ts"
import { receiptMatchesMigration } from "../scripts/superseded-migrations.ts"
import { ensureManagedOpencodeConfigIndexes, type Executor } from "../src/schema-repairs.ts"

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
  await ensureManagedOpencodeConfigIndexes(executor)
})

const assignment = "managed_opencode_config_assignment"
const delivery = "managed_opencode_config_delivery"
const expectedIndex = {
  non_unique: 1, column_name: "config_id", sub_part: null,
  index_type: "BTREE", direction: "A", visible: "YES",
}
const assignmentDdl = "CREATE INDEX `managed_opencode_config_assignment_config` ON `managed_opencode_config_assignment` (`config_id`)"
const deliveryDdl = "CREATE INDEX `managed_opencode_config_delivery_config` ON `managed_opencode_config_delivery` (`config_id`)"

function indexExecutor(
  read: (table: string) => Record<string, unknown>[],
  create: (sql: string) => void = (sql) => assert.fail(`Unexpected DDL: ${sql}`),
): Executor {
  return {
    async query(sql, args) {
      if (sql.startsWith("CREATE INDEX ")) {
        assert.equal(args, undefined)
        create(sql)
        return []
      }
      const table = args?.[0]
      assert.ok(table === assignment || table === delivery)
      if (sql.includes("information_schema.TABLES")) {
        assert.deepEqual(args, [table])
        return [{ present: 1 }]
      }
      if (sql.includes("information_schema.COLUMNS")) {
        assert.deepEqual(args, [table, "config_id"])
        return [{ present: 1 }]
      }
      assert.match(sql, /information_schema\.STATISTICS/)
      assert.deepEqual(args, [table, `${table}_config`])
      return read(table)
    },
  }
}

test("0235 repair creates the exact config_id indexes when neither exists", async () => {
  const statements: string[] = []
  await ensureManagedOpencodeConfigIndexes(indexExecutor(() => [], (sql) => { statements.push(sql) }))
  assert.deepEqual(statements, [assignmentDdl, deliveryDdl])
})

const wrongDefinitions = {
  "unique index": [{ ...expectedIndex, non_unique: 0 }],
  "prefix index": [{ ...expectedIndex, sub_part: "16" }],
  "descending index": [{ ...expectedIndex, direction: "D" }],
  "invisible index": [{ ...expectedIndex, visible: "NO" }],
  "HASH index": [{ ...expectedIndex, index_type: "HASH" }],
  "wrong column": [{ ...expectedIndex, column_name: "scope_key" }],
  "composite index": [expectedIndex, { ...expectedIndex, column_name: "scope_key" }],
}
for (const [name, rows] of Object.entries(wrongDefinitions)) {
  test(`0235 repair rejects a same-name ${name}`, async () => {
    await assert.rejects(ensureManagedOpencodeConfigIndexes(indexExecutor(() => rows)), /Unexpected definition for index/)
  })
}

function racingIndexExecutor(rows: Record<string, unknown>[], error: Error) {
  const calls: string[] = []
  const executor = indexExecutor((table) => {
    calls.push(`read ${table}`)
    if (table === delivery) return [expectedIndex]
    return calls.includes(assignmentDdl) ? rows : []
  }, (sql) => {
    calls.push(sql)
    assert.equal(sql, assignmentDdl)
    throw error
  })
  return { calls, executor }
}

test("0235 repair accepts a concurrent CREATE only after rereading the matching index", async () => {
  const error = Object.assign(new Error("Duplicate key name"), { code: "ER_DUP_KEYNAME" })
  const { calls, executor } = racingIndexExecutor([expectedIndex], error)
  await ensureManagedOpencodeConfigIndexes(executor)
  assert.deepEqual(calls, [`read ${assignment}`, assignmentDdl, `read ${assignment}`, `read ${delivery}`])
})

test("0235 repair rejects a concurrent CREATE with the wrong definition", async () => {
  const error = Object.assign(new Error("Duplicate key name"), { errno: 1061 })
  const { calls, executor } = racingIndexExecutor(wrongDefinitions["wrong column"], error)
  await assert.rejects(ensureManagedOpencodeConfigIndexes(executor), /Unexpected definition for index/)
  assert.deepEqual(calls, [`read ${assignment}`, assignmentDdl, `read ${assignment}`])
})

test("0235 repair propagates the duplicate-key-name error if the reread finds no index", async () => {
  const error = Object.assign(new Error("Duplicate key name"), { errno: 1061 })
  const { calls, executor } = racingIndexExecutor([], error)
  await assert.rejects(ensureManagedOpencodeConfigIndexes(executor), (actual) => actual === error)
  assert.deepEqual(calls, [`read ${assignment}`, assignmentDdl, `read ${assignment}`])
})

test("0235 repair propagates unrelated DDL failures without rereading the index", async () => {
  const error = Object.assign(new Error("Duplicate entry"), { code: "ER_DUP_ENTRY", errno: 1062 })
  const { calls, executor } = racingIndexExecutor([expectedIndex], error)
  await assert.rejects(ensureManagedOpencodeConfigIndexes(executor), (actual) => actual === error)
  assert.deepEqual(calls, [`read ${assignment}`, assignmentDdl])
})
