import { readFileSync } from "node:fs"
import path from "node:path"
import { readMigrationFiles } from "drizzle-orm/migrator"
import { classifyAdditiveDdl, columnMismatch, indexMatches, quoteIdentifier, type AdditiveDdl, type IndexDefinition } from "./resumable-ddl.js"
import type { Executor } from "./schema-repairs.js"

const ledger = "`__drizzle_migrations`"
type Log = (message: string) => void
type MigrationOptions = { advisoryLock?: boolean; log?: Log }

function loadMigrations(folder: string) {
  const journal: unknown = JSON.parse(readFileSync(path.join(folder, "meta/_journal.json"), "utf8"))
  const invalidJournal = () => new Error("[den-db] Invalid or unordered MySQL migration journal")
  if (!journal || typeof journal !== "object" || !("dialect" in journal) || journal.dialect !== "mysql"
    || !("entries" in journal) || !Array.isArray(journal.entries) || !journal.entries.length) throw invalidJournal()
  const entries: unknown[] = journal.entries
  let previous = 0
  const tags = entries.map((entry) => {
    if (!entry || typeof entry !== "object" || !("tag" in entry) || typeof entry.tag !== "string" || !/^\d{4}_[a-z0-9_]+$/.test(entry.tag)
      || !("when" in entry) || typeof entry.when !== "number" || !Number.isSafeInteger(entry.when) || entry.when <= previous) throw invalidJournal()
    previous = entry.when
    return entry.tag
  })
  return readMigrationFiles({ migrationsFolder: folder }).map((migration, i) => ({ ...migration, tag: tags[i] }))
}

function tablesFor(executor: Executor, table: string) {
  return executor.query(`SELECT TABLE_NAME AS name, TABLE_TYPE AS kind, ENGINE AS engine, TABLE_COLLATION AS collation
    FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`, [table])
}

function columnsFor(executor: Executor, table: string) {
  return executor.query(`SELECT COLUMN_NAME AS name, DATA_TYPE AS data_type, COLUMN_TYPE AS column_type, COLLATION_NAME AS collation,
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

async function decide(executor: Executor, sql: string, position: number, ddls: (AdditiveDdl | undefined)[]): Promise<Decision> {
  const ddl = ddls[position]
  if (!ddl) return { sql, kind: "verbatim" }
  const plan = { sql, kind: ddl.kind, table: ddl.table }
  const mismatch = (object: string, reason: string): never => {
    throw new DefinitionMismatch(`existing ${object} definition mismatch: ${reason}; no receipt written for this migration`)
  }
  if (ddl.kind === "create-index" || ddl.kind === "add-unique-constraint") {
    const rows = await indexFor(executor, ddl.table, ddl.index)
    if (rows.length && !indexMatches(ddl.index, rows)) {
      mismatch(`index ${ddl.table}.${ddl.index.name}`, "expected exact uniqueness and ordered, visible full BTREE columns")
    }
    return { ...plan, index: ddl.index.name, sql: rows.length ? null : sql }
  }
  if (ddl.kind === "create-table") {
    const tables = await tablesFor(executor, ddl.table)
    if (!tables.length) return plan
    if (tables.length !== 1 || tables[0].name !== ddl.table || tables[0].kind !== "BASE TABLE" || tables[0].engine !== "InnoDB") {
      mismatch(`table ${ddl.table}`, "expected an InnoDB base table with that exact name")
    }
    const rows = await columnsFor(executor, ddl.table)
    for (const column of ddl.columns) {
      const row = findColumn(rows, column.name)
      const reason = row ? columnMismatch(column, row, tables[0].collation) : "missing column"
      if (reason) mismatch(`column ${ddl.table}.${column.name}`, reason)
    }
    for (const index of ddl.indexes) {
      const rows = await indexFor(executor, ddl.table, index)
      if (!indexMatches(index, rows)) mismatch(`inline index ${ddl.table}.${index.name}`, "missing or different uniqueness/key parts")
    }
    if (!ddl.ifNotExists) {
      const columns = new Set(ddl.columns.map(({ name }) => name))
      if (rows.some(({ name }) => typeof name !== "string" || !columns.has(name))) mismatch(`table ${ddl.table}`, "unexpected column name")
      const indexes = new Set(ddl.indexes.map(({ name }) => name))
      const actualIndexes = await executor.query(`SELECT DISTINCT INDEX_NAME AS name FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`, [ddl.table])
      for (const { name } of actualIndexes) {
        if (name === "PRIMARY" || (typeof name === "string" && indexes.has(name))) continue
        const laterIndexDeclaration = ddls.slice(position + 1).find((entry) =>
          (entry?.kind === "create-index" || entry?.kind === "add-unique-constraint") && entry.table === ddl.table && entry.index.name === name)
        if (laterIndexDeclaration?.kind !== "create-index" && laterIndexDeclaration?.kind !== "add-unique-constraint") {
          return mismatch(`table ${ddl.table}`, "unexpected index name")
        }
        const { index } = laterIndexDeclaration
        if (!indexMatches(index, await indexFor(executor, ddl.table, index))) {
          mismatch(`index ${ddl.table}.${index.name}`, "expected exact uniqueness and ordered, visible full BTREE columns")
        }
      }
    }
    return { ...plan, sql: null }
  }
  const rows = await columnsFor(executor, ddl.table)
  if (!ddl.adds.some(({ column }) => findColumn(rows, column.name))) return plan
  const [table] = await tablesFor(executor, ddl.table)
  const missing: string[] = []
  const verifiedColumns: string[] = []
  let outOfOrder = false
  for (const { column, sql: clause } of ddl.adds) {
    const row = findColumn(rows, column.name)
    if (!row) { missing.push(clause); continue }
    const reason = columnMismatch(column, row, table?.collation)
    if (reason) mismatch(`column ${ddl.table}.${column.name}`, reason)
    if (missing.length) outOfOrder = true
    verifiedColumns.push(column.name)
  }
  if (outOfOrder) mismatch(`columns of ${ddl.table}`, "mixed ADD has no matching prefix; appending would change column order")
  return { ...plan, verifiedColumns, sql: missing.length ? `ALTER TABLE ${quoteIdentifier(ddl.table)} ${missing.join(", ")};` : null }
}

const replayableDml = /^(?:\s|--(?=\s)[^\r\n]*|#[^\r\n]*|\/\*(?!\!)[\s\S]*?\*\/)*(?:INSERT\b|UPDATE\b|DELETE\b|REPLACE\b|WITH\b|\/\*!)/i

function findColumn(rows: Record<string, unknown>[], name: string) {
  return rows.find((row) => typeof row.name === "string" && row.name.toLowerCase() === name.toLowerCase())
}

function databaseFailure(error: unknown) {
  if (error instanceof Error && error.message.includes("direct DDL is disabled")) return "direct DDL is disabled"
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : "database query failed"
}

const migrationLock = "CONCAT('den-db-migrate:', LEFT(SHA2(DATABASE(), 256), 40))"

export async function withMigrationLock<T>(executor: Executor, options: MigrationOptions, body: () => Promise<T>): Promise<T> {
  if (!options.advisoryLock) return body()
  let acquired: unknown
  try {
    const [row] = await executor.query(`SELECT GET_LOCK(${migrationLock}, 0) AS acquired`)
    acquired = row?.acquired
  } catch (error) {
    throw new Error(`[den-db] Helm migration lock acquisition failed: ${databaseFailure(error)}`, { cause: error })
  }
  if (acquired === 0 || acquired === "0") throw new Error("[den-db] another Helm migration Job holds the database migration lock")
  if (Number(acquired) !== 1) throw new Error("[den-db] Helm migration lock unavailable")
  let failed = false
  try {
    return await body()
  } catch (error) {
    failed = true
    throw error
  } finally {
    try {
      const [row] = await executor.query(`SELECT RELEASE_LOCK(${migrationLock}) AS released`)
      if (Number(row?.released) !== 1) throw new Error("migration session no longer owns the lock")
    } catch (error) {
      const message = `[den-db] Helm migration lock release failed: ${databaseFailure(error)}`
      if (!failed) throw new Error(message, { cause: error })
      const log = options.log ?? console.error
      log(message)
    }
  }
}

/**
 * Call on ONE dedicated mysql2 connection, with no concurrent migration writers.
 * Helm takes the lock around bootstrap and strict prefix validation as well;
 * Cloud keeps its workflow-level concurrency and Drizzle timestamp eligibility.
 */
export function runResumableMigrations(executor: Executor, folder: string, options: MigrationOptions = {}) {
  return withMigrationLock(executor, options, () => runPendingMigrations(executor, folder, options.log ?? console.log))
}

async function runPendingMigrations(executor: Executor, folder: string, log: Log) {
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
      const ddls = migration.sql.map(classifyAdditiveDdl)
      let priorDml = false
      for (const [position, sql] of migration.sql.entries()) {
        if (priorDml) {
          step = `statement ${position + 1} preflight`
          const decision = await decide(executor, sql, position, ddls)
          if (decision.sql === null || decision.verifiedColumns?.length) {
            throw new DefinitionMismatch("partial migration has replayable DML before applied DDL; manual review required")
          }
        }
        priorDml ||= replayableDml.test(sql)
      }
      step = "begin"
      await executor.query("START TRANSACTION")
      for (const [position, sql] of migration.sql.entries()) {
        step = `statement ${position + 1}`
        kind = undefined
        const decision = await decide(executor, sql, position, ddls)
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
      try { await executor.query("ROLLBACK") } catch {}
      const reason = error instanceof DefinitionMismatch ? error.message : databaseFailure(error)
      throw new Error(`[den-db] ${migration.tag} ${step}${kind ? ` (${kind})` : ""}: ${reason}`, { cause: error })
    }
  }
}
