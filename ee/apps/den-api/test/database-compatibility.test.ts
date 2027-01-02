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

for (const [banner, version] of [
  ["8.4.7", "8.4.7"],
  ["8.0.44-0ubuntu0.24.04.1", "8.0.44"],
  ["8.0.31-google", "8.0.31"],
  ["8.0.35-27", "8.0.35"],
  ["8.0.mysql_aurora.3.05.2", "3.05.2"],
  ["8.0.35-Vitess", "8.0.35"],
]) {
  test(`recognizes ${banner} as a MySQL build without copying its vendor banner`, () => {
    const result = summarizeDatabaseCompatibility({ ...mysql, serverVersion: banner })
    assert.deepEqual([result.engine, result.version, result.status, result.reasons], ["mysql", version, "ok", []])
  })
}

test("TiDB and unrecognized MySQL-compatible banners are not classified as MySQL", () => {
  const tidb = summarizeDatabaseCompatibility({ ...mysql, serverVersion: "5.7.25-TiDB-v7.5.1" })
  assert.deepEqual([tidb.engine, tidb.version, tidb.reasons], ["other", "7.5.1", ["non_mysql_engine"]])
  assert.equal(summarizeDatabaseCompatibility({ ...mysql, serverVersion: "8.0.30-alternative" }).engine, "other")
})

test("SYSTEM only reports effective UTC for recognized UTC settings", () => {
  assert.equal(summarizeDatabaseCompatibility({ ...mysql, sessionTimeZone: "Etc/UTC" }).isUtc, true)
  for (const systemTimeZone of ["UTC", "Etc/UTC", "+00:00", "GMT"]) {
    const report = summarizeDatabaseCompatibility({ ...mysql, sessionTimeZone: "SYSTEM", systemTimeZone })
    assert.deepEqual([report.sessionTimeZone, report.isUtc, report.status], ["UTC", true, "ok"])
  }
  for (const systemTimeZone of ["CST", undefined]) {
    const report = summarizeDatabaseCompatibility({ ...mysql, sessionTimeZone: "SYSTEM", systemTimeZone })
    assert.deepEqual([report.sessionTimeZone, report.isUtc, report.status], ["SYSTEM", null, "unknown"])
  }
  const invalid = summarizeDatabaseCompatibility({ ...mysql, sessionTimeZone: "Unlisted/Name", systemTimeZone: "UTC" })
  assert.deepEqual([invalid.sessionTimeZone, invalid.isUtc, invalid.status], [null, null, "unknown"])
})

test("collation is informational and locale variants do not turn a healthy database unknown", () => {
  for (const databaseCollation of ["utf8mb4_de_pb_0900_ai_ci", "utf8mb4_ja_0900_as_cs_ks", "latin1_german1_ci", "uca1400_spanish2_ai_ci"]) {
    const report = summarizeDatabaseCompatibility({ ...mysql, databaseCollation })
    assert.equal(report.databaseCollation, databaseCollation)
    assert.equal(report.status, "ok")
  }
  const invalid = summarizeDatabaseCompatibility({ ...mysql, databaseCollation: "utf8mb4_invalid.example/ci" })
  assert.equal(invalid.databaseCollation, null)
  assert.equal(invalid.status, "ok")
  assert.equal(summarizeDatabaseCompatibility({ ...mysql, connectionCharset: "latin1" }).status, "warning")
})

test("raw SQL values and extra row properties never reach the summary", () => {
  const report = summarizeDatabaseCompatibility({
    serverVersion: "8.4.7-private.invalid", sessionTimeZone: "Private/Label", databaseCharset: "secret",
    databaseCollation: "utf8mb4_private.example", connectionCharset: "private", nonUtf8mb4ColumnCount: "99999999999999999999",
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
