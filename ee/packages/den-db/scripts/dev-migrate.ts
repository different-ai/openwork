import path from "node:path"
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import mysql, { type ResultSetHeader } from "mysql2/promise"
import { parseMySqlConnectionConfig } from "../src/mysql-config.ts"
import { ensureSchemaRepairs, preflightSupplementaryTextRepair, type Executor, type SupplementaryTextRepairOptions } from "../src/schema-repairs.ts"
import { supplementaryTextRepairOptionsFromEnv } from "./supplementary-text-options.ts"
import { ensureFreshDatabaseUsesUtf8mb4, readDatabaseCharacterDefaults } from "./fresh-database-charset.ts"
import {
  MigrationSafetyError, foundationSql, historyPrefix, inspectSchema, journalTable,
  loadMigrationPlan, physicalSchemaShape, planAuthLookupIndexRepairs, preflightRepairs, recognizeBaseline, record, recordedSchemaLayout, recovery,
  schemaDifferences, snapshotShape, stateTable, type MigrationPlan, type PhysicalSchemaLayout,
} from "./migration-baseline.ts"

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

export function localConnectionConfig(databaseUrl: string) {
  let config: ReturnType<typeof parseMySqlConnectionConfig>
  try {
    if (new URL(databaseUrl).protocol !== "mysql:") throw new Error()
    config = parseMySqlConnectionConfig(databaseUrl)
  } catch {
    throw new MigrationSafetyError("Set DATABASE_URL to a valid local MySQL database URL (value withheld).")
  }
  if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(config.host)) {
    throw new MigrationSafetyError("Local startup migrations require a loopback DATABASE_URL. Remote databases need a separately reviewed migration procedure.")
  }
  if (config.host === "[::1]") config.host = "::1"
  return config
}

export function matrixPreflightQueries(plan: MigrationPlan, completeSchema = true) {
  const migration = plan.find((entry) => entry.tag === "0097_gateway_access_matrix")
  if (!migration) throw new MigrationSafetyError("Missing 0097 preflight")
  const sourceHash = createHash("sha256").update(migration.sql.join("--> statement-breakpoint")).digest("hex")
  if (sourceHash !== "96e872e1fdf004ff4cdf66715a589a442dff80170f2b47e70204b38a2fd09470") {
    throw new MigrationSafetyError("0097 source changed; review local startup integration before execution.")
  }
  const snapshot = plan.find((entry) => entry.tag === (completeSchema
    ? "0096_inference_accounting_observations" : "0095_inference_gateway_providers"))?.snapshot
  if (!snapshot) throw new MigrationSafetyError("Missing 0097 prerequisite snapshot")
  return [
    "inference_providers", "inference_provider_models", "inference_provider_credentials",
    "inference_provider_access", "inference_provider_oauth_states",
    "inference_request_logs", "inference_usage_rollups", "inference_rollup_lock",
  ].filter((table) => {
    if (snapshot.tables[table]) return true
    if (!completeSchema && table === "inference_rollup_lock") return false
    throw new MigrationSafetyError(`Missing 0097 prerequisite table ${table}`)
  }).map((table) => ({ name: table, sql: `SELECT 1 FROM \`${table}\` LIMIT 1` }))
}

export async function preflightMatrix(executor: Executor, plan: MigrationPlan, completeSchema = true) {
  for (const query of matrixPreflightQueries(plan, completeSchema)) {
    const rows = await executor.query(query.sql)
    if (rows.length) throw new MigrationSafetyError(`Preflight rejected nonempty ${query.name}; consolidated 0097 requires empty source tables. ${recovery}`)
  }
}

export async function migrateLocalDatabase(executor: Executor, plan: MigrationPlan, checkOnly = false, supplementaryTextOptions: SupplementaryTextRepairOptions = {}) {
  const server = (await executor.query("SELECT VERSION() AS version, @@SESSION.sql_mode AS mode, DATABASE() AS db"))[0]
  const version = String(server?.version).match(/^(\d+)\.(\d+)\.(\d+)/)
  if (!version || /mariadb|tidb/i.test(String(server?.version)) || Number(version[1]) < 8
    || (Number(version[1]) === 8 && Number(version[2]) === 0 && Number(version[3]) < 16)
    || !/STRICT_(?:TRANS|ALL)_TABLES/.test(String(server?.mode))) {
    throw new MigrationSafetyError("Local migrations require MySQL 8.0.16+ with strict SQL mode and enforced CHECK constraints.")
  }
  if (typeof server?.db !== "string" || !server.db) throw new MigrationSafetyError("No database selected")
  const lock = `ow-dev:${createHash("sha256").update(server.db.toLowerCase()).digest("hex").slice(0, 56)}`
  if (Number((await executor.query("SELECT GET_LOCK(?, 0) AS acquired", [lock]))[0]?.acquired) !== 1) {
    throw new MigrationSafetyError("Another local migration runner holds this database's lock. Wait for it to finish; do not start a second schema tool.")
  }
  try {
    const otherSessions = await executor.query("SELECT 1 FROM information_schema.PROCESSLIST WHERE DB=DATABASE() AND ID<>CONNECTION_ID() LIMIT 1")
    if (otherSessions.length) {
      if (!checkOnly) throw new MigrationSafetyError("Other connections are using this local database. Stop the old services, OAuth callbacks and workers before the migration cutover; no database changes made.")
      console.log("[den-db] Active connections detected: inspecting only. Stop services before applying migrations; startup will recheck compatibility.")
    }
    const { shape, tables } = await inspectSchema(executor)
    if (tables.includes(stateTable) && (await executor.query(`SELECT 1 FROM \`${stateTable}\` LIMIT 1`)).length) {
      throw new MigrationSafetyError(`A prior local migration/repair was interrupted. MySQL DDL cannot be rolled back or blindly retried. ${recovery}`)
    }
    const receipts = tables.includes(journalTable)
      ? await executor.query(`SELECT hash, created_at FROM \`${journalTable}\` ORDER BY id`) : []
    let applied = historyPrefix(plan, receipts)
    const empty = shape.size === 0
    const baseline = !empty && applied === 0
    const lookupRepairs = baseline ? planAuthLookupIndexRepairs(plan, shape) : []
    if (baseline) {
      const plannedShape = new Map(shape)
      for (const repair of lookupRepairs) plannedShape.set(repair.key, repair.definition)
      applied = recognizeBaseline(plan, plannedShape)
    }
    let physicalLayout: PhysicalSchemaLayout = "historical-replay"
    if (!empty && !baseline) {
      physicalLayout = recordedSchemaLayout(plan, applied, shape)
      const differences = schemaDifferences(physicalSchemaShape(plan, applied, physicalLayout), shape)
      if (differences.length) throw new MigrationSafetyError(`Schema differs from its recorded migration (${differences.slice(0, 8).join(", ")}). ${recovery}`)
    }
    if (empty && applied) throw new MigrationSafetyError(`Migration receipts exist but the application schema is empty. ${recovery}`)
    const needsFreshCharset = empty && (await readDatabaseCharacterDefaults(executor)).charset !== "utf8mb4"
    if (empty && (needsFreshCharset || supplementaryTextOptions.decodeFoldedRows === true) && supplementaryTextOptions.writersStopped !== true) {
      throw new MigrationSafetyError("An empty database with a legacy charset or a requested folded rewrite requires stopped writers. Fence writers and set DEN_DB_UTF8MB4_WRITERS_STOPPED=1 before retrying; no schema or migration state was written.")
    }
    if (!empty) await preflightSupplementaryTextRepair(executor, supplementaryTextOptions)
    await preflightRepairs(executor, shape)
    const pending = plan.slice(applied)
    matrixPreflightQueries(plan)
    if (pending.some((entry) => entry.tag === "0097_gateway_access_matrix") && shape.has("table:inference_providers")) {
      await preflightMatrix(executor, plan, plan[applied - 1].tag.startsWith("0096_"))
      console.log("[den-db] 0097 read-only empty-source guards passed against the verified baseline")
    }
    const seed = empty ? await foundationSql(plan) : []
    for (const repair of lookupRepairs) console.log(`[den-db] Planned additive auth lookup index: ${repair.key.slice("index:".length)}`)
    if (lookupRepairs.length) console.log("[den-db] Schema will match 0096 only after the planned indexes; apply must reverify before recording any baseline receipts")
    console.log(`[den-db] ${empty ? "Empty database: replay from foundation" : baseline ? `Recognized schema: baseline through ${plan[applied - 1].tag} only` : `Verified ${applied} migration receipts`}; ${pending.length} migrations pending`)
    if (checkOnly) { console.log("[den-db] Read-only preflight complete; no schema, data or journal changes"); return }
    if (needsFreshCharset) await ensureFreshDatabaseUsesUtf8mb4(executor)

    await executor.query(`CREATE TABLE IF NOT EXISTS \`${stateTable}\` (id int PRIMARY KEY, step varchar(255) NOT NULL) ENGINE=InnoDB`)
    await executor.query(`INSERT INTO \`${stateTable}\` (id, step) VALUES (1, 'initialize')`)
    if (lookupRepairs.length) {
      await executor.query(`UPDATE \`${stateTable}\` SET step='auth-lookup-indexes' WHERE id=1`)
      for (const repair of lookupRepairs) await executor.query(repair.sql)
      const snapshot = plan[applied - 1].snapshot
      if (!snapshot) throw new MigrationSafetyError("Missing pre-baseline snapshot")
      const differences = schemaDifferences(snapshotShape(snapshot), (await inspectSchema(executor)).shape)
      if (differences.length) throw new MigrationSafetyError(`Auth lookup index reconciliation did not reach exact 0096 (${differences.slice(0, 8).join(", ")}); no baseline receipts recorded. ${recovery}`)
      console.log("[den-db] Auth lookup indexes reconciled; exact 0096 schema verified before baselining")
    }
    await executor.query(`CREATE TABLE IF NOT EXISTS \`${journalTable}\` (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint) ENGINE=InnoDB`)
    if (baseline) {
      await executor.query("START TRANSACTION")
      try {
        for (const entry of plan.slice(0, applied)) await executor.query(`INSERT INTO \`${journalTable}\` (hash, created_at) VALUES (?, ?)`, [entry.hash, entry.folderMillis])
        await executor.query("COMMIT")
      } catch (error) { await executor.query("ROLLBACK"); throw error }
    }
    for (const statement of seed) await executor.query(statement)
    for (const entry of pending) {
      await executor.query(`UPDATE \`${stateTable}\` SET step=? WHERE id=1`, [entry.tag])
      if (entry.tag === "0097_gateway_access_matrix") await preflightMatrix(executor, plan)
      console.log(`[den-db] Applying ${entry.tag}`)
      for (const statement of entry.sql) if (statement.trim()) await executor.query(statement)
      await executor.query(`INSERT INTO \`${journalTable}\` (hash, created_at) VALUES (?, ?)`, [entry.hash, entry.folderMillis])
    }
    await executor.query(`UPDATE \`${stateTable}\` SET step='schema-repairs' WHERE id=1`)
    await ensureSchemaRepairs(executor, supplementaryTextOptions)
    const finalShape = (await inspectSchema(executor)).shape
    const differences = schemaDifferences(physicalSchemaShape(plan, plan.length, physicalLayout), finalShape)
    if (differences.length) throw new MigrationSafetyError(`Replay schema differs from the final snapshot (${differences.slice(0, 8).join(", ")}). ${recovery}`)
    const recorded = historyPrefix(plan, await executor.query(`SELECT hash, created_at FROM \`${journalTable}\` ORDER BY id`))
    if (recorded !== plan.length) throw new MigrationSafetyError(`Final migration receipts are incomplete. ${recovery}`)
    await executor.query(`DELETE FROM \`${stateTable}\` WHERE id=1`)
    console.log("[den-db] Migrations and schema repairs complete; services may start")
  } finally {
    await executor.query("SELECT RELEASE_LOCK(?)", [lock])
  }
}

async function main() {
  const args = process.argv.slice(2)
  if (args.some((arg) => !["--check", "--check-artifacts"].includes(arg))) throw new MigrationSafetyError("Supported options: --check (read-only database preflight), --check-artifacts (offline only)")
  const plan = loadMigrationPlan(path.join(packageDir, "drizzle"))
  if (args.includes("--check-artifacts")) {
    matrixPreflightQueries(plan)
    const seed = await foundationSql(plan)
    console.log(`[den-db] Validated ${plan.length} ordered migration files and ${seed.length} foundation statements (offline)`)
    return
  }
  const config = localConnectionConfig(process.env.DATABASE_URL ?? "")
  const connection = await mysql.createConnection({ ...config, multipleStatements: true })
  try {
    await migrateLocalDatabase({ query: async (sql, args = []) => {
      const [rows] = await connection.query(sql, args)
      const result: unknown = rows
      return Array.isArray(result) ? result.filter(record) : []
    }, executeUpdate: async (sql, args) => {
      const [result] = await connection.execute<ResultSetHeader>(sql, args)
      return result.affectedRows
    } }, plan, args.includes("--check"), supplementaryTextRepairOptionsFromEnv())
  } finally { await connection.end() }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    const code = record(error) && typeof error.code === "string" && /^[A-Z0-9_]+$/.test(error.code) ? ` (${error.code})` : ""
    console.error(`[den-db] ${error instanceof MigrationSafetyError ? error.message : `Migration failed${code}; database error details withheld. ${recovery}`}`)
    process.exitCode = 1
  })
}
