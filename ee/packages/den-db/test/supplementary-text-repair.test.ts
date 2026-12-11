import assert from "node:assert/strict"
import test from "node:test"
import {
  ensureSchemaRepairs, ensureSupplementaryTextColumns, preflightSupplementaryTextRepair,
  supplementaryTextColumnsWithoutUtf8mb4, supplementaryTextRepairPending, type Executor,
} from "../src/schema-repairs.ts"

function metadataExecutor(charset: "utf8mb3" | "utf8mb4", options: { incomplete?: boolean; marker?: boolean; missingTable?: string } = {}): Executor {
  return { async query(sql, args = []) {
    if (sql.includes("FROM information_schema.COLUMNS")) {
      const [table, ...names] = args
      if (table === options.missingTable) return []
      return (options.incomplete && table === "plugin" ? names.slice(0, 1) : names)
        .map((name) => ({ name, type: "text", nullable: "YES", charset }))
    }
    if (sql.includes("FROM information_schema.TABLES")) return args[0] === options.missingTable ? [] : [{ present: 1 }]
    if (sql === "SELECT id FROM `__openwork_supplementary_text_repair` LIMIT 2") {
      if (options.marker) return []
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
  await assert.rejects(ensureSupplementaryTextColumns(metadataExecutor("utf8mb4", { marker: true })), expected)
})

test("decode requires affected-row reporting before marker creation or ALTER", async () => {
  await assert.rejects(ensureSupplementaryTextColumns(metadataExecutor("utf8mb3"), { writersStopped: true, decodeFoldedRows: true }), /requires an executor with executeUpdate/)
  await assert.rejects(ensureSupplementaryTextColumns(metadataExecutor("utf8mb4", { marker: true }), { writersStopped: true }), /requires an executor with executeUpdate/)
})

test("the direct runtime marker probe distinguishes an empty table, genuine absence, and access denial", async () => {
  const probe = (errno?: number) => supplementaryTextRepairPending({ async query(sql) {
    assert.equal(sql, "SELECT 1 FROM `__openwork_supplementary_text_repair` LIMIT 1")
    if (errno !== undefined) throw Object.assign(new Error("fixture SQL error"), { errno })
    return []
  } })
  assert.equal(await probe(), true)
  assert.equal(await probe(1146), false)
  await assert.rejects(probe(1142), { errno: 1142 })
  await assert.rejects(probe(1044), { errno: 1044 })
})
