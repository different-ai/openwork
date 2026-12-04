import { readFileSync } from "node:fs"
import path from "node:path"
import { readMigrationFiles } from "drizzle-orm/migrator"
import { classifyAdditiveDdl, columnMismatch, indexMatches, quoteIdentifier, type IndexDefinition } from "./resumable-ddl.js"
import type { Executor } from "./schema-repairs.js"

const ledger = "`__drizzle_migrations`"
type Log = (message: string) => void

function loadMigrations(folder: string) {
  const journal = JSON.parse(readFileSync(path.join(folder, "meta/_journal.json"), "utf8")) as {
    dialect: string
    entries: { tag: string; when: number }[]
  }
  if (journal.dialect !== "mysql" || !Array.isArray(journal.entries) || journal.entries.length === 0 || journal.entries.some((entry, i, entries) =>
    !/^\d{4}_[a-z0-9_]+$/.test(entry.tag) || !Number.isSafeInteger(entry.when) || entry.when <= (entries[i - 1]?.when ?? 0))) {
    throw new Error("[den-db] Invalid or unordered MySQL migration journal")
  }
  // Use the pinned ORM loader so the packet boundaries and receipt hashes cannot drift.
  return readMigrationFiles({ migrationsFolder: folder }).map((migration, i) => ({ ...migration, tag: journal.entries[i].tag }))
}

function columnsFor(executor: Executor, table: string) {
  return executor.query(`SELECT COLUMN_NAME AS name, DATA_TYPE AS data_type, COLUMN_TYPE AS column_type,
    IS_NULLABLE AS nullable, COLUMN_DEFAULT AS default_value, EXTRA AS extra, GENERATION_EXPRESSION AS \`generated\`
    FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`, [table])
}

function indexFor(executor: Executor, table: string, index: IndexDefinition) {
  return executor.query(`SELECT INDEX_NAME AS name, COLUMN_NAME AS column_name, SEQ_IN_INDEX AS position,
    NON_UNIQUE AS non_unique, SUB_PART AS prefix_length, COLLATION AS direction, INDEX_TYPE AS index_type, IS_VISIBLE AS visible
    FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?
    ORDER BY SEQ_IN_INDEX`, [table, index.name])
}

class DefinitionMismatch extends Error {}

type Decision = { sql: string | null; kind: string; table?: string; index?: string; verifiedColumns?: string[] }

async function decide(executor: Executor, sql: string): Promise<Decision> {
  const ddl = classifyAdditiveDdl(sql)
  if (!ddl) return { sql, kind: "verbatim" }
  const plan = { sql, kind: ddl.kind, table: ddl.table }
  const mismatch = (object: string, reason: string): never => {
    throw new DefinitionMismatch(`existing ${object} definition mismatch: ${reason}; no receipt written for this migration`)
  }
  if (ddl.kind === "create-index") {
    const rows = await indexFor(executor, ddl.table, ddl.index)
    if (rows.length && !indexMatches(ddl.index, rows)) {
      mismatch(`index ${ddl.table}.${ddl.index.name}`, "expected exact uniqueness and ordered, visible full BTREE columns")
    }
    return { ...plan, index: ddl.index.name, sql: rows.length ? null : sql }
  }
  if (ddl.kind === "create-table") {
    const tables = await executor.query(`SELECT TABLE_NAME AS name, TABLE_TYPE AS kind, ENGINE AS engine
      FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`, [ddl.table])
    if (!tables.length) return plan
    if (tables.length !== 1 || tables[0].name !== ddl.table || tables[0].kind !== "BASE TABLE" || tables[0].engine !== "InnoDB") {
      mismatch(`table ${ddl.table}`, "expected an InnoDB base table with that exact name")
    }
    const rows = await columnsFor(executor, ddl.table)
    for (const column of ddl.columns) {
      const row = findColumn(rows, column.name)
      const reason = row ? columnMismatch(column, row) : "missing column"
      if (reason) mismatch(`column ${ddl.table}.${column.name}`, reason)
    }
    for (const index of ddl.indexes) {
      const rows = await indexFor(executor, ddl.table, index)
      if (!indexMatches(index, rows)) mismatch(`inline index ${ddl.table}.${index.name}`, "missing or different uniqueness/key parts")
    }
    return { ...plan, sql: null }
  }
  const rows = await columnsFor(executor, ddl.table)
  const missing: string[] = []
  const verifiedColumns: string[] = []
  let outOfOrder = false
  for (const { column, sql: clause } of ddl.adds) {
    const row = findColumn(rows, column.name)
    if (!row) { missing.push(clause); continue }
    const reason = columnMismatch(column, row)
    if (reason) mismatch(`column ${ddl.table}.${column.name}`, reason)
    if (missing.length) outOfOrder = true
    verifiedColumns.push(column.name)
  }
  // Independent ADDs append. Don't silently change their relative order by
  // appending an earlier missing clause after a later already-present one.
  if (outOfOrder) mismatch(`columns of ${ddl.table}`, "mixed ADD has no matching prefix; appending would change column order")
  if (missing.length === ddl.adds.length) return plan
  return { ...plan, verifiedColumns, sql: missing.length ? `ALTER TABLE ${quoteIdentifier(ddl.table)} ${missing.join(", ")};` : null }
}

function findColumn(rows: Record<string, unknown>[], name: string) {
  // MySQL resolves column names case-insensitively. Treat case-only drift as a
  // conflict, even if mixed ADD would otherwise execute only some clauses.
  return rows.find((row) => typeof row.name === "string" && row.name.toLowerCase() === name.toLowerCase())
}

function databaseFailure(error: unknown) {
  // Match the workflow's existing DDL-window retry sentinel without printing
  // raw SQL, connection settings or data included in driver error details.
  if (error instanceof Error && error.message.includes("direct DDL is disabled")) return "direct DDL is disabled"
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : "database query failed"
}

/**
 * Call on ONE dedicated mysql2 connection, with no concurrent migration writers.
 * Helm validates the strict receipt prefix before entering; Cloud keeps the
 * existing Drizzle timestamp eligibility rule for its separately baselined DB.
 */
export async function runResumableMigrations(executor: Executor, folder: string, log: Log = console.log) {
  const migrations = loadMigrations(folder)
  let latest: number | undefined
  try {
    await executor.query(`CREATE TABLE IF NOT EXISTS ${ledger} (id serial primary key, hash text not null, created_at bigint)`)
    const [last] = await executor.query(`SELECT id, hash, created_at FROM ${ledger} ORDER BY created_at DESC LIMIT 1`)
    if (last) {
      latest = Number(last.created_at)
      if (last.created_at === null || !Number.isSafeInteger(latest) || latest <= 0) throw new DefinitionMismatch("invalid migration receipt timestamp")
    }
  } catch (error) {
    throw new Error(`[den-db] migration ledger: ${error instanceof DefinitionMismatch ? error.message : databaseFailure(error)}`, { cause: error })
  }
  const pending = migrations.filter((migration) => latest === undefined || latest < migration.folderMillis)
  log(JSON.stringify({ component: "den-db-migrate", action: "plan", pending: pending.length }))
  for (const migration of pending) {
    const context = { component: "den-db-migrate", migration: migration.tag }
    let step = "begin"
    let kind: string | undefined
    try {
      // MySQL DDL implicitly commits; this only provides a transaction for
      // statements MySQL can keep together. Never claim rollback undoes DDL.
      await executor.query("START TRANSACTION")
      for (const [position, sql] of migration.sql.entries()) {
        step = `statement ${position + 1}`
        kind = undefined
        const decision = await decide(executor, sql)
        kind = decision.kind
        const { sql: statement, ...details } = decision
        if (statement !== null) await executor.query(statement)
        log(JSON.stringify({ ...context, statement: position + 1, ...details,
          action: statement === null ? "skipped-verified" : decision.verifiedColumns ? "executed-missing-adds" : "executed" }))
      }
      step = "receipt"
      kind = undefined
      await executor.query(`INSERT INTO ${ledger} (hash, created_at) VALUES (?, ?)`, [migration.hash, migration.folderMillis])
      await executor.query("COMMIT")
      log(JSON.stringify({ ...context, action: "receipt-committed", hash: migration.hash, created_at: migration.folderMillis }))
    } catch (error) {
      // Keep the primary diagnostic, including on a lost connection.
      try { await executor.query("ROLLBACK") } catch { /* connection closed by caller */ }
      const reason = error instanceof DefinitionMismatch ? error.message : databaseFailure(error)
      throw new Error(`[den-db] ${migration.tag} ${step}${kind ? ` (${kind})` : ""}: ${reason}`, { cause: error })
    }
  }
}
