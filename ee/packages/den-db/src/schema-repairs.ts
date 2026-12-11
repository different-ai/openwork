import { FOLDED_PAIR_PATTERN, unfoldSupplementaryCharacters } from "./supplementary-text"

export type Executor = {
  dialect?: "planetscale"
  query: (sql: string, args?: (string | number)[]) => Promise<Record<string, unknown>[]>
  executeUpdate?: (sql: string, args: (string | number)[]) => Promise<number>
}

type OrganizationRepair = {
  table: string
  parentTable: string
  foreignKey: string
}

type ColumnNullability = "YES" | "NO"

export const ORGANIZATION_REPAIRS: OrganizationRepair[] = [
  { table: "config_object_version", parentTable: "config_object", foreignKey: "config_object_id" },
  { table: "config_object_access_grant", parentTable: "config_object", foreignKey: "config_object_id" },
  { table: "plugin_config_object", parentTable: "plugin", foreignKey: "plugin_id" },
  { table: "plugin_access_grant", parentTable: "plugin", foreignKey: "plugin_id" },
  { table: "connector_instance_access_grant", parentTable: "connector_instance", foreignKey: "connector_instance_id" },
  { table: "connector_target", parentTable: "connector_instance", foreignKey: "connector_instance_id" },
  { table: "connector_mapping", parentTable: "connector_instance", foreignKey: "connector_instance_id" },
  { table: "connector_sync_event", parentTable: "connector_instance", foreignKey: "connector_instance_id" },
  { table: "connector_source_binding", parentTable: "connector_instance", foreignKey: "connector_instance_id" },
  { table: "connector_source_tombstone", parentTable: "connector_instance", foreignKey: "connector_instance_id" },
]

function quoteIdentifier(identifier: string) {
  return `\`${identifier.replace(/`/g, "``")}\``
}

function numericValue(rows: Record<string, unknown>[], column: string) {
  const value = rows[0]?.[column]
  if (typeof value === "number") {
    return value
  }
  if (typeof value === "bigint") {
    return Number(value)
  }
  if (typeof value === "string") {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function messageFromUnknown(error: unknown) {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = error.message
    if (typeof message === "string") {
      return message
    }
  }
  return String(error)
}

function suggestsPlanetScaleSafeMigrations(message: string) {
  const lower = message.toLowerCase()
  return lower.includes("safe migration") || lower.includes("safe-migration") || lower.includes("direct ddl")
}

async function runDdl(executor: Executor, sql: string) {
  try {
    await executor.query(sql)
  } catch (error) {
    const message = messageFromUnknown(error)
    if (suggestsPlanetScaleSafeMigrations(message)) {
      throw new Error(
        `${message}\n[den-db] Schema repair DDL was blocked by PlanetScale safe migrations. ` +
          "Disable safe-migrations or apply the change via a deploy request, then re-run the schema repair step.",
        { cause: error },
      )
    }
    throw error
  }
}

async function tableExists(executor: Executor, table: string) {
  const rows = await executor.query(
    `SELECT 1 AS present FROM information_schema.TABLES
     WHERE table_schema = DATABASE() AND table_name = ? LIMIT 1`,
    [table],
  )
  return rows.length > 0
}

async function organizationColumnNullability(executor: Executor, table: string): Promise<ColumnNullability | undefined> {
  const rows = await executor.query(
    `SELECT is_nullable AS is_nullable FROM information_schema.COLUMNS
     WHERE table_schema = DATABASE() AND table_name = ? AND column_name = 'organization_id' LIMIT 1`,
    [table],
  )
  const isNullable = rows[0]?.is_nullable
  if (isNullable === "YES" || isNullable === "NO") {
    return isNullable
  }
  if (isNullable === undefined) {
    return undefined
  }
  throw new Error(`Unexpected organization_id nullability for ${table}: ${String(isNullable)}`)
}

async function organizationIndexExists(executor: Executor, table: string) {
  const rows = await executor.query(
    `SELECT 1 AS present FROM information_schema.STATISTICS
     WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1`,
    [table, `${table}_organization_id`],
  )
  return rows.length > 0
}

async function backfillAndRequireOrganizationColumn(executor: Executor, repair: OrganizationRepair) {
  const table = quoteIdentifier(repair.table)
  const parentTable = quoteIdentifier(repair.parentTable)
  const foreignKey = quoteIdentifier(repair.foreignKey)

  await executor.query(
    `UPDATE ${table} child_table
     JOIN ${parentTable} parent_table ON child_table.${foreignKey} = parent_table.\`id\`
     SET child_table.\`organization_id\` = parent_table.\`organization_id\`
     WHERE child_table.\`organization_id\` IS NULL`,
  )
  console.log(`[den-db] ${repair.table}.organization_id backfilled from ${repair.parentTable}`)

  const nullRows = await executor.query(`SELECT COUNT(*) AS null_count FROM ${table} WHERE \`organization_id\` IS NULL`)
  if (numericValue(nullRows, "null_count") > 0) {
    const orphanRows = await executor.query(
      `SELECT child_table.\`id\` AS id FROM ${table} child_table
       LEFT JOIN ${parentTable} parent_table ON child_table.${foreignKey} = parent_table.\`id\`
       WHERE child_table.\`organization_id\` IS NULL
       LIMIT 20`,
    )
    const orphanIds = orphanRows
      .map((row) => row.id)
      .filter((id): id is string => typeof id === "string")
    throw new Error(
      `Unable to backfill ${repair.table}.organization_id; orphan ids: ${orphanIds.join(", ")}`,
    )
  }

  await runDdl(executor, `ALTER TABLE ${table} MODIFY \`organization_id\` varchar(64) NOT NULL`)
  console.log(`[den-db] ${repair.table}.organization_id made NOT NULL`)
}

async function repairOrganizationColumn(executor: Executor, repair: OrganizationRepair) {
  const table = quoteIdentifier(repair.table)

  const countRows = await executor.query(`SELECT COUNT(*) AS row_count FROM ${table}`)
  if (numericValue(countRows, "row_count") === 0) {
    await runDdl(executor, `ALTER TABLE ${table} ADD COLUMN \`organization_id\` varchar(64) NOT NULL AFTER \`id\``)
    console.log(`[den-db] ${repair.table}.organization_id column added`)
    return
  }

  await runDdl(executor, `ALTER TABLE ${table} ADD COLUMN \`organization_id\` varchar(64) NULL AFTER \`id\``)
  console.log(`[den-db] ${repair.table}.organization_id nullable column added`)
  await backfillAndRequireOrganizationColumn(executor, repair)
}

async function ensureOrganizationIndex(executor: Executor, tableName: string) {
  if (await organizationIndexExists(executor, tableName)) {
    return
  }
  const table = quoteIdentifier(tableName)
  const indexName = `${tableName}_organization_id`
  await runDdl(executor, `CREATE INDEX ${quoteIdentifier(indexName)} ON ${table} (\`organization_id\`)`)
  console.log(`[den-db] ${tableName}.organization_id index created`)
}

async function ensureInferenceOrgLimitAmountNullable(executor: Executor) {
  const tableName = "inference_org_limit_policies"
  if (!(await tableExists(executor, tableName))) {
    return
  }

  const rows = await executor.query(
    `SELECT 1 AS present FROM information_schema.COLUMNS
     WHERE table_schema = DATABASE()
       AND table_name = ?
       AND column_name = 'limit_amount'
       AND is_nullable = 'NO'
       AND column_default IS NULL
     LIMIT 1`,
    [tableName],
  )
  if (rows.length === 0) {
    return
  }

  await runDdl(executor, `ALTER TABLE \`inference_org_limit_policies\` MODIFY \`limit_amount\` bigint NULL`)
  console.log("[den-db] inference_org_limit_policies.limit_amount made nullable")
}

async function ensureOrgDefaultModelTeamIndex(executor: Executor) {
  const tableName = "org_default_model"
  const indexName = "org_default_model_team_id"
  if (!(await tableExists(executor, tableName))) {
    return
  }
  const rows = await executor.query(
    `SELECT 1 AS present FROM information_schema.STATISTICS
     WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1`,
    [tableName, indexName],
  )
  if (rows.length > 0) {
    return
  }
  await runDdl(executor, `CREATE INDEX \`${indexName}\` ON \`${tableName}\` (\`team_id\`)`)
  console.log(`[den-db] ${tableName}.team_id index created`)
}

async function indexExists(executor: Executor, table: string, indexName: string) {
  const rows = await executor.query(
    `SELECT 1 AS present FROM information_schema.STATISTICS
     WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1`,
    [table, indexName],
  )
  return rows.length > 0
}

async function columnExists(executor: Executor, table: string, column: string) {
  const rows = await executor.query(
    `SELECT 1 AS present FROM information_schema.COLUMNS
     WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ? LIMIT 1`,
    [table, column],
  )
  return rows.length > 0
}

async function ensureSessionSsoProofSchema(executor: Executor) {
  if (await tableExists(executor, "deviceCode") && !(await columnExists(executor, "deviceCode", "sso_authenticated_at"))) {
    await runDdl(executor, "ALTER TABLE `deviceCode` ADD `sso_authenticated_at` timestamp(3)")
    console.log("[den-db] deviceCode.sso_authenticated_at column added")
  }
  if (!(await tableExists(executor, "session_sso_proof"))) {
    return
  }
  for (const [indexName, column] of [["session_sso_proof_org", "organization_id"], ["session_sso_proof_user", "user_id"]] as const) {
    if (await indexExists(executor, "session_sso_proof", indexName)) continue
    await runDdl(executor, `CREATE INDEX \`${indexName}\` ON \`session_sso_proof\` (\`${column}\`)`)
    console.log(`[den-db] session_sso_proof.${column} index created`)
  }
}

async function ensureCloudCodingStagedChangeSchema(executor: Executor) {
  if (await tableExists(executor, "cloud_coding_push_approval") && !(await columnExists(executor, "cloud_coding_push_approval", "agent_id"))) {
    await runDdl(executor, "ALTER TABLE `cloud_coding_push_approval` ADD `agent_id` varchar(64)")
  }
  if (await tableExists(executor, "cloud_coding_task") && !(await columnExists(executor, "cloud_coding_task", "agent_id"))) {
    await runDdl(executor, "ALTER TABLE `cloud_coding_task` ADD `agent_id` varchar(64)")
  }
  if (await tableExists(executor, "cloud_coding_staged_change") && !(await indexExists(executor, "cloud_coding_staged_change", "cloud_coding_staged_change_expires"))) {
    await runDdl(executor, "CREATE INDEX `cloud_coding_staged_change_expires` ON `cloud_coding_staged_change` (`expires_at`)")
  }
  if (await tableExists(executor, "cloud_coding_push_approval") && !(await indexExists(executor, "cloud_coding_push_approval", "cloud_coding_push_approval_agent"))) {
    await runDdl(executor, "CREATE INDEX `cloud_coding_push_approval_agent` ON `cloud_coding_push_approval` (`organization_id`,`org_membership_id`,`agent_id`)")
  }
}

export const SUPPLEMENTARY_TEXT_COLUMNS: Record<string, string[]> = {
  config_object: ["title", "description", "search_text"],
  plugin: ["name", "description"],
  marketplace: ["name", "description"],
}

const SUPPLEMENTARY_TEXT_REPAIR_MARKER = "__openwork_supplementary_text_repair"
const SUPPLEMENTARY_TEXT_REPAIR_BATCH = 200

async function readSupplementaryTextColumns(executor: Executor, table: string, columns: string[]) {
  const rows = await executor.query(
    `SELECT column_name AS name, column_type AS type, is_nullable AS nullable, character_set_name AS charset
     FROM information_schema.COLUMNS
     WHERE table_schema = DATABASE() AND table_name = ? AND column_name IN (${columns.map(() => "?").join(", ")})`,
    [table, ...columns],
  )
  return rows.flatMap((row) => {
    const { name, type, nullable, charset } = row
    if (typeof name !== "string" || typeof type !== "string" || typeof charset !== "string") return []
    return [{ name, type, nullable: nullable === "NO" ? "NOT NULL" : "NULL", native: charset.toLowerCase() === "utf8mb4" }]
  })
}

/** Lists the emoji-holding columns, as `table.column`, whose character set cannot store characters above U+FFFF. */
export async function supplementaryTextColumnsWithoutUtf8mb4(executor: Executor) {
  const tables = await readSupplementaryTextSchema(executor)
  return tables.flatMap(({ table, columns }) => columns.filter((column) => !column.native).map((column) => `${table}.${column.name}`))
}

function isMissingTableError(error: unknown) {
  return typeof error === "object" && error !== null && "errno" in error && error.errno === 1146
}

const REPAIR_CONTROL_KEY = "text-repair"
type RepairControlState = "clear" | "charset" | "decode"

async function readRepairControl(executor: Executor) {
  const rows = await executor.query("SELECT instance_id AS state FROM den_instance WHERE singleton = ?", [REPAIR_CONTROL_KEY])
  if (rows.length === 0) return
  const state = rows[0]?.state
  if (rows.length === 1 && (state === "clear" || state === "charset" || state === "decode")) return state
  throw Object.assign(new Error("Invalid supplementary text repair control state; rerun the database migration job."), {
    code: "SUPPLEMENTARY_TEXT_REPAIR_STATE_UNKNOWN",
  })
}

async function writeRepairControl(executor: Executor, state: RepairControlState) {
  await executor.query("INSERT INTO den_instance (singleton, instance_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE instance_id = ?", [REPAIR_CONTROL_KEY, state, state])
}

/** For table-scoped runtime accounts. Only the migration job can attest that no hidden legacy marker remains. */
export async function supplementaryTextRepairPending(executor: Executor) {
  const state = await readRepairControl(executor)
  if (state === undefined) {
    throw Object.assign(new Error("Missing supplementary text repair control state; run the database migration job before starting Den."), {
      code: "SUPPLEMENTARY_TEXT_REPAIR_STATE_UNKNOWN",
    })
  }
  return state !== "clear"
}

async function readSupplementaryTextSchema(executor: Executor, allowMissingTables = false) {
  const tables = []
  for (const [table, names] of Object.entries(SUPPLEMENTARY_TEXT_COLUMNS)) {
    if (allowMissingTables && !await tableExists(executor, table)) continue
    const columns = await readSupplementaryTextColumns(executor, table, names)
    if (columns.length !== names.length || names.some((name) => !columns.some((column) => column.name === name))) {
      throw Object.assign(new Error(`[den-db] could not verify supplementary text column metadata for ${table}; check that the schema is complete and the database account can read its metadata.`), {
        code: "SUPPLEMENTARY_TEXT_METADATA_INCOMPLETE",
      })
    }
    tables.push({ table, columns })
  }
  return tables
}

type RewriteConflict = { table: string; column: string; count: number }

class ConcurrentSupplementaryWriterError extends Error {
  constructor(conflicts: RewriteConflict[]) {
    super(JSON.stringify({ component: "den-db", reason: "concurrent_writer_detected", conflicts, message: "Verify all writers are stopped before rerunning the migration job." }))
  }
}

async function rewriteFoldedSupplementaryText(executor: Executor, executeUpdate: NonNullable<Executor["executeUpdate"]>, table: string, columns: string[]) {
  const identifiers = columns.map(quoteIdentifier)
  const projection = identifiers.join(", ")
  const matches = identifiers.map((name) => `${name} COLLATE utf8mb4_bin REGEXP ?`).join(" OR ")
  const patterns = columns.map(() => FOLDED_PAIR_PATTERN)
  let afterId: string | undefined
  try {
    const preserveTimestamp = await columnExists(executor, table, "updated_at") ? "updated_at = updated_at, " : ""
    for (;;) {
      const rows = await executor.query(
        `SELECT id, ${projection} FROM ${quoteIdentifier(table)} WHERE ${afterId === undefined ? "" : "id > ? AND "}(${matches}) ORDER BY id LIMIT ${SUPPLEMENTARY_TEXT_REPAIR_BATCH}`,
        afterId === undefined ? patterns : [afterId, ...patterns],
      )
      for (const row of rows) {
        if (typeof row.id !== "string") throw new Error("Unexpected supplementary text repair row id")
        afterId = row.id
        const changes = columns.flatMap((name) => {
          const before = row[name]
          if (typeof before !== "string") return []
          const after = unfoldSupplementaryCharacters(before)
          return before === after ? [] : [{ name, column: quoteIdentifier(name), before, after }]
        })
        if (changes.length === 0) continue
        const affectedRows = await executeUpdate(
          `UPDATE ${quoteIdentifier(table)} SET ${preserveTimestamp}${changes.map(({ column }) => `${column} = ?`).join(", ")} WHERE id = ? AND ${changes.map(({ column }) => `CAST(${column} AS BINARY) = CAST(? AS BINARY)`).join(" AND ")}`,
          [...changes.map(({ after }) => after), row.id, ...changes.map(({ before }) => before)],
        )
        if (affectedRows === 0) throw new ConcurrentSupplementaryWriterError(changes.map(({ name }) => ({ table, column: name, count: 1 })))
        if (affectedRows !== 1) throw new Error("Unexpected supplementary text rewrite row count")
      }
      if (rows.length < SUPPLEMENTARY_TEXT_REPAIR_BATCH) return
    }
  } catch (error) {
    if (error instanceof ConcurrentSupplementaryWriterError) throw error
    throw new Error(`[den-db] supplementary text rewrite failed for ${table}; keep writers stopped and rerun the migration job.`)
  }
}

async function findFoldedText(executor: Executor, table: string, columns: string[]): Promise<RewriteConflict[]> {
  if (columns.length === 0) return []
  const projection = columns.map((column) => `COUNT(CASE WHEN ${quoteIdentifier(column)} COLLATE utf8mb4_bin REGEXP ? THEN 1 END) AS ${quoteIdentifier(column)}`)
  try {
    const rows = await executor.query(`SELECT ${projection.join(", ")} FROM ${quoteIdentifier(table)}`, columns.map(() => FOLDED_PAIR_PATTERN))
    return columns.flatMap((column) => {
      const value = rows[0]?.[column]
      const count = typeof value === "number" || typeof value === "string" || typeof value === "bigint" ? Number(value) : NaN
      if (!Number.isSafeInteger(count) || count < 0) throw new Error("Unexpected supplementary text verification count")
      return count ? [{ table, column, count }] : []
    })
  } catch {
    throw new Error(`[den-db] supplementary text verification failed for ${table}; keep writers stopped and rerun the migration job.`)
  }
}

export type SupplementaryTextRepairOptions = { writersStopped?: boolean; decodeFoldedRows?: boolean }

function isRepairMarkerColumn(column: Record<string, unknown> | undefined, key: string) {
  return typeof column?.Type === "string" && /^tinyint(?:\(4\))?$/i.test(column.Type)
    && column.Null === "NO" && column.Key === key && column.Extra === ""
}

async function readSupplementaryTextRepairMode(executor: Executor) {
  let columns: Record<string, unknown>[]
  try {
    columns = await executor.query(`SHOW COLUMNS FROM ${quoteIdentifier(SUPPLEMENTARY_TEXT_REPAIR_MARKER)}`)
  } catch (error) {
    if (isMissingTableError(error)) return
    throw error
  }
  const [id, mode] = columns
  if (id?.Field === "id" && id.Default === null && isRepairMarkerColumn(id, "PRI")) {
    if (columns.length === 1) return "decode"
    if (columns.length === 2 && isRepairMarkerColumn(mode, "") && (mode.Default === "1" || mode.Default === 1)) {
      if (mode.Field === "mode_charset_only") return "charset"
      if (mode.Field === "mode_decode") return "decode"
    }
  }
  throw new Error("[den-db] supplementary text repair marker has an unknown mode or schema; keep writers stopped and investigate before proceeding.")
}

type RepairPhase = "apply" | "preflight" | "preflight-and-import-legacy"

async function planSupplementaryTextRepair(executor: Executor, options: SupplementaryTextRepairOptions, phase: RepairPhase) {
  if (executor.dialect === "planetscale") return
  const before = await readSupplementaryTextSchema(executor, phase !== "apply")
  const legacyMode = await readSupplementaryTextRepairMode(executor)
  let control: RepairControlState | undefined
  let hasControlRelation = true
  try {
    control = await readRepairControl(executor)
  } catch (error) {
    if (!isMissingTableError(error)) throw error
    hasControlRelation = false
  }
  const recordedMode = control === "decode" || legacyMode === "decode" ? "decode"
    : control === "charset" || legacyMode === "charset" ? "charset" : undefined
  if (phase === "preflight-and-import-legacy" && hasControlRelation && recordedMode && control !== recordedMode) {
    await writeRepairControl(executor, recordedMode)
  }
  const decode = recordedMode === "decode" || options.decodeFoldedRows === true
  if (!recordedMode && !decode && before.every(({ columns }) => columns.every(({ native }) => native))) {
    if (phase === "apply" && hasControlRelation && control !== "clear") await writeRepairControl(executor, "clear")
    return
  }
  if (options.writersStopped !== true) {
    throw new Error("[den-db] supplementary text repair requires stopped writers. Scale down and fence all writers first, then set DEN_DB_UTF8MB4_WRITERS_STOPPED=1 or, for Helm, --set migrations.writersStoppedForUtf8mb4=true.")
  }
  const executeUpdate = executor.executeUpdate?.bind(executor)
  if (decode && !executeUpdate) {
    throw new Error("[den-db] folded text rewrite requires an executor with executeUpdate and an affected row count; no repair changes made.")
  }
  return { before, legacyMode, hasControlRelation, executeUpdate: decode ? executeUpdate : undefined }
}

/** Bootstrap may import a legacy marker while holding the migration lock, before enforcing the writer acknowledgement. */
export async function preflightSupplementaryTextRepair(executor: Executor, options: SupplementaryTextRepairOptions, phase: Exclude<RepairPhase, "apply"> = "preflight") {
  await planSupplementaryTextRepair(executor, options, phase)
}

export async function ensureSupplementaryTextColumns(executor: Executor, options: SupplementaryTextRepairOptions = {}, log: (message: string) => void = console.log) {
  const repair = await planSupplementaryTextRepair(executor, options, "apply")
  if (!repair) return []
  const { before, legacyMode, hasControlRelation, executeUpdate } = repair
  const marker = quoteIdentifier(SUPPLEMENTARY_TEXT_REPAIR_MARKER)
  try {
    if (hasControlRelation) await writeRepairControl(executor, executeUpdate ? "decode" : "charset")
    if (!legacyMode) {
      const mode = executeUpdate ? "mode_decode" : "mode_charset_only"
      await runDdl(executor, `CREATE TABLE ${marker} (id tinyint PRIMARY KEY, ${mode} tinyint NOT NULL DEFAULT 1) ENGINE=InnoDB`)
    } else if (legacyMode === "charset" && executeUpdate) {
      await runDdl(executor, `ALTER TABLE ${marker} RENAME COLUMN mode_charset_only TO mode_decode`)
    }
  } catch {
    throw new Error("[den-db] could not record supplementary text repair state; no conversion attempted. Check permissions and retry with writers stopped.")
  }

  for (const { table, columns } of before) {
    const legacy = columns.filter((column) => !column.native)
    if (legacy.length === 0) continue
    try {
      const [metadata] = await executor.query("SELECT table_collation AS collation FROM information_schema.TABLES WHERE table_schema = DATABASE() AND table_name = ?", [table])
      const tableCollation = metadata?.collation
      const collation = typeof tableCollation === "string" && /^utf8mb4_[a-z0-9_]+$/i.test(tableCollation) ? ` COLLATE ${tableCollation}` : ""
      const modifications = legacy.map((column) => `MODIFY COLUMN ${quoteIdentifier(column.name)} ${column.type} CHARACTER SET utf8mb4${collation} ${column.nullable}`)
      await runDdl(executor, `ALTER TABLE ${quoteIdentifier(table)} ${modifications.join(", ")}`)
      log(`[den-db] ${table} ${legacy.map((column) => column.name).join(", ")} converted to utf8mb4`)
    } catch {
      throw new Error(`[den-db] could not convert ${table} to utf8mb4; keep writers stopped, check DDL permissions, and rerun the migration job.`)
    }
  }

  const targets = (await readSupplementaryTextSchema(executor)).map(({ table, columns }) => {
    if (columns.some((column) => !column.native)) {
      throw new Error(`[den-db] supplementary text conversion could not verify all columns of ${table}; keep writers stopped and rerun the migration job.`)
    }
    return { table, columns: columns.map(({ name }) => name) }
  })
  if (executeUpdate) {
    for (const { table, columns } of targets) await rewriteFoldedSupplementaryText(executor, executeUpdate, table, columns)
    const remaining: RewriteConflict[] = []
    for (const { table, columns } of targets) remaining.push(...await findFoldedText(executor, table, columns))
    if (remaining.length > 0) throw new ConcurrentSupplementaryWriterError(remaining)
  }
  await runDdl(executor, `DROP TABLE IF EXISTS ${marker}`)
  if (hasControlRelation) await writeRepairControl(executor, "clear")
  return []
}

export async function ensureSchemaRepairs(executor: Executor, options: SupplementaryTextRepairOptions = {}): Promise<void> {
  await ensureSupplementaryTextColumns(executor, options)
  for (const repair of ORGANIZATION_REPAIRS) {
    if (!(await tableExists(executor, repair.table))) {
      continue
    }

    const nullability = await organizationColumnNullability(executor, repair.table)
    if (!nullability) {
      await repairOrganizationColumn(executor, repair)
    } else if (nullability === "YES") {
      await backfillAndRequireOrganizationColumn(executor, repair)
    }

    await ensureOrganizationIndex(executor, repair.table)
  }

  await ensureInferenceOrgLimitAmountNullable(executor)
  await ensureOrgDefaultModelTeamIndex(executor)
  await ensureSessionSsoProofSchema(executor)
  await ensureCloudCodingStagedChangeSchema(executor)
}
