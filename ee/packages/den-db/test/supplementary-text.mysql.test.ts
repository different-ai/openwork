import assert from "node:assert/strict"
import test from "node:test"
import mysql from "mysql2/promise"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/mysql2"
import { mysqlTable, varchar } from "drizzle-orm/mysql-core"
import { localConnectionConfig } from "../scripts/dev-migrate.ts"
import { record } from "../scripts/migration-baseline.ts"
import { ensureSupplementaryTextColumns, supplementaryTextColumnsWithoutUtf8mb4, type Executor } from "../src/schema-repairs.ts"
import { foldSupplementaryCharacters, setSupplementaryTextFolding, supplementaryTextColumn } from "../src/supplementary-text.ts"

const databaseUrl = process.env.OPENWORK_MIGRATION_TEST_MYSQL_URL

const configObject = mysqlTable("config_object", {
  id: varchar("id", { length: 64 }).primaryKey(),
  organizationId: varchar("organization_id", { length: 64 }).notNull(),
  title: supplementaryTextColumn("title", { length: 255 }).notNull(),
  description: supplementaryTextColumn("description"),
  searchText: supplementaryTextColumn("search_text"),
})

const emojiDescription = "Ship it 🚀 with care ✓ 👩‍💻"

function errno(error: unknown) {
  return typeof error === "object" && error !== null && "errno" in error ? error.errno : undefined
}

test("emoji are stored on a utf8mb3 database before and after the column repair", { skip: !databaseUrl, timeout: 60_000 }, async () => {
  assert.ok(databaseUrl)
  const config = localConnectionConfig(databaseUrl)
  assert.match(config.database ?? "", /^exp_/)
  const name = `exp_emoji_${process.pid}`
  const admin = await mysql.createConnection({ ...config, database: undefined })
  await admin.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb3 COLLATE utf8mb3_general_ci`)
  const connection = await mysql.createConnection({ ...config, database: name })
  const executor: Executor = { query: async (sql, args = []) => {
    const [rows] = await connection.query(sql, args)
    const result: unknown = rows
    return Array.isArray(result) ? result.filter(record) : []
  } }
  const db = drizzle(connection)
  try {
    await executor.query("CREATE TABLE `config_object` (`id` varchar(64) NOT NULL PRIMARY KEY, `organization_id` varchar(64) NOT NULL, `title` varchar(255) NOT NULL, `description` text, `search_text` text)")
    await executor.query("CREATE TABLE `plugin` (`id` varchar(64) NOT NULL PRIMARY KEY, `name` varchar(255) NOT NULL, `description` text)")
    await assert.rejects(
      executor.query("INSERT INTO `config_object` (`id`, `organization_id`, `title`, `description`) VALUES ('raw', 'org', 'raw', '🚀')"),
      (error) => errno(error) === 1366,
    )

    const missing = await supplementaryTextColumnsWithoutUtf8mb4(executor)
    assert.deepEqual(missing.sort(), ["config_object.description", "config_object.search_text", "config_object.title", "plugin.description", "plugin.name"])

    setSupplementaryTextFolding(true)
    await db.insert(configObject).values({ id: "folded", organizationId: "org", title: "launch 🚀", description: emojiDescription, searchText: emojiDescription })
    const [folded] = await db.select().from(configObject).where(eq(configObject.title, "launch 🚀"))
    assert.equal(folded?.description, emojiDescription)
    assert.equal(folded?.searchText, emojiDescription)

    const logs: string[] = []
    assert.deepEqual(await ensureSupplementaryTextColumns(executor, (message) => logs.push(message)), [])
    assert.equal(logs.length, 2)
    assert.deepEqual(await supplementaryTextColumnsWithoutUtf8mb4(executor), [])
    const [idColumn] = await executor.query("SELECT character_set_name AS charset FROM information_schema.COLUMNS WHERE table_schema = DATABASE() AND table_name = 'config_object' AND column_name = 'organization_id'")
    assert.equal(idColumn?.charset, "utf8mb3")

    setSupplementaryTextFolding(false)
    const literal = "\uE03D\uE680"
    await db.insert(configObject).values({ id: "native", organizationId: "org", title: "native 🚀", description: emojiDescription, searchText: literal })
    const [native] = await db.select().from(configObject).where(eq(configObject.id, "native"))
    assert.equal(native?.description, emojiDescription)
    assert.equal(native?.searchText, literal)
    // Conversion preserves bytes, not provenance. A native reader must not guess
    // whether an untagged private-use pair was deliberately written by an older codec.
    const [converted] = await db.select().from(configObject).where(eq(configObject.id, "folded"))
    assert.equal(converted?.description, foldSupplementaryCharacters(emojiDescription))

    const secondRun: string[] = []
    assert.deepEqual(await ensureSupplementaryTextColumns(executor, (message) => secondRun.push(message)), [])
    assert.deepEqual(secondRun, [])
  } finally {
    setSupplementaryTextFolding(false)
    await connection.end()
    await admin.query(`DROP DATABASE \`${name}\``)
    await admin.end()
  }
})
