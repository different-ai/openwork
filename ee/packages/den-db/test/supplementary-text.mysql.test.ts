import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import test from "node:test"
import mysql, { type ResultSetHeader } from "mysql2/promise"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/mysql2"
import { mysqlTable, varchar } from "drizzle-orm/mysql-core"
import { probeSupplementaryTextStorage, createDenDb } from "../src/client.ts"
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
const fenced = { writersStopped: true }
const decode = { ...fenced, decodeFoldedRows: true }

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
    }, async executeUpdate(sql, args) {
      const [result] = await connection.execute<ResultSetHeader>(sql, args)
      return result.affectedRows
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
      await executor.query("CREATE TABLE den_instance (singleton varchar(16) PRIMARY KEY, instance_id varchar(64) NOT NULL)")
      await executor.query("INSERT INTO den_instance (singleton, instance_id) VALUES ('text-repair', 'clear')")
      await run({ executor, db: drizzle(connection), configure: async () => {
        const columns = await probeSupplementaryTextStorage(client)
        setSupplementaryTextFolding(columns.length > 0)
        return columns
      } })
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

  assert.deepEqual(await ensureSupplementaryTextColumns(executor, decode, () => {}), [])
  const [audit] = await executor.query("SELECT updated_at = '2020-01-01 00:00:00' AS unchanged FROM config_object WHERE id = 'folded'")
  assert.equal(audit?.unchanged, 1)
  assert.deepEqual(await configure(), [])
  const [idColumn] = await executor.query("SELECT character_set_name AS charset FROM information_schema.COLUMNS WHERE table_schema = DATABASE() AND table_name = 'config_object' AND column_name = 'organization_id'")
  assert.equal(idColumn?.charset, "utf8mb3")

  await db.insert(configObject).values({ id: "native", organizationId: "org", title: "native 🚀", description: emojiDescription, searchText: literal })
  const rows = await db.select().from(configObject).orderBy(configObject.id)
  assert.deepEqual(rows.map((row) => row.description), [emojiDescription, emojiDescription])
  assert.deepEqual(rows.map((row) => row.searchText), [emojiDescription, "🚀"])
  assert.deepEqual(await executor.query("SELECT HEX(search_text) AS bytes FROM config_object WHERE id = 'native'"), [{ bytes: Buffer.from(literal).toString("hex").toUpperCase() }])
  assert.equal(rows[0]?.title, "launch 🚀")
  await assert.rejects(
    db.insert(configObject).values({ id: "too-long", organizationId: "org", title: "🚀".repeat(256) }),
    (error) => error instanceof Error && errno(error.cause) === 1406,
  )

  assert.deepEqual(await ensureSupplementaryTextColumns(executor, {}, assert.fail), [])
  const [native] = await db.select().from(configObject).where(eq(configObject.id, "native"))
  assert.equal(native?.searchText, "🚀")
}))

test("resuming an empty legacy marker rewrites folded writes on legacy and already-native tables", mysqlTest, () => fixture("utf8mb3", async ({ executor, db, configure }) => {
  await executor.query("ALTER TABLE plugin MODIFY name varchar(255) CHARACTER SET utf8mb4 NOT NULL, MODIFY description text CHARACTER SET utf8mb4 NULL")
  assert.ok((await configure()).includes("config_object.title"))

  await db.insert(plugin).values({ id: "plugin", name: "Launch 🚀", description: emojiDescription })
  await db.insert(configObject).values({ id: "config", organizationId: "org", title: "Launch 🚀", description: emojiDescription })
  const [rawPlugin] = await executor.query("SELECT description FROM plugin")
  assert.notEqual(rawPlugin?.description, emojiDescription)
  assert.equal((await db.select().from(plugin))[0]?.description, emojiDescription)

  await executor.query("CREATE TABLE `__openwork_supplementary_text_repair` (id tinyint PRIMARY KEY) ENGINE=InnoDB")
  assert.deepEqual(await executor.query("SELECT id FROM `__openwork_supplementary_text_repair`"), [])
  assert.deepEqual(await ensureSupplementaryTextColumns(executor, fenced, () => {}), [])
  assert.deepEqual(await configure(), [])
  assert.equal((await db.select().from(plugin))[0]?.description, emojiDescription)
  assert.equal((await db.select().from(configObject))[0]?.description, emojiDescription)
  await db.insert(plugin).values({ id: "native", name: "Native", description: literal })
  assert.equal((await db.select().from(plugin).where(eq(plugin.id, "native")))[0]?.description, "🚀")
}))

test("an interrupted rewrite resumes after every column was converted", mysqlTest, () => fixture("utf8mb3", async ({ executor, db, configure }) => {
  await configure()
  await db.insert(plugin).values(Array.from({ length: 202 }, (_, index) => ({ id: String(index).padStart(3, "0"), name: "Launch 🚀", description: emojiDescription })))
  let writes = 0
  const update = executor.executeUpdate
  assert.ok(update)
  const interruptRewrite: Executor = { ...executor, executeUpdate(sql, args) {
    if (sql.startsWith("UPDATE `plugin`") && ++writes === 2) throw new Error("fixture interrupted update")
    return update(sql, args)
  } }
  await assert.rejects(ensureSupplementaryTextColumns(interruptRewrite, decode, () => {}), /rewrite failed/)
  assert.equal(writes, 2)
  const checkpoint = await executor.query("SELECT description FROM plugin ORDER BY id LIMIT 2")
  assert.equal(checkpoint[0]?.description, emojiDescription)
  assert.notEqual(checkpoint[1]?.description, emojiDescription)
  assert.deepEqual(await supplementaryTextColumnsWithoutUtf8mb4(executor), [])
  await assert.rejects(configure, /supplementary text repair/i)
  assert.deepEqual(await ensureSupplementaryTextColumns(executor, fenced, () => {}), [])
  assert.deepEqual(await configure(), [])
  const rows = await db.select().from(plugin)
  assert.equal(rows.length, 202)
  assert.ok(rows.every((row) => row.name === "Launch 🚀" && row.description === emojiDescription))
}))

test("a single concurrent folded write fails immediately and keeps the repair marker", mysqlTest, () => fixture("utf8mb3", async ({ executor, db, configure }) => {
  await configure()
  await db.insert(plugin).values({ id: "raced", name: "Launch 🚀", description: emojiDescription })
  let writes = 0
  const update = executor.executeUpdate
  assert.ok(update)
  const racingWriter: Executor = { ...executor, async executeUpdate(sql, args) {
    if (sql.startsWith("UPDATE `plugin`") && ++writes === 1) {
      await executor.query("UPDATE plugin SET description = CONCAT(description, '!') WHERE id = 'raced'")
    }
    return update(sql, args)
  } }
  await assert.rejects(ensureSupplementaryTextColumns(racingWriter, decode, () => {}), /concurrent_writer_detected/)
  assert.equal(writes, 1)
  await assert.rejects(configure, /supplementary text repair/i)
  assert.deepEqual(await ensureSupplementaryTextColumns(executor, fenced, () => {}), [])
  assert.deepEqual(await configure(), [])
  assert.equal((await db.select().from(plugin))[0]?.description, `${emojiDescription}!`)
}))

test("the final sweep catches folded writes to a table already rewritten", mysqlTest, () => fixture("utf8mb3", async ({ executor, db, configure }) => {
  await configure()
  await db.insert(configObject).values({ id: "early", organizationId: "org", title: "Early", description: emojiDescription })
  await db.insert(plugin).values({ id: "late", name: "Late", description: emojiDescription })
  const update = executor.executeUpdate
  assert.ok(update)
  let raced = false
  const lateWriter: Executor = { ...executor, async executeUpdate(sql, args) {
    if (!raced && sql.startsWith("UPDATE `plugin`")) {
      raced = true
      await db.update(configObject).set({ description: "Late 🚀" }).where(eq(configObject.id, "early"))
    }
    return update(sql, args)
  } }
  await assert.rejects(ensureSupplementaryTextColumns(lateWriter, decode, () => {}), {
    message: /"reason":"concurrent_writer_detected","conflicts":\[\{"table":"config_object","column":"description","count":1\}\]/,
  })
  assert.ok(raced)
  await assert.rejects(configure, { code: "SUPPLEMENTARY_TEXT_REPAIR_INCOMPLETE" })
  await ensureSupplementaryTextColumns(executor, fenced, () => {})
  assert.deepEqual(await configure(), [])
  assert.equal((await db.select().from(configObject))[0]?.description, "Late 🚀")
}))

test("conversion requires the requested writer acknowledgement and keeps the marker on denied DDL", mysqlTest, () => fixture("utf8mb3", async ({ executor, configure }) => {
  const denyPluginAlter: Executor = { ...executor, query(sql, args) {
    if (sql.startsWith("ALTER TABLE `plugin`")) throw new Error("fixture denied ALTER")
    return executor.query(sql, args)
  } }
  await assert.rejects(ensureSupplementaryTextColumns(executor), /requires stopped writers/)
  assert.equal((await configure()).length, 7)
  await assert.rejects(ensureSupplementaryTextColumns(denyPluginAlter, decode, () => {}), /could not convert plugin/)
  await assert.rejects(configure, { code: "SUPPLEMENTARY_TEXT_REPAIR_INCOMPLETE" })
  await assert.rejects(ensureSupplementaryTextColumns(executor), /requires stopped writers/)
  await ensureSupplementaryTextColumns(executor, fenced, () => {})
  assert.deepEqual(await configure(), [])
}))

test("resuming interrupted charset-only conversion preserves literal private-use bytes", mysqlTest, () => fixture("utf8mb3", async ({ executor, configure }) => {
  const marker = "SELECT id FROM `__openwork_supplementary_text_repair`"
  const markerFields = async () => (await executor.query("SHOW COLUMNS FROM `__openwork_supplementary_text_repair`")).map(({ Field }) => Field)
  const readLiteral = () => executor.query("SELECT HEX(description) AS bytes FROM plugin WHERE id = 'literal'")
  await executor.query("INSERT INTO plugin (id, name, description) VALUES ('literal', 'Literal', ?)", [literal])
  const before = await readLiteral()
  assert.deepEqual(before, [{ bytes: Buffer.from(literal).toString("hex").toUpperCase() }])
  const denyPluginAlter: Executor = { ...executor, async query(sql, args) {
    if (sql.startsWith("ALTER TABLE ")) {
      assert.deepEqual(await markerFields(), ["id", "mode_charset_only"])
      assert.deepEqual(await executor.query(marker), [])
    }
    if (sql.startsWith("ALTER TABLE `plugin`")) throw new Error("fixture denied ALTER")
    return executor.query(sql, args)
  } }
  await assert.rejects(ensureSupplementaryTextColumns(denyPluginAlter, fenced, () => {}), /could not convert plugin/)
  assert.deepEqual(await markerFields(), ["id", "mode_charset_only"])
  assert.deepEqual(await executor.query(marker), [])
  assert.deepEqual((await supplementaryTextColumnsWithoutUtf8mb4(executor)).sort(), ["marketplace.description", "marketplace.name", "plugin.description", "plugin.name"])
  await assert.rejects(configure, { code: "SUPPLEMENTARY_TEXT_REPAIR_INCOMPLETE" })
  await ensureSupplementaryTextColumns(executor, fenced, () => {})
  assert.deepEqual(await configure(), [])
  await assert.rejects(executor.query(marker), { errno: 1146 })
  assert.deepEqual(await readLiteral(), before)
}))

test("an explicit decode opt-in changes an empty charset marker before rewriting and survives a retry", mysqlTest, () => fixture("utf8mb4", async ({ executor, configure }) => {
  await executor.query("INSERT INTO plugin (id, name, description) VALUES ('folded', 'Folded', ?)", [literal])
  await executor.query("CREATE TABLE `__openwork_supplementary_text_repair` (id tinyint PRIMARY KEY, mode_charset_only tinyint NOT NULL DEFAULT 1) ENGINE=InnoDB")
  const interrupted: Executor = { ...executor, async executeUpdate() {
    assert.deepEqual((await executor.query("SHOW COLUMNS FROM `__openwork_supplementary_text_repair`")).map(({ Field }) => Field), ["id", "mode_decode"])
    assert.deepEqual(await executor.query("SELECT id FROM `__openwork_supplementary_text_repair`"), [])
    throw new Error("fixture interrupted rewrite")
  } }
  await assert.rejects(ensureSupplementaryTextColumns(interrupted, decode, () => {}), /rewrite failed/)
  await assert.rejects(configure, { code: "SUPPLEMENTARY_TEXT_REPAIR_INCOMPLETE" })
  await ensureSupplementaryTextColumns(executor, fenced, () => {})
  assert.deepEqual(await configure(), [])
  assert.deepEqual(await executor.query("SELECT description FROM plugin"), [{ description: "🚀" }])
}))

test("the runtime refuses incomplete supplementary text metadata", mysqlTest, () => fixture("utf8mb4", async ({ executor, configure }) => {
  await executor.query("ALTER TABLE plugin DROP COLUMN description")
  await assert.rejects(configure, { code: "SUPPLEMENTARY_TEXT_METADATA_INCOMPLETE" })
}))

test("repair never reads or rewrites text on a database provisioned as native utf8mb4", mysqlTest, () => fixture("utf8mb4", async ({ executor, db, configure }) => {
  assert.deepEqual(await configure(), [])
  await db.insert(plugin).values({ id: "native", name: "Native", description: literal })
  const metadataOnly: Executor = { query(sql, args) {
    assert.match(sql, /FROM (?:information_schema\.|den_instance|`__openwork_supplementary_text_repair`)/)
    return executor.query(sql, args)
  } }
  assert.deepEqual(await ensureSupplementaryTextColumns(metadataOnly, {}, assert.fail), [])
  assert.deepEqual(await executor.query("SELECT description FROM plugin"), [{ description: literal }])
  assert.equal((await db.select().from(plugin))[0]?.description, "🚀")
}))
