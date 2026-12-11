import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import test from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { eq } from "drizzle-orm"
import mysql from "mysql2/promise"
import { localConnectionConfig, migrateLocalDatabase } from "../scripts/dev-migrate.ts"
import { loadUpgradePlan } from "../scripts/migration-0097-compat.ts"
import { foundationSql, journalTable, record, stateTable } from "../scripts/migration-baseline.ts"
import { runResumableMigrations } from "../src/resumable-migrate.ts"
import { supplementaryTextColumnsWithoutUtf8mb4, type Executor } from "../src/schema-repairs.ts"

const fixtureUrl = process.env.OPENWORK_MIGRATION_TEST_MYSQL_URL
const restrictedOnly = process.env.OPENWORK_MIGRATION_TEST_RESTRICTED_ONLY === "1"
const restrictedCase = "packaged repair and runtime honor separate MySQL account grants"
const packageDir = fileURLToPath(new URL("../", import.meta.url))
const bootstrap = fileURLToPath(new URL("../dist/scripts/bootstrap.js", import.meta.url))
const run = promisify(execFile)
const original0235 = { hash: "b8143a47aa2b65fd21c1a49059b2c3fbd7fb9a5315b53883c7a15e7c29a17461", created_at: 1796107266480 }

test("resumable Helm and Cloud migrations on disposable native MySQL", { skip: !fixtureUrl && !restrictedOnly, timeout: 480_000 }, async (t) => {
  assert.ok(fixtureUrl, "Restricted MySQL conformance requires OPENWORK_MIGRATION_TEST_MYSQL_URL")
  const config = localConnectionConfig(fixtureUrl)
  assert.match(config.database, /^exp_/)
  if (!restrictedOnly) assert.notEqual(config.port, 3306, "full fault-injection fixture requires a dedicated non-default port")
  assert.equal(config.socketPath, undefined, "fault-injection fixture requires an explicit loopback port")
  const folder = fileURLToPath(new URL("../drizzle", import.meta.url))
  const { journal, migrations } = loadUpgradePlan(folder)
  // Packaged Helm replays the journal, not the local dev snapshot chain.
  // Only the historical foundation synthesis needs the 0096 snapshot.
  const snapshot = JSON.parse(readFileSync(path.join(folder, "meta/0096_snapshot.json"), "utf8"))
  const plan = migrations.map((entry, i) => ({ ...entry, tag: journal.entries[i].tag, snapshot: i === 95 ? snapshot : undefined }))
  const foundation = await foundationSql(plan)
  const expected = plan.map((entry) => ({ hash: entry.hash, created_at: entry.folderMillis }))
  assert.equal(plan[233].tag, "0234_personal_agent_slack_channel") // v0.18.75 tip
  assert.equal(plan[233].folderMillis, 1796103408972)
  assert.deepEqual(expected[234], original0235, "must exercise the original five-packet .76 migration")
  assert.equal(plan[234].sql.length, 5)
  const admin = await mysql.createConnection({ ...config, database: undefined })

  async function database(body: (db: Executor, env: NodeJS.ProcessEnv, disconnect: () => Promise<void>) => Promise<void>, defaults = "") {
    const name = `exp_resumable_${randomBytes(6).toString("hex")}`
    const connect = () => mysql.createConnection({ ...config, database: name, multipleStatements: true })
    let conn: mysql.Connection | undefined
    let createdDb = false
    async function disconnect() {
      await conn?.end()
      conn = undefined
    }
    const url = new URL(fixtureUrl!)
    url.pathname = `/${name}`
    const env = { ...process.env, DATABASE_URL: url.href, DEN_DB_ENCRYPTION_KEY: "disposable-migration-test-key-1234567890",
      DEN_ADMINISTRATOR_RECOVERY_MODE: "", DEN_DB_0097_WRITERS_STOPPED: "", DEN_DB_UTF8MB4_WRITERS_STOPPED: "", DEN_DB_UTF8MB4_DECODE_FOLDED: "" }
    const db: Executor = { query: async (sql, args = []) => {
      const connection = conn ?? await connect()
      try {
        const [rows] = await connection.query(sql, args)
        return Array.isArray(rows) ? rows.filter(record) : []
      } finally {
        if (!conn) await connection.end()
      }
    } }
    try {
      await admin.query(`CREATE DATABASE \`${name}\` ${defaults}`)
      createdDb = true
      conn = await connect()
      await body(db, env, disconnect)
    } finally {
      try { await disconnect() } finally {
        if (createdDb) await admin.query(`DROP DATABASE \`${name}\``)
      }
    }
  }

  async function seed(db: Executor, through = 234) {
    for (const sql of foundation) await db.query(sql)
    await db.query(`CREATE TABLE \`${journalTable}\` (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint)`)
    for (const entry of plan.slice(0, through)) {
      for (const sql of entry.sql) if (sql.trim()) await db.query(sql)
      await db.query(`INSERT INTO \`${journalTable}\` (hash, created_at) VALUES (?, ?)`, [entry.hash, entry.folderMillis])
    }
  }

  async function inject(db: Executor, migration: number, ...positions: number[]) {
    assert.equal(Number(plan[migration - 1].tag.slice(0, 4)), migration)
    for (const i of positions) await db.query(plan[migration - 1].sql[i])
  }

  async function receipts(db: Executor, count = plan.length) {
    const rows = await db.query(`SELECT hash, created_at FROM \`${journalTable}\` ORDER BY id`)
    assert.deepEqual(rows, expected.slice(0, count))
  }

  async function helm(env: NodeJS.ProcessEnv) {
    const { stdout } = await run(process.execPath, [bootstrap], { cwd: packageDir, env, timeout: 60_000 })
    assert.match(stdout, /ensuring schema repairs/)
    assert.match(stdout, /permission sets reconciled:/)
    return stdout
  }

  function events(stdout: string, migration: number) {
    return stdout.split("\n").filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line)).filter(({ migration: tag }) => tag?.startsWith(`${String(migration).padStart(4, "0")}_`))
  }

  function skipped(stdout: string, migration: number) {
    return events(stdout, migration).filter(({ action }) => action === "skipped-verified").map(({ statement }) => statement - 1)
  }

  async function rejectHelm(env: NodeJS.ProcessEnv, diagnostic: RegExp) {
    await assert.rejects(helm(env), (error: unknown) => {
      assert.ok(record(error))
      assert.equal(error.code, 1)
      assert.match(String(error.stderr), diagnostic)
      assert.doesNotMatch(String(error.stdout), /ensuring schema repairs/)
      return true
    })
  }

  try {
    const [server] = await admin.query<mysql.RowDataPacket[]>("SELECT VERSION() AS version, @@session.time_zone AS tz, @@lower_case_table_names AS case_mode")
    assert.match(String(server[0]?.version), restrictedOnly ? /^8\.4\./ : /^8\.(?:0|4)\./)
    if (!restrictedOnly) assert.equal(server[0]?.tz, "+00:00")
    t.diagnostic(`native MySQL ${server[0]?.version}; lower_case_table_names=${server[0]?.case_mode}; time_zone=${server[0]?.tz}`)
    const [[peer]] = await admin.query<mysql.RowDataPacket[]>("SELECT SUBSTRING_INDEX(USER(), '@', -1) AS host")
    const accountHost: unknown = peer?.host
    assert.equal(typeof accountHost, "string")
    if (restrictedOnly) {
      await t.test(restrictedCase, () => database(restrictedAccounts))
      return
    }

    await t.test("packaged .75 upgrade preserves data, records canonical receipts, then no-ops", async () => database(async (db, env) => {
      await seed(db)
      await db.query("INSERT INTO dashboard (id, organization_id, name, elements_json, created_by_org_membership_id) VALUES ('preserve', 'fixture', 'original', JSON_ARRAY(), 'fixture')")
      assert.equal(skipped(await helm(env), 235).length, 0)
      await receipts(db)
      assert.deepEqual(await db.query("SELECT instance_id AS state FROM den_instance WHERE singleton = 'text-repair'"), [{ state: "clear" }])
      assert.doesNotMatch(await helm(env), /"action":"(?:executed|skipped-verified|receipt-committed)"/)
      assert.equal((await db.query("SELECT name FROM dashboard WHERE id='preserve'"))[0]?.name, "original")
      await receipts(db)
    }))

    for (const [name, positions] of [
      ["one table", [0]], ["three tables, no index", [0, 1, 2]], ["first index only", [0, 1, 2, 3]],
      ["second index only", [0, 1, 2, 4]], ["both indexes, no receipt", [0, 1, 2, 3, 4]],
    ] as const) await t.test(`packaged Helm recovers 0235: ${name}`, async () => database(async (db, env) => {
      await seed(db)
      await inject(db, 235, ...positions)
      await receipts(db, 234)
      assert.deepEqual(skipped(await helm(env), 235), positions)
      await receipts(db)
      assert.deepEqual((await db.query(`SELECT hash, created_at FROM \`${journalTable}\` WHERE created_at=?`, [original0235.created_at]))[0], original0235)
      const indexes = await db.query(`SELECT INDEX_NAME AS name, COLUMN_NAME AS col, NON_UNIQUE AS non_unique, SEQ_IN_INDEX AS seq
        FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND INDEX_NAME IN (?, ?) ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
      ["managed_opencode_config_assignment_config", "managed_opencode_config_delivery_config"])
      assert.deepEqual(indexes, ["assignment", "delivery"].map((suffix) => ({ name: `managed_opencode_config_${suffix}_config`, col: "config_id", non_unique: 1, seq: 1 })))
    }))

    await t.test("packaged Helm runs only the missing clause from multi-ADD 0236", async () => database(async (db, env) => {
      await seed(db, 235)
      await db.query("ALTER TABLE `personal_agent_slack_channel` ADD `channel_name` varchar(80)")
      const [event] = events(await helm(env), 236)
      assert.equal(event?.action, "executed-missing-adds")
      assert.deepEqual(event?.verifiedColumns, ["channel_name"])
      const columns = await db.query("SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='personal_agent_slack_channel' AND COLUMN_NAME IN ('channel_name','display_name') ORDER BY ORDINAL_POSITION")
      assert.deepEqual(columns, [{ name: "channel_name" }, { name: "display_name" }])
      await receipts(db)
    }))

    await t.test("packaged Helm recovers 0237 after the table and four of eight ADDs", async () => database(async (db, env) => {
      await seed(db, 236)
      assert.equal(plan[236].sql.length, 9)
      await inject(db, 237, 0, 1, 2, 3, 4)
      await receipts(db, 236)
      assert.deepEqual(skipped(await helm(env), 237), [0, 1, 2, 3, 4])
      await receipts(db)
    }))

    await t.test("packaged Helm verifies the interrupted 0240 unique constraint before writing its receipt", async () => database(async (db, env) => {
      await seed(db, 239)
      assert.equal(plan[239].sql.length, 8)
      await inject(db, 240, 0, 1, 2, 3, 4, 5, 6)
      await db.query("CREATE INDEX `mcp_native_subscription_upstream` ON `mcp_native_subscription` (`upstream_id`)")
      await rejectHelm(env, /0240_.*statement 8: existing index .*_upstream definition mismatch/)
      await receipts(db, 239)
      await db.query("DROP INDEX `mcp_native_subscription_upstream` ON `mcp_native_subscription`")
      await inject(db, 240, 7)
      assert.deepEqual(skipped(await helm(env), 240), [0, 1, 2, 3, 4, 5, 6, 7])
      await receipts(db)
    }))

    await t.test("DML committed by later DDL is not replayed, and no receipt is written", async () => database(async (db) => {
      const fixture = mkdtempSync(path.join(tmpdir(), "den-resumable-dml-mysql-"))
      const when = 1796107266480
      const dml = "UPDATE `counter` SET `n` = `n` + 1;"
      const ddl = "ALTER TABLE `counter` ADD `applied` int;"
      const lockFreeSql = "SELECT IS_FREE_LOCK(CONCAT('den-db-migrate:', LEFT(SHA2(DATABASE(), 256), 40))) AS free"
      try {
        mkdirSync(path.join(fixture, "meta"))
        writeFileSync(path.join(fixture, "meta/_journal.json"), JSON.stringify({ dialect: "mysql", entries: [{ tag: "0001_dml", when, breakpoints: true }] }))
        writeFileSync(path.join(fixture, "0001_dml.sql"), `${dml}--> statement-breakpoint\n${ddl}`)
        await db.query("CREATE TABLE `counter` (`n` int NOT NULL)")
        await db.query("INSERT INTO `counter` VALUES (0)")
        await db.query("START TRANSACTION")
        await db.query(dml)
        await db.query(ddl) // Implicit commit. Simulate interruption before the receipt.
        await assert.rejects(runResumableMigrations(db, fixture, { advisoryLock: true, log: () => {} }), /partial migration has replayable DML before applied DDL/)
        assert.deepEqual(await db.query("SELECT `n` FROM `counter`"), [{ n: 1 }])
        assert.deepEqual(await db.query(`SELECT hash FROM \`${journalTable}\``), [])
        assert.deepEqual(await db.query(lockFreeSql), [{ free: 1 }], "failure released the lock before the session closed")

        await db.query("ALTER TABLE `counter` DROP COLUMN `applied`")
        await runResumableMigrations(db, fixture, { advisoryLock: true, log: () => {} })
        assert.deepEqual(await db.query("SELECT `n` FROM `counter`"), [{ n: 2 }])
        assert.deepEqual(await db.query(`SELECT created_at FROM \`${journalTable}\``), [{ created_at: when }])
        assert.deepEqual(await db.query(lockFreeSql), [{ free: 1 }], "success released the lock before the session closed")
      } finally {
        rmSync(fixture, { recursive: true, force: true })
      }
    }))

    await t.test("packaged Helm rejects a competing Job before initializing an empty schema", async () => database(async (db, env) => {
      const lock = "CONCAT('den-db-migrate:', LEFT(SHA2(DATABASE(), 256), 40))"
      assert.deepEqual(await db.query(`SELECT GET_LOCK(${lock}, 0) AS acquired`), [{ acquired: 1 }])
      try {
        await rejectHelm(env, /another Helm migration Job holds the database migration lock/)
        assert.deepEqual(await db.query("SHOW TABLES"), [])
      } finally {
        assert.deepEqual(await db.query(`SELECT RELEASE_LOCK(${lock}) AS released`), [{ released: 1 }])
      }
      await helm(env)
      await receipts(db)
    }))

    await t.test("packaged Helm recovers 0243 from two tables and two indexes", async () => database(async (db, env) => {
      await seed(db, 242)
      assert.equal(plan[242].sql.length, 9)
      await inject(db, 243, 0, 1, 3, 4)
      await db.query("CREATE INDEX `out_of_band` ON `org_secret_grant` (`source_key`)")
      await rejectHelm(env, /0243_.*statement 1: existing table org_secret_grant definition mismatch: unexpected index name/)
      await receipts(db, 242)
      await db.query("DROP INDEX `out_of_band` ON `org_secret_grant`")
      assert.deepEqual(skipped(await helm(env), 243), [0, 1, 3, 4])
      await receipts(db)
    }))

    for (const [name, definition] of [["wrong index column", "INDEX `managed_opencode_config_assignment_config` ON `managed_opencode_config_assignment` (`team_id`)"],
      ["wrong index uniqueness", "UNIQUE INDEX `managed_opencode_config_assignment_config` ON `managed_opencode_config_assignment` (`config_id`)"]]) {
      await t.test(`packaged Helm rejects 0235 ${name} and records nothing`, async () => database(async (db, env) => {
        await seed(db)
        await inject(db, 235, 0, 1, 2)
        await db.query(`CREATE ${definition}`)
        await rejectHelm(env, /0235_.*statement 4: existing index .* definition mismatch/)
        await receipts(db, 234)
      }))
    }

    await t.test("packaged Helm rejects an existing 0235 table without its inline unique key", async () => database(async (db, env) => {
      await seed(db)
      await inject(db, 235, 0)
      await db.query("ALTER TABLE `managed_opencode_config_assignment` DROP INDEX `managed_opencode_config_assignment_scope`")
      await rejectHelm(env, /0235_.*statement 1: existing inline index .*_scope definition mismatch/)
      await receipts(db, 234)
    }))

    await t.test("packaged Helm rejects a conflicting 0237 column type and nullability", async () => database(async (db, env) => {
      await seed(db, 236)
      await inject(db, 237, 0)
      for (const [definition, reason] of [["int NOT NULL", "type"], ["varchar(24) NOT NULL", "nullability"]]) {
        await db.query(`ALTER TABLE \`harness_feedback_group\` ADD \`theme\` ${definition}`)
        await rejectHelm(env, new RegExp(`0237_.*statement 2: existing column harness_feedback_group.theme definition mismatch: ${reason}`))
        await receipts(db, 236)
        await db.query("ALTER TABLE `harness_feedback_group` DROP COLUMN `theme`")
      }
    }))

    await t.test("packaged fresh empty-DB bootstrap succeeds and still checks receipt hashes and timestamps", async () => database(async (db, env) => {
      assert.match(await helm(env), /empty database detected; applying current schema snapshot/)
      await receipts(db)
      await db.query(`UPDATE \`${journalTable}\` SET hash=? WHERE created_at=?`, ["0".repeat(64), original0235.created_at])
      await rejectHelm(env, /history is not an exact hash\/timestamp prefix at receipt 235/)
      await db.query(`UPDATE \`${journalTable}\` SET hash=?, created_at=created_at+1 WHERE created_at=?`, [original0235.hash, original0235.created_at])
      await rejectHelm(env, /history is not an exact hash\/timestamp prefix at receipt 235/)
    }))

    for (const [defaults, expectedCollation] of [
      ["CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci", "utf8mb4_0900_ai_ci"],
      ["CHARACTER SET utf8mb3", "utf8mb4_unicode_ci"],
    ]) await t.test(`packaged fresh bootstrap and future migrations share the database collation: ${defaults}`, () => database(async (db, env) => {
      await helm(env)
      await db.query("CREATE TABLE future_check (id varchar(64), organization_id varchar(64))")
      await db.query("INSERT INTO organization (id, name, slug) VALUES ('fixture', 'Fixture', 'fixture')")
      await db.query("INSERT INTO future_check (id, organization_id) VALUES ('future', 'fixture')")
      assert.deepEqual(await db.query("SELECT f.id FROM future_check f JOIN organization o ON f.organization_id = o.id"), [{ id: "future" }])
      const tables = await db.query("SELECT DISTINCT table_collation AS collation FROM information_schema.TABLES WHERE table_schema = DATABASE()")
      assert.deepEqual(tables, [{ collation: expectedCollation }])
      await helm(env)
    }, defaults))

    await t.test("fresh legacy database with restricted ALTER privileges fails before creating any tables", () => database(async (db, env) => {
      const url = new URL(env.DATABASE_URL!)
      const user = `exp_utf8_${randomBytes(6).toString("hex")}`
      const password = "fixture-restricted-migration"
      await admin.query("CREATE USER ?@? IDENTIFIED BY ?", [user, accountHost, password])
      try {
        await admin.query(`GRANT CREATE, SELECT ON \`${url.pathname.slice(1)}\`.* TO ?@?`, [user, accountHost])
        url.username = user
        url.password = password
        await rejectHelm({ ...env, DATABASE_URL: url.href }, /Ask the database administrator to run ALTER DATABASE CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci/)
        assert.deepEqual(await db.query("SHOW TABLES"), [])
      } finally {
        await admin.query("DROP USER ?@?", [user, accountHost])
      }
    }, "CHARACTER SET utf8mb3"))

    await t.test("packaged .76 upgrade gates pending migrations and converts without decoding literal private-use text", () => database(async (db, env) => {
      await seed(db, 235)
      const literal = "\uE03D\uE680"
      await db.query("INSERT INTO plugin (id, organization_id, name, description, created_by_org_membership_id) VALUES ('literal', 'fixture', 'Literal', ?, 'fixture')", [literal])
      const readLiteral = () => db.query("SELECT HEX(description) AS bytes, CHARSET(description) AS charset FROM plugin WHERE id = 'literal'")
      const bytes = Buffer.from(literal).toString("hex").toUpperCase()
      await rejectHelm(env, /--set migrations.writersStoppedForUtf8mb4=true/)
      await receipts(db, 235)
      assert.deepEqual(await readLiteral(), [{ bytes, charset: "utf8mb3" }])
      await helm({ ...env, DEN_DB_UTF8MB4_WRITERS_STOPPED: "1" })
      await receipts(db)
      assert.deepEqual(await readLiteral(), [{ bytes, charset: "utf8mb4" }])
    }, "CHARACTER SET utf8mb3"))

    async function restrictedAccounts(db: Executor, env: NodeJS.ProcessEnv) {
      const root = await import("../dist/index.js")
      const { PluginTable } = await import("../dist/schema.js")
      const url = new URL(env.DATABASE_URL!)
      const schema = url.pathname.slice(1)
      const migrator = `${schema}_m`
      const runtime = `${schema}_r`
      const createdUsers: string[] = []
      try {
        await admin.query("CREATE USER ?@? IDENTIFIED BY ?", [migrator, accountHost, "fixture-migration"])
        createdUsers.push(migrator)
        await admin.query("CREATE USER ?@? IDENTIFIED BY ?", [runtime, accountHost, "fixture-runtime"])
        createdUsers.push(runtime)
        await admin.query(`GRANT ALL ON \`${schema}\`.* TO ?@?`, [migrator, accountHost])
        url.username = migrator
        url.password = "fixture-migration"
        const migrationEnv = { ...env, DATABASE_URL: url.href }
        const migrationConnection = await mysql.createConnection(url.href)
        try {
          await helm(migrationEnv)
          for (const table of ["config_object", "plugin", "marketplace", "den_instance"]) {
            await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${schema}\`.\`${table}\` TO ?@?`, [runtime, accountHost])
          }
          url.username = runtime
          url.password = "fixture-runtime"
          const { client, db: applicationDb } = root.createDenDb({ databaseUrl: url.href, mode: "mysql" })
          assert.ok("end" in client)
          const probe = () => root.probeSupplementaryTextStorage(client)
          const marker = "`__openwork_supplementary_text_repair`"
          try {
            await assert.rejects(client.query(`SELECT 1 FROM ${marker} LIMIT 1`), { errno: 1142 })
            assert.deepEqual(await probe(), [])
            await admin.query(`REVOKE SELECT ON \`${schema}\`.den_instance FROM ?@?`, [runtime, accountHost])
            await assert.rejects(probe, { errno: 1142, code: "ER_TABLEACCESS_DENIED_ERROR" })
            await admin.query(`GRANT SELECT ON \`${schema}\`.den_instance TO ?@?`, [runtime, accountHost])

            // Model an upgraded legacy column and verify the packaged schema's
            // actual driver mapping, not a helper or a test-defined column.
            await db.query("ALTER TABLE plugin MODIFY description text CHARACTER SET utf8mb3 NULL")
            assert.deepEqual(await probe(), ["plugin.description"])
            root.setSupplementaryTextFolding(true)
            const emoji = "Launch 🚀"
            const pluginId = createDenTypeId("plugin")
            await applicationDb.insert(PluginTable).values({
              id: pluginId, organizationId: createDenTypeId("organization"), name: "Launch", description: emoji,
              createdByOrgMembershipId: createDenTypeId("member"),
            })
            const readHex = () => db.query("SELECT HEX(description) AS bytes FROM plugin WHERE id = ?", [pluginId])
            const stored = [{ bytes: Buffer.from(root.foldSupplementaryCharacters(emoji)).toString("hex").toUpperCase() }]
            assert.deepEqual(await readHex(), stored)

            const interrupted: Executor = { async query(sql, args) {
              if (sql.startsWith("CREATE TABLE") && sql.includes(marker)) {
                await assert.rejects(probe, { code: "SUPPLEMENTARY_TEXT_REPAIR_INCOMPLETE" })
                throw new Error("fixture interrupted before marker DDL")
              }
              const [rows] = await migrationConnection.query(sql, args)
              return Array.isArray(rows) ? rows.filter(record) : []
            } }
            await assert.rejects(root.ensureSupplementaryTextColumns(interrupted, { writersStopped: true }), /could not record/)
            await assert.rejects(probe, { code: "SUPPLEMENTARY_TEXT_REPAIR_INCOMPLETE" })
            await helm({ ...migrationEnv, DEN_DB_UTF8MB4_WRITERS_STOPPED: "1" })
            assert.deepEqual(await probe(), [])
            root.setSupplementaryTextFolding(false)
            assert.deepEqual(await readHex(), stored)
            const [row] = await applicationDb.select({ description: PluginTable.description }).from(PluginTable).where(eq(PluginTable.id, pluginId))
            assert.equal(row?.description, emoji)

            // Simulate an interrupted upgrade from a build with only the old,
            // empty marker. Neither its absence in filtered metadata nor an
            // uninitialized control row can be accepted as clearance.
            await db.query("DELETE FROM den_instance WHERE singleton = 'text-repair'")
            await db.query(`CREATE TABLE ${marker} (id tinyint PRIMARY KEY, mode_charset_only tinyint NOT NULL DEFAULT 1)`)
            assert.deepEqual(await db.query(`SELECT id FROM ${marker}`), [])
            const [visible] = await client.query("SHOW TABLES LIKE '__openwork_supplementary_text_repair'")
            assert.deepEqual(visible, [])
            await assert.rejects(probe, { code: "SUPPLEMENTARY_TEXT_REPAIR_STATE_UNKNOWN" })
            await rejectHelm(migrationEnv, /requires stopped writers/)
            await assert.rejects(probe, { code: "SUPPLEMENTARY_TEXT_REPAIR_INCOMPLETE" })
            await helm({ ...migrationEnv, DEN_DB_UTF8MB4_WRITERS_STOPPED: "1" })
            assert.deepEqual(await probe(), [])
            assert.deepEqual(await readHex(), stored)
          } finally {
            root.setSupplementaryTextFolding(false)
            await client.end()
          }
        } finally {
          await migrationConnection.end()
        }
      } finally {
        for (const user of createdUsers) await admin.query("DROP USER IF EXISTS ?@?", [user, accountHost])
      }
    }
    await t.test(restrictedCase, () => database(restrictedAccounts))

    await t.test("packaged bootstrap refuses to convert without an explicit writer acknowledgement", async () => database(async (db, env) => {
      await helm(env)
      await db.query("ALTER TABLE plugin MODIFY description text CHARACTER SET utf8mb3 NULL")
      await assert.rejects(helm(env), (error: unknown) => {
        assert.ok(record(error))
        assert.match(String(error.stderr), /requires stopped writers/)
        return true
      })
      const metadata = "SELECT character_set_name AS charset, collation_name AS collation FROM information_schema.COLUMNS WHERE table_schema = DATABASE() AND table_name = 'plugin' AND column_name = 'description'"
      assert.equal((await db.query(metadata))[0]?.charset, "utf8mb3")
      await helm({ ...env, DEN_DB_UTF8MB4_WRITERS_STOPPED: "1" })
      assert.deepEqual(await db.query(metadata), [{ charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci" }])
      await receipts(db)
    }, "CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"))

    await t.test("packaged upgrade tolerates missing tables in preflight but rejects a target predating the repair control table", () => database(async (db, env, disconnect) => {
      await seed(db, 10)
      await receipts(db, 10)
      assert.deepEqual(await db.query("SHOW TABLES LIKE 'marketplace'"), [])
      await disconnect()
      const fixtureDir = mkdtempSync(path.join(packageDir, "dist/.bootstrap-0097-"))
      try {
        const scripts = path.join(fixtureDir, "scripts")
        const drizzle = path.join(fixtureDir, "drizzle")
        const meta = path.join(drizzle, "meta")
        mkdirSync(scripts)
        mkdirSync(meta, { recursive: true })
        const script = path.join(scripts, "bootstrap.js")
        copyFileSync(bootstrap, script)
        const entries = journal.entries.slice(0, 97)
        for (const { tag } of entries) copyFileSync(path.join(folder, `${tag}.sql`), path.join(drizzle, `${tag}.sql`))
        for (const name of ["0096_snapshot.json", "0097_snapshot.json"]) copyFileSync(path.join(folder, "meta", name), path.join(meta, name))
        writeFileSync(path.join(meta, "_journal.json"), JSON.stringify({ ...journal, entries }))
        await assert.rejects(run(process.execPath, [script], { cwd: packageDir, env: { ...env, DEN_DB_0097_WRITERS_STOPPED: "1" }, timeout: 60_000 }), (error: unknown) => {
          assert.ok(record(error))
          assert.equal(error.code, 1)
          assert.match(String(error.stdout), /ensuring schema repairs/)
          assert.match(String(error.stderr), /den_instance.*doesn.t exist/)
          return true
        })
        await receipts(db, 97)
        assert.equal((await db.query("SHOW TABLES LIKE 'marketplace'")).length, 1)
        assert.deepEqual(await supplementaryTextColumnsWithoutUtf8mb4(db), [])
      } finally {
        rmSync(fixtureDir, { recursive: true, force: true })
      }
    }, "CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"))

    await t.test("empty local utf8mb3 database writes nothing without acknowledgement and succeeds on retry", () => database(async (db) => {
      const comparisonSnapshots = new Set(["0078", "0146", "0147", plan.at(-1)?.tag.slice(0, 4)])
      const localPlan = plan.map((entry) => {
        const number = entry.tag.slice(0, 4)
        return comparisonSnapshots.has(number)
          ? { ...entry, snapshot: JSON.parse(readFileSync(path.join(folder, `meta/${number}_snapshot.json`), "utf8")) }
          : entry
      })
      await assert.rejects(migrateLocalDatabase(db, localPlan), /DEN_DB_UTF8MB4_WRITERS_STOPPED=1.*no schema or migration state was written/)
      assert.deepEqual(await db.query("SHOW TABLES"), [])
      await migrateLocalDatabase(db, localPlan, false, { writersStopped: true })
      await receipts(db)
      assert.deepEqual(await db.query(`SELECT * FROM \`${stateTable}\``), [])
      assert.deepEqual(await supplementaryTextColumnsWithoutUtf8mb4(db), [])
    }, "CHARACTER SET utf8mb3"))

    await t.test("the local runner still refuses an interrupted upgrade rather than resume", async () => database(async (db) => {
      await seed(db)
      await inject(db, 235, 0)
      await db.query(`CREATE TABLE \`${stateTable}\` (id int PRIMARY KEY, step varchar(255) NOT NULL)`)
      await db.query(`INSERT INTO \`${stateTable}\` VALUES (1, '0235_managed_opencode_config')`)
      await assert.rejects(migrateLocalDatabase(db, plan), /prior local migration\/repair was interrupted/)
      await receipts(db, 234)
      assert.deepEqual(await db.query(`SELECT step FROM \`${stateTable}\``), [{ step: "0235_managed_opencode_config" }])
    }))

    await t.test("Cloud reports a safe cause code without connection settings", async () => database(async (_db, env) => {
      const invalid = new URL(env.DATABASE_URL!)
      invalid.username = "fixture_rejected_user"
      invalid.password = "fixture_rejected_password"
      await assert.rejects(run("pnpm", ["db:migrate"], {
        cwd: packageDir, env: { ...env, DATABASE_URL: invalid.href }, timeout: 60_000,
      }), (error: unknown) => {
        assert.ok(record(error))
        assert.match(String(error.stderr), /Could not open the migration connection \(cause code: ER_ACCESS_DENIED_ERROR\)/)
        assert.doesNotMatch(String(error.stderr), /mysql:\/\/|fixture_rejected_(?:user|password)/)
        return true
      })
    }))

    await t.test("Cloud db:migrate script recovers a partial 0235 then runs repairs and permissions", async () => database(async (db, env) => {
      await seed(db)
      await inject(db, 235, 0, 1, 2, 4)
      const { stdout } = await run("pnpm", ["db:migrate"], { cwd: packageDir, env, timeout: 60_000 })
      assert.deepEqual(skipped(stdout, 235), [0, 1, 2, 4])
      assert.match(stdout, /permission sets reconciled:/)
      // 0242's agent_id fields are added by the existing schema repair step, not the journal.
      assert.equal((await db.query("SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='cloud_coding_push_approval' AND COLUMN_NAME='agent_id'")).length, 1)
      await receipts(db)
    }))
  } finally { await admin.end() }
})
