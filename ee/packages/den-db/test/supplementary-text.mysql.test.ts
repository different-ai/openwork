import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import test from "node:test"
import mysql from "mysql2/promise"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/mysql2"
import { mysqlTable, varchar } from "drizzle-orm/mysql-core"
import { configureSupplementaryTextStorage, createDenDb } from "../src/client.ts"
import { localConnectionConfig } from "../scripts/dev-migrate.ts"
import { record } from "../scripts/migration-baseline.ts"
import { ensureSupplementaryTextColumns, supplementaryTextColumnsWithoutUtf8mb4, type Executor } from "../src/schema-repairs.ts"
import { setSupplementaryTextFolding, supplementaryTextColumn } from "../src/supplementary-text.ts"

const databaseUrl = process.env.OPENWORK_MIGRATION_TEST_MYSQL_URL
const mysqlTest = { skip: !databaseUrl, timeout: 60_000 }

const configObject = mysqlTable("config_object", {
  id: varchar("id", { length: 64 }).primaryKey(),
  organizationId: varchar("organization_id", { length: 64 }).notNull(),
  title: supplementaryTextColumn("title", { length: 255 }).notNull(),
  description: supplementaryTextColumn("description"),
  searchText: supplementaryTextColumn("search_text"),
})

const plugin = mysqlTable("plugin", {
  id: varchar("id", { length: 64 }).primaryKey(),
  name: supplementaryTextColumn("name", { length: 255 }).notNull(),
  description: supplementaryTextColumn("description"),
})

const emojiDescription = "Ship it 🚀 with care ✓ 👩‍💻"
const literal = "\uE03D\uE680"

function errno(error: unknown) {
  return typeof error === "object" && error !== null && "errno" in error ? error.errno : undefined
}

async function fixture(charset: "utf8mb3" | "utf8mb4", run: (fixture: { executor: Executor; db: ReturnType<typeof drizzle>; configure: () => Promise<string[]> }) => Promise<void>) {
  assert.ok(databaseUrl)
  const config = localConnectionConfig(databaseUrl)
  assert.match(config.database ?? "", /^exp_/)
  const name = `exp_emoji_${process.pid}_${randomBytes(4).toString("hex")}`
  const admin = await mysql.createConnection({ ...config, database: undefined })
  try {
    await admin.query(`CREATE DATABASE \`${name}\` CHARACTER SET ${charset}`)
    const connection = await mysql.createConnection({ ...config, database: name })
    const executor: Executor = { query: async (sql, args = []) => {
      const [rows] = await connection.query(sql, args)
      const result: unknown = rows
      return Array.isArray(result) ? result.filter(record) : []
    } }
    const url = new URL(databaseUrl)
    url.pathname = `/${name}`
    const { client } = createDenDb({ databaseUrl: url.href, mode: "mysql" })
    assert.ok("end" in client)
    try {
      const timestamps = "`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP"
      await executor.query(`CREATE TABLE \`config_object\` (\`id\` varchar(64) NOT NULL PRIMARY KEY, \`organization_id\` varchar(64) NOT NULL, \`title\` varchar(255) NOT NULL, \`description\` text, \`search_text\` text, ${timestamps})`)
      for (const table of ["plugin", "marketplace"]) {
        await executor.query(`CREATE TABLE \`${table}\` (\`id\` varchar(64) NOT NULL PRIMARY KEY, \`name\` varchar(255) NOT NULL, \`description\` text, ${timestamps})`)
      }
      await run({ executor, db: drizzle(connection), configure: () => configureSupplementaryTextStorage(client) })
    } finally {
      setSupplementaryTextFolding(false)
      await client.end()
      await connection.end()
    }
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS \`${name}\``)
    await admin.end()
  }
}

test("emoji are stored on a utf8mb3 database before and after the column repair", mysqlTest, () => fixture("utf8mb3", async ({ executor, db, configure }) => {
  await assert.rejects(
    executor.query("INSERT INTO `config_object` (`id`, `organization_id`, `title`, `description`) VALUES ('raw', 'org', 'raw', '🚀')"),
    (error) => errno(error) === 1366,
  )

  const missing = await configure()
  assert.deepEqual(missing.sort(), ["config_object.description", "config_object.search_text", "config_object.title", "marketplace.description", "marketplace.name", "plugin.description", "plugin.name"])
  await db.insert(configObject).values({ id: "folded", organizationId: "org", title: "launch 🚀", description: emojiDescription, searchText: emojiDescription })
  const [folded] = await db.select().from(configObject).where(eq(configObject.title, "launch 🚀"))
  assert.equal(folded?.description, emojiDescription)
  assert.equal(folded?.searchText, emojiDescription)
  await executor.query("UPDATE config_object SET updated_at = '2020-01-01 00:00:00' WHERE id = 'folded'")

  assert.deepEqual(await ensureSupplementaryTextColumns(executor, () => {}), [])
  const [audit] = await executor.query("SELECT updated_at = '2020-01-01 00:00:00' AS unchanged FROM config_object WHERE id = 'folded'")
  assert.equal(audit?.unchanged, 1)
  assert.deepEqual(await configure(), [])
  const [idColumn] = await executor.query("SELECT character_set_name AS charset FROM information_schema.COLUMNS WHERE table_schema = DATABASE() AND table_name = 'config_object' AND column_name = 'organization_id'")
  assert.equal(idColumn?.charset, "utf8mb3")

  await db.insert(configObject).values({ id: "native", organizationId: "org", title: "native 🚀", description: emojiDescription, searchText: literal })
  const rows = await db.select().from(configObject).orderBy(configObject.id)
  assert.deepEqual(rows.map((row) => row.description), [emojiDescription, emojiDescription])
  assert.deepEqual(rows.map((row) => row.searchText), [emojiDescription, literal])
  assert.equal(rows[0]?.title, "launch 🚀")
  await assert.rejects(
    db.insert(configObject).values({ id: "too-long", organizationId: "org", title: "🚀".repeat(256) }),
    (error) => error instanceof Error && errno(error.cause) === 1406,
  )

  assert.deepEqual(await ensureSupplementaryTextColumns(executor, assert.fail), [])
  const [native] = await db.select().from(configObject).where(eq(configObject.id, "native"))
  assert.equal(native?.searchText, literal)
}))

test("finishing a partial conversion rewrites folded writes on both legacy and already-native tables", mysqlTest, () => fixture("utf8mb3", async ({ executor, db, configure }) => {
  const denyConfigAlter: Executor = { query(sql, args) {
    if (sql.startsWith("ALTER TABLE `config_object`")) throw new Error("fixture denied ALTER")
    return executor.query(sql, args)
  } }
  const stillLegacy = ["config_object.title", "config_object.description", "config_object.search_text"].sort()
  assert.deepEqual((await ensureSupplementaryTextColumns(denyConfigAlter, () => {})).sort(), stillLegacy)
  assert.deepEqual((await configure()).sort(), stillLegacy)

  await db.insert(plugin).values({ id: "plugin", name: "Launch 🚀", description: emojiDescription })
  await db.insert(configObject).values({ id: "config", organizationId: "org", title: "Launch 🚀", description: emojiDescription })
  const [rawPlugin] = await executor.query("SELECT description FROM plugin")
  assert.notEqual(rawPlugin?.description, emojiDescription)
  assert.equal((await db.select().from(plugin))[0]?.description, emojiDescription)

  assert.deepEqual(await ensureSupplementaryTextColumns(executor, () => {}), [])
  assert.deepEqual(await configure(), [])
  assert.equal((await db.select().from(plugin))[0]?.description, emojiDescription)
  assert.equal((await db.select().from(configObject))[0]?.description, emojiDescription)
  await db.insert(plugin).values({ id: "native", name: "Native", description: literal })
  assert.equal((await db.select().from(plugin).where(eq(plugin.id, "native")))[0]?.description, literal)
}))

test("an interrupted rewrite resumes after every column was converted", mysqlTest, () => fixture("utf8mb3", async ({ executor, db, configure }) => {
  await configure()
  await db.insert(plugin).values(Array.from({ length: 202 }, (_, index) => ({ id: String(index).padStart(3, "0"), name: "Launch 🚀", description: emojiDescription })))
  let writes = 0
  const interruptRewrite: Executor = { query(sql, args) {
    if (sql.startsWith("UPDATE `plugin`") && ++writes === 2) throw new Error("fixture interrupted update")
    return executor.query(sql, args)
  } }
  await assert.rejects(ensureSupplementaryTextColumns(interruptRewrite, () => {}), /rewrite failed/)
  assert.equal(writes, 2)
  const checkpoint = await executor.query("SELECT description FROM plugin ORDER BY id LIMIT 2")
  assert.equal(checkpoint[0]?.description, emojiDescription)
  assert.notEqual(checkpoint[1]?.description, emojiDescription)
  assert.deepEqual(await supplementaryTextColumnsWithoutUtf8mb4(executor), [])
  await assert.rejects(configure, /supplementary text repair/i)
  assert.deepEqual(await ensureSupplementaryTextColumns(executor, () => {}), [])
  assert.deepEqual(await configure(), [])
  const rows = await db.select().from(plugin)
  assert.equal(rows.length, 202)
  assert.ok(rows.every((row) => row.name === "Launch 🚀" && row.description === emojiDescription))
}))

test("repair never reads or rewrites text on a database provisioned as native utf8mb4", mysqlTest, () => fixture("utf8mb4", async ({ executor, db, configure }) => {
  assert.deepEqual(await configure(), [])
  await db.insert(plugin).values({ id: "native", name: "Native", description: literal })
  const metadataOnly: Executor = { query(sql, args) {
    assert.match(sql, /FROM information_schema\./)
    return executor.query(sql, args)
  } }
  assert.deepEqual(await ensureSupplementaryTextColumns(metadataOnly, assert.fail), [])
  assert.equal((await db.select().from(plugin))[0]?.description, literal)
}))
