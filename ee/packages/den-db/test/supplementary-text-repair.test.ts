import assert from "node:assert/strict"
import test from "node:test"
import {
  ensureSchemaRepairs, ensureSupplementaryTextColumns, preflightSupplementaryTextRepair,
  supplementaryTextColumnsWithoutUtf8mb4, supplementaryTextRepairPending, type Executor,
} from "../src/schema-repairs.ts"

const markerId = { Field: "id", Type: "tinyint", Null: "NO", Key: "PRI", Default: null, Extra: "" }

function metadataExecutor(charset: "utf8mb3" | "utf8mb4", options: { incomplete?: boolean; marker?: Record<string, unknown>[]; missingTable?: string } = {}): Executor {
  return { async query(sql, args = []) {
    if (sql.includes("FROM information_schema.COLUMNS")) {
      const [table, ...names] = args
      if (table === options.missingTable) return []
      return (options.incomplete && table === "plugin" ? names.slice(0, 1) : names)
        .map((name) => ({ name, type: "text", nullable: "YES", charset }))
    }
    if (sql.includes("FROM information_schema.TABLES")) return args[0] === options.missingTable ? [] : [{ present: 1 }]
    if (sql.startsWith("SELECT instance_id AS state FROM den_instance")) {
      if (options.missingTable === "den_instance") throw Object.assign(new Error("Missing control table"), { errno: 1146 })
      return [{ state: "clear" }]
    }
    if (sql === "SHOW COLUMNS FROM `__openwork_supplementary_text_repair`") {
      if (options.marker) return options.marker
      throw Object.assign(new Error("No marker"), { errno: 1146 })
    }
    assert.fail(`Expected metadata queries only, got ${sql}`)
  } }
}

test("startup and the repair preflight reject the same incomplete column metadata", async () => {
  const executor = metadataExecutor("utf8mb4", { incomplete: true })
  const expected = { code: "SUPPLEMENTARY_TEXT_METADATA_INCOMPLETE" }
  await assert.rejects(supplementaryTextColumnsWithoutUtf8mb4(executor), expected)
  await assert.rejects(preflightSupplementaryTextRepair(executor, {}), expected)
  await assert.rejects(ensureSupplementaryTextColumns(executor), expected)
})

test("only pre-migration preflight tolerates an absent target table", async () => {
  const executor = metadataExecutor("utf8mb4", { missingTable: "marketplace" })
  await preflightSupplementaryTextRepair(executor, {})
  const expected = { code: "SUPPLEMENTARY_TEXT_METADATA_INCOMPLETE" }
  await assert.rejects(ensureSupplementaryTextColumns(executor), expected)
  await assert.rejects(supplementaryTextColumnsWithoutUtf8mb4(executor), expected)
})

test("only pre-migration preflight tolerates an absent repair control table", async () => {
  const executor = metadataExecutor("utf8mb4", { missingTable: "den_instance" })
  await preflightSupplementaryTextRepair(executor, {}, "preflight-and-import-legacy")
  await assert.rejects(ensureSupplementaryTextColumns(executor), { errno: 1146 })
})

test("PlanetScale HTTP skips supplementary text repair but keeps other schema repairs", async () => {
  const queries: string[] = []
  const executor: Executor = { dialect: "planetscale", async query(sql, args) {
    assert.ok(!sql.includes("__openwork_supplementary_text_repair"))
    assert.ok(!args?.some((value) => value === "plugin" || value === "marketplace" || value === "config_object"))
    queries.push(sql)
    return []
  } }
  await preflightSupplementaryTextRepair(executor, {})
  assert.deepEqual(queries, [])
  await ensureSchemaRepairs(executor)
  assert.ok(queries.length > 0)
})

test("omitting the writer acknowledgement prevents all mutation for conversion, opt-in decode, and resume", async () => {
  const expected = /DEN_DB_UTF8MB4_WRITERS_STOPPED=1.*--set migrations.writersStoppedForUtf8mb4=true/
  await assert.rejects(ensureSchemaRepairs(metadataExecutor("utf8mb3")), expected)
  await assert.rejects(ensureSupplementaryTextColumns(metadataExecutor("utf8mb4"), { decodeFoldedRows: true }), expected)
  await assert.rejects(ensureSupplementaryTextColumns(metadataExecutor("utf8mb4", { marker: [markerId] })), expected)
})

test("decode requires affected-row reporting before marker creation or ALTER", async () => {
  await assert.rejects(ensureSupplementaryTextColumns(metadataExecutor("utf8mb3"), { writersStopped: true, decodeFoldedRows: true }), /requires an executor with executeUpdate/)
  await assert.rejects(ensureSupplementaryTextColumns(metadataExecutor("utf8mb4", { marker: [markerId] }), { writersStopped: true }), /requires an executor with executeUpdate/)
})

test("both modes record intent in a plain CREATE TABLE without AS SELECT", async () => {
  for (const [decodeFoldedRows, mode] of [[false, "mode_charset_only"], [true, "mode_decode"]] as const) {
    const metadata = metadataExecutor("utf8mb3")
    const creation: string[] = []
    await assert.rejects(ensureSupplementaryTextColumns({
      async query(sql, args) {
        if (sql.startsWith("INSERT INTO den_instance")) {
          assert.deepEqual(args, ["text-repair", decodeFoldedRows ? "decode" : "charset", decodeFoldedRows ? "decode" : "charset"])
          return []
        }
        if (sql.startsWith("CREATE TABLE")) {
          creation.push(sql)
          throw new Error("fixture stops after recording the CREATE statement")
        }
        return metadata.query(sql, args)
      },
      executeUpdate: async () => assert.fail("no rewrite before marker creation"),
    }, { writersStopped: true, decodeFoldedRows }), /could not record supplementary text repair state/)
    assert.deepEqual(creation, [`CREATE TABLE \`__openwork_supplementary_text_repair\` (id tinyint PRIMARY KEY, ${mode} tinyint NOT NULL DEFAULT 1) ENGINE=InnoDB`])
    assert.doesNotMatch(creation.join(" "), /\bAS\s+SELECT\b/i)
  }
})

test("a marker with unknown or conflicting schema fails closed before any mutation", async () => {
  const charsetColumn = { Field: "mode_charset_only", Type: "tinyint", Null: "NO", Key: "", Default: "1", Extra: "" }
  for (const marker of [
    [{ ...markerId, Key: "" }],
    [markerId, { ...charsetColumn, Field: "unexpected_mode" }],
    [markerId, { ...charsetColumn, Default: "0" }],
    [markerId, charsetColumn, { ...charsetColumn, Field: "mode_decode" }],
  ]) await assert.rejects(ensureSupplementaryTextColumns(metadataExecutor("utf8mb3", { marker }), { writersStopped: true }), /unknown mode or schema/)
})

test("only an explicit clear control row allows runtime startup", async () => {
  const probe = (rows: Record<string, unknown>[], errno?: number) => supplementaryTextRepairPending({ async query(sql, args) {
    assert.equal(sql, "SELECT instance_id AS state FROM den_instance WHERE singleton = ?")
    assert.deepEqual(args, ["text-repair"])
    if (errno !== undefined) throw Object.assign(new Error("fixture SQL error"), { errno })
    return rows
  } })
  assert.equal(await probe([{ state: "clear" }]), false)
  assert.equal(await probe([{ state: "charset" }]), true)
  assert.equal(await probe([{ state: "decode" }]), true)
  await assert.rejects(probe([]), { code: "SUPPLEMENTARY_TEXT_REPAIR_STATE_UNKNOWN" })
  await assert.rejects(probe([{ state: "unrecognized" }]), { code: "SUPPLEMENTARY_TEXT_REPAIR_STATE_UNKNOWN" })
  for (const errno of [1142, 1146, 1044]) await assert.rejects(probe([], errno), { errno })
})
