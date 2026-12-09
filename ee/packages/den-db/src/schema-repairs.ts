export type Executor = {
  query: (sql: string, args?: (string | number)[]) => Promise<Record<string, unknown>[]>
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

async function columnsWithoutUtf8mb4(executor: Executor, table: string, columns: string[]) {
  const rows = await executor.query(
    `SELECT column_name AS name, column_type AS type, is_nullable AS nullable, character_set_name AS charset
     FROM information_schema.COLUMNS
     WHERE table_schema = DATABASE() AND table_name = ? AND column_name IN (${columns.map(() => "?").join(", ")})`,
    [table, ...columns],
  )
  return rows.flatMap((row) => {
    const { name, type, nullable, charset } = row
    if (typeof name !== "string" || typeof type !== "string" || typeof charset !== "string") return []
    if (charset.toLowerCase() === "utf8mb4") return []
    return [{ name, type, nullable: nullable === "NO" ? "NOT NULL" : "NULL" }]
  })
}

/** Lists the emoji-holding columns, as `table.column`, whose character set cannot store characters above U+FFFF. */
export async function supplementaryTextColumnsWithoutUtf8mb4(executor: Executor) {
  const missing: string[] = []
  for (const [table, columns] of Object.entries(SUPPLEMENTARY_TEXT_COLUMNS)) {
    missing.push(...(await columnsWithoutUtf8mb4(executor, table, columns)).map((column) => `${table}.${column.name}`))
  }
  return missing
}

/**
 * Converts the user-facing name, title, description and search columns that
 * hold emoji to utf8mb4 when a self-hosted database created them with another
 * character set. Only these columns change, never ids, so joins keep working.
 * Returns the columns that still cannot store emoji after the repair.
 */
export async function ensureSupplementaryTextColumns(executor: Executor, log: (message: string) => void = console.log) {
  const remaining: string[] = []
  for (const [table, columns] of Object.entries(SUPPLEMENTARY_TEXT_COLUMNS)) {
    if (!(await tableExists(executor, table))) continue
    const pending = await columnsWithoutUtf8mb4(executor, table, columns)
    if (pending.length === 0) continue
    const modifications = pending.map((column) => `MODIFY COLUMN ${quoteIdentifier(column.name)} ${column.type} CHARACTER SET utf8mb4 ${column.nullable}`)
    try {
      await runDdl(executor, `ALTER TABLE ${quoteIdentifier(table)} ${modifications.join(", ")}`)
      log(`[den-db] ${table} ${pending.map((column) => column.name).join(", ")} converted to utf8mb4`)
    } catch (error) {
      remaining.push(...pending.map((column) => `${table}.${column.name}`))
      log(`[den-db] could not convert ${table} to utf8mb4; Den keeps emoji there by folding them: ${messageFromUnknown(error)}`)
    }
  }
  return remaining
}

export async function ensureSchemaRepairs(executor: Executor): Promise<void> {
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
  await ensureSupplementaryTextColumns(executor)
}
