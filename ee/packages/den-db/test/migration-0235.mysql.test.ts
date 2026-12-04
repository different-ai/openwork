import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { generateMySQLDrizzleJson, generateMySQLMigration } from "drizzle-kit/api"
import mysql from "mysql2/promise"
import { localConnectionConfig } from "../scripts/dev-migrate.ts"
import { loadUpgradePlan } from "../scripts/migration-0097-compat.ts"
import { inspectSchema, journalTable, record } from "../scripts/migration-baseline.ts"
import { type Executor } from "../src/schema-repairs.ts"

const databaseUrl = process.env.OPENWORK_MIGRATION_TEST_MYSQL_URL
const run = promisify(execFile)
const assignment = "managed_opencode_config_assignment"
const delivery = "managed_opencode_config_delivery"
const managedTables = [assignment, delivery, "managed_opencode_config"]
const oldSql = readFileSync(new URL("fixtures/0235-v0.18.76.sql", import.meta.url), "utf8")
const oldHash = createHash("sha256").update(oldSql).digest("hex")
const oldStatements = oldSql.split("--> statement-breakpoint")
const bootstrap = fileURLToPath(new URL("../dist/scripts/bootstrap.js", import.meta.url))

function runBootstrap(url: string) {
  return run(process.execPath, [bootstrap], {
    env: {
      DATABASE_URL: url,
      OPENWORK_DEN_DB_ENV_PATH: "/dev/null",
      DEN_FEATURE_ADMINISTRATOR_RECOVERY: "false",
      DEN_DB_ENCRYPTION_KEY: "disposable-migration-test-key-1234567890",
    },
    timeout: 90_000,
  })
}

async function assertBootstrapCompletes(url: string) {
  const { stdout, stderr } = await runBootstrap(url)
  assert.match(stdout, /permission sets reconciled:/)
  assert.doesNotMatch(stderr, /permission reconciliation failed/)
  return stdout
}

async function configIndexes(executor: Executor) {
  return executor.query(
    `SELECT table_name AS tbl, index_name AS idx, non_unique AS non_unique, seq_in_index AS seq,
            column_name AS col, sub_part AS prefix, index_type AS type, collation AS direction, is_visible AS visible
     FROM information_schema.STATISTICS
     WHERE table_schema = DATABASE()
       AND ((table_name = ? AND index_name = ?) OR (table_name = ? AND index_name = ?))
     ORDER BY table_name, index_name, seq_in_index`,
    [assignment, `${assignment}_config`, delivery, `${delivery}_config`],
  )
}

function expectedIndexes(tables = [assignment, delivery]) {
  return tables.map((table) => ({
    tbl: table, idx: `${table}_config`, non_unique: 1, seq: 1, col: "config_id", prefix: null,
    type: "BTREE", direction: "A", visible: "YES",
  }))
}

async function managedShape(executor: Executor) {
  const { shape } = await inspectSchema(executor)
  return new Map([...shape].filter(([key]) => managedTables.includes(key.split(":")[1].split(".")[0])))
}

// Opt in to disposable loopback MySQL only; never use DATABASE_URL.
test("0235 retry through packaged bootstrap on disposable MySQL", { skip: !databaseUrl, timeout: 180_000 }, async (t) => {
  assert.ok(databaseUrl)
  const config = localConnectionConfig(databaseUrl)
  assert.match(config.database ?? "", /^exp_/)
  // Bootstrap reads the packaged SQL; an old dist copy can otherwise make this test pass against stale code.
  const sourceSql = new URL("../drizzle/0235_managed_opencode_config.sql", import.meta.url)
  const packagedSql = new URL("../dist/drizzle/0235_managed_opencode_config.sql", import.meta.url)
  assert.ok(
    existsSync(packagedSql) && readFileSync(packagedSql).equals(readFileSync(sourceSql)),
    "Packaged 0235 SQL is missing or differs from source; run pnpm --filter @openwork-ee/den-db build before this test.",
  )
  const { migrations, journal } = loadUpgradePlan(fileURLToPath(new URL("../dist/drizzle", import.meta.url)))
  const index0235 = journal.entries.findIndex((entry) => entry.tag === "0235_managed_opencode_config")
  assert.equal(journal.entries[index0235 - 1]?.tag, "0234_personal_agent_slack_channel")
  assert.equal(migrations[index0235]?.folderMillis, 1796107266480)
  assert.equal(oldStatements.length, 5)
  assert.notEqual(migrations[index0235].hash, oldHash)
  const expected = migrations.map((migration) => ({ hash: migration.hash, created_at: migration.folderMillis }))
  const previous = expected.slice(0, index0235)
  // Bootstrap of a clean v0.18.75 install uses the schema at 0234 and stamps this prefix.
  const snapshot = JSON.parse(readFileSync(new URL("../drizzle/meta/0234_snapshot.json", import.meta.url), "utf8"))
  const baselineSql = await generateMySQLMigration(await generateMySQLDrizzleJson({}), snapshot)
  const admin = await mysql.createConnection({ ...config, database: undefined })
  let sequence = 0

  async function database(body: (executor: Executor, url: string) => Promise<void>) {
    const name = `exp_0235_${process.pid}_${sequence++}`
    await admin.query(`CREATE DATABASE \`${name}\``)
    const url = new URL(databaseUrl!)
    url.pathname = `/${name}`
    try {
      const connection = await mysql.createConnection({ ...config, database: name })
      const executor: Executor = { async query(sql, args = []) {
        const [rows] = await connection.query(sql, args)
        return Array.isArray(rows) ? rows.filter(record) : []
      } }
      try { await body(executor, url.href) } finally { await connection.end() }
    } finally { await admin.query(`DROP DATABASE \`${name}\``) }
  }

  async function receipts(executor: Executor) {
    return (await executor.query(`SELECT id, hash, created_at FROM \`${journalTable}\` ORDER BY id`))
      .map((row) => ({ id: Number(row.id), hash: row.hash, created_at: Number(row.created_at) }))
  }

  async function assertReceipts(executor: Executor, entries = expected) {
    assert.deepEqual((await receipts(executor)).map(({ hash, created_at }) => ({ hash, created_at })), entries)
  }

  async function seed075(executor: Executor) {
    for (const statement of baselineSql) await executor.query(statement)
    await executor.query(`CREATE TABLE \`${journalTable}\` (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint)`)
    for (const entry of previous) {
      await executor.query(`INSERT INTO \`${journalTable}\` (hash, created_at) VALUES (?, ?)`, [entry.hash, entry.created_at])
    }
  }

  async function assertRerun(executor: Executor, url: string) {
    const before = await receipts(executor)
    const shape = await managedShape(executor)
    const log = await assertBootstrapCompletes(url)
    assert.doesNotMatch(log, /empty database detected|managed_opencode_config_\w+\.config_id index created/)
    assert.match(log, /0 changed, 0 rows added/)
    assert.deepEqual(await receipts(executor), before)
    assert.deepEqual(await managedShape(executor), shape)
  }

  try {
    const [server] = await admin.query<mysql.RowDataPacket[]>("SELECT VERSION() AS version, @@version_compile_os AS os, @@lower_case_table_names AS case_mode")
    assert.match(String(server[0]?.version), /^8\.(0\.(1[6-9]|[2-9]\d)|4\.)/)
    assert.equal(Number(server[0]?.case_mode), 0)
    t.diagnostic(`MySQL ${server[0]?.version}; ${server[0]?.os}; expected ledger tip: ${expected.length} receipts, ${expected.at(-1)?.created_at}`)

    let exportedShape: Awaited<ReturnType<typeof managedShape>> | undefined
    await t.test("fresh bootstrap installs the exported schema and reruns without changes", async () => database(async (executor, url) => {
      const log = await assertBootstrapCompletes(url)
      assert.match(log, /empty database detected; applying current schema snapshot/)
      await assertReceipts(executor)
      assert.deepEqual(await configIndexes(executor), expectedIndexes())
      exportedShape = await managedShape(executor)
      await assertRerun(executor, url)
    }))
    assert.ok(exportedShape)

    await t.test("uninterrupted v0.18.75 upgrade creates both indexes inline", async () => database(async (executor, url) => {
      await seed075(executor)
      await assertReceipts(executor, previous)
      const log = await assertBootstrapCompletes(url)
      assert.doesNotMatch(log, /managed_opencode_config_\w+\.config_id index created/)
      await assertReceipts(executor)
      assert.deepEqual(await configIndexes(executor), expectedIndexes())
      assert.deepEqual(await managedShape(executor), exportedShape)
      await assertRerun(executor, url)
    }))

    const partials = [
      { name: "first table only", statements: [0], tables: [] },
      { name: "all three tables, no indexes", statements: [0, 1, 2], tables: [] },
      { name: "assignment index only", statements: [0, 1, 2, 3], tables: [assignment] },
      { name: "delivery index only", statements: [0, 1, 2, 4], tables: [delivery] },
      { name: "both indexes present", statements: [0, 1, 2, 3, 4], tables: [assignment, delivery] },
    ]
    for (const partial of partials) {
      await t.test(`interrupted 0235 with ${partial.name} converges and reruns cleanly`, async () => database(async (executor, url) => {
        await seed075(executor)
        for (const index of partial.statements) await executor.query(oldStatements[index])
        const tableRows = await executor.query("SELECT table_name AS tbl FROM information_schema.TABLES WHERE table_schema = DATABASE() AND table_name IN (?, ?, ?)", managedTables)
        assert.deepEqual(new Set(tableRows.map((row) => row.tbl)), new Set(managedTables.slice(0, Math.min(3, partial.statements.length))))
        assert.deepEqual(await configIndexes(executor), expectedIndexes(partial.tables))
        await assertReceipts(executor, previous)
        await executor.query(`INSERT INTO \`${assignment}\` (id, organization_id, config_id, scope_key, created_by_member_id) VALUES ('fixture', 'fixture', 'existing-config', 'org', 'fixture')`)
        await assertBootstrapCompletes(url)
        await assertReceipts(executor)
        assert.deepEqual(await configIndexes(executor), expectedIndexes())
        assert.deepEqual(await managedShape(executor), exportedShape)
        await assertRerun(executor, url)
        assert.deepEqual(await executor.query(`SELECT config_id FROM \`${assignment}\` WHERE id='fixture'`), [{ config_id: "existing-config" }])
      }))
    }

    await t.test("wrong named indexes fail the repair even when all journal receipts exist", async () => database(async (executor, url) => {
      await seed075(executor)
      await executor.query(oldStatements[0])
      const index = `${assignment}_config`
      const error = /Unexpected definition for index managed_opencode_config_assignment\.managed_opencode_config_assignment_config; expected a visible non-unique BTREE index on \(config_id ASC\), without a prefix/
      const definitions = [
        { key: "(scope_key)" },
        { key: "(config_id)", unique: true },
        { key: "(config_id, scope_key)" },
        { key: "(config_id(16))" },
        { key: "(config_id DESC)" },
        { key: "(config_id) INVISIBLE" },
      ]
      for (const { key, unique } of definitions) {
        await executor.query(`CREATE ${unique ? "UNIQUE " : ""}INDEX \`${index}\` ON \`${assignment}\` ${key}`)
        const before = (await configIndexes(executor)).filter((row) => row.tbl === assignment)
        await assert.rejects(runBootstrap(url), error)
        await assertReceipts(executor) // Repairs run after the journal reaches the tip.
        assert.deepEqual(await configIndexes(executor), [...before, ...expectedIndexes([delivery])])
        await executor.query(`DROP INDEX \`${index}\` ON \`${assignment}\``)
      }
      await assertBootstrapCompletes(url)
      assert.deepEqual(await configIndexes(executor), expectedIndexes())
      await assertRerun(executor, url)
    }))

    await t.test("packaged bootstrap accepts the old receipt but refuses a bogus hash or timestamp", async () => database(async (executor, url) => {
      await seed075(executor)
      for (const statement of oldStatements) await executor.query(statement)
      const when = migrations[index0235].folderMillis
      await executor.query(`INSERT INTO \`${journalTable}\` (hash, created_at) VALUES (?, ?)`, [oldHash, when])
      await assertBootstrapCompletes(url)
      const compatible = expected.map((entry) => entry.created_at === when ? { ...entry, hash: oldHash } : entry)
      await assertReceipts(executor, compatible)
      assert.deepEqual(await managedShape(executor), exportedShape)
      await assertRerun(executor, url)

      const mismatch = /history is not an exact hash\/timestamp prefix at receipt 235/
      for (const [hash, timestamp] of [["0".repeat(64), when], [oldHash, when + 1]] as const) {
        await executor.query(`UPDATE \`${journalTable}\` SET hash = ?, created_at = ? WHERE created_at = ?`, [hash, timestamp, when])
        const before = await receipts(executor)
        await assert.rejects(runBootstrap(url), mismatch)
        assert.deepEqual(await receipts(executor), before)
        await executor.query(`UPDATE \`${journalTable}\` SET hash = ?, created_at = ? WHERE created_at = ?`, [oldHash, when, timestamp])
      }
      await assertReceipts(executor, compatible)
    }))
  } finally { await admin.end() }
})
