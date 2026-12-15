import assert from "node:assert/strict"
import { test } from "node:test"
import { hasDiagnosticsErrors } from "../src/diagnostics/attention.js"
import { createDatabaseCompatibilityReader, summarizeDatabaseCompatibility } from "../src/diagnostics/database-compatibility.js"

const mysql = {
  serverVersion: "8.4.7", sessionTimeZone: "+00:00", databaseCharset: "utf8mb4",
  databaseCollation: "utf8mb4_0900_ai_ci", connectionCharset: "utf8mb4", nonUtf8mb4ColumnCount: 0,
}

test("MySQL 8.4 with a UTC session and utf8mb4 is compatible", () => {
  assert.deepEqual(summarizeDatabaseCompatibility(mysql), {
    engine: "mysql", version: "8.4.7", sessionTimeZone: "+00:00", isUtc: true, databaseCharset: "utf8mb4",
    databaseCollation: "utf8mb4_0900_ai_ci", connectionCharset: "utf8mb4", nonUtf8mb4ColumnCount: 0,
    status: "ok", reasons: [],
  })
})

test("MariaDB compatibility prefix, regional time zone and legacy text count yield three warnings", () => {
  const report = summarizeDatabaseCompatibility({ ...mysql,
    serverVersion: "5.5.5-10.11.14-MariaDB-1", sessionTimeZone: "Europe/Paris", nonUtf8mb4ColumnCount: "2",
  })
  assert.equal(report.engine, "mariadb")
  assert.equal(report.version, "10.11.14")
  assert.equal(report.status, "warning")
  assert.equal(report.isUtc, false)
  assert.equal(report.nonUtf8mb4ColumnCount, 2)
  assert.deepEqual(report.reasons, ["non_mysql_engine", "non_utc_session_timezone", "non_utf8mb4_encoding"])
  assert.equal(hasDiagnosticsErrors(report.reasons.map((code) => ({
    code, severity: "warning", section: "installation", targetId: "database-compatibility", subject: "Database compatibility", count: null, detail: null,
  }))), false)
})

test("SYSTEM is not assumed to be UTC and unknown settings cannot be called compatible", () => {
  assert.equal(summarizeDatabaseCompatibility({ ...mysql, sessionTimeZone: "Etc/UTC" }).isUtc, true)
  const system = summarizeDatabaseCompatibility({ ...mysql, sessionTimeZone: "SYSTEM" })
  assert.equal(system.sessionTimeZone, "SYSTEM")
  assert.equal(system.isUtc, null)
  assert.equal(system.status, "unknown")
  assert.equal(summarizeDatabaseCompatibility({ ...mysql, connectionCharset: "latin1" }).status, "warning")
  assert.equal(summarizeDatabaseCompatibility({ ...mysql, serverVersion: "8.0.30-alternative" }).engine, "other")
  assert.equal(summarizeDatabaseCompatibility({ ...mysql, serverVersion: "8.0.44-0ubuntu0.24.04.1" }).engine, "mysql")
})

test("raw SQL values and extra row properties never reach the summary", () => {
  const report = summarizeDatabaseCompatibility({
    serverVersion: "8.4.7-private.invalid", sessionTimeZone: "Private/Label", databaseCharset: "secret",
    databaseCollation: "utf8mb4_private_ci", connectionCharset: "private", nonUtf8mb4ColumnCount: "99999999999999999999",
    schemaName: "private", tableName: "private", columnName: "private",
  })
  assert.equal(report.version, "8.4.7")
  assert.equal(report.engine, "other")
  for (const value of [report.sessionTimeZone, report.databaseCharset, report.databaseCollation, report.connectionCharset, report.nonUtf8mb4ColumnCount]) {
    assert.equal(value, null)
  }
  assert.doesNotMatch(JSON.stringify(report), /private|secret|schemaName|tableName|columnName/i)
})

test("a query error is unknown and repeated operator reads share a cached, aggregate-only query", async () => {
  let calls = 0
  let time = 0
  const read = createDatabaseCompatibilityReader(async (sql) => {
    calls++
    assert.match(sql, /SELECT COUNT\(\*\) FROM information_schema\.COLUMNS\s+WHERE TABLE_SCHEMA = DATABASE\(\)/)
    assert.match(sql, /DATA_TYPE IN \('char', 'varchar', 'tinytext', 'text', 'mediumtext', 'longtext'\)/)
    if (calls === 1) throw new Error("sensitive connection exception")
    return mysql
  }, { now: () => time })
  const results = await Promise.all([read(), read()])
  assert.equal(calls, 1)
  for (const result of results) assert.deepEqual(result, summarizeDatabaseCompatibility(null))
  assert.equal((await read()).status, "unknown")
  time += 30_001
  assert.equal((await read()).status, "ok")
  assert.equal(calls, 2)
})

test("deadline bounds a stalled driver and signals the leased connection to cancel", async () => {
  let signal: AbortSignal | undefined
  const read = createDatabaseCompatibilityReader((_sql, current) => {
    signal = current
    return new Promise(() => {})
  }, { timeoutMs: 5 })
  assert.equal((await read()).status, "unknown")
  assert.equal(signal?.aborted, true)
})
