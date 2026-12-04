import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { inspectMigration } from "../src/migration-hygiene.ts"

const marker = "--> statement-breakpoint"
const packets = (...sql: string[]) => sql.join(marker + "\n")

test("guards multi-table creates and inlines indexes in source order, leaving existing-table indexes in place", () => {
  const assignment = "CREATE TABLE `assignment` (\n  `id` int,\n  `scope` varchar(24) DEFAULT ('; )')\n);\n"
  const delivery = "CREATE TABLE IF NOT EXISTS `delivery` (\n\t`id` int\n);"
  const oldIndex = "CREATE INDEX `old_idx` ON `existing` (`other`);\n"
  const source = packets(
    assignment,
    delivery,
    "CREATE UNIQUE INDEX `assignment_scope` ON `assignment` (`scope`(12) DESC,  `id`);",
    oldIndex,
    "CREATE INDEX `delivery_id` ON `delivery` (`id`);",
    "CREATE INDEX `assignment_id` ON `assignment` (`id`);\n",
  )
  const expected = packets(
    "CREATE TABLE IF NOT EXISTS `assignment` (\n  `id` int,\n  `scope` varchar(24) DEFAULT ('; )'),\n  UNIQUE INDEX `assignment_scope` (`scope`(12) DESC,  `id`),\n  INDEX `assignment_id` (`id`)\n);\n",
    "CREATE TABLE IF NOT EXISTS `delivery` (\n\t`id` int,\n\tINDEX `delivery_id` (`id`)\n);",
    oldIndex,
  )
  const { sql, issues } = inspectMigration(source)
  assert.equal(sql, expected)
  assert.equal(issues.filter((issue) => /IF NOT EXISTS/.test(issue)).length, 1)
  assert.equal(issues.filter((issue) => /standalone CREATE INDEX/.test(issue)).length, 3)
  assert.deepEqual(inspectMigration(sql), { sql, issues: [] })
})

test("preserves comments, quoted delimiters, escaped identifiers, and CRLF", () => {
  const source = [
    "/* CREATE TABLE `ignored` (`q` int); */",
    "create /* keep */ table `a``b` (",
    "\t`a` varchar(24) DEFAULT ('it''s );'), -- column note",
    "\t`b` int # last column",
    ");" + marker,
    "-- keep index note",
    "create unique INDEX `a``b_key` on `a``b` ((lower(`a`)), /* key note */ `b`);",
    "",
  ].join("\r\n")
  const { sql, issues } = inspectMigration(source)
  assert.equal(issues.length, 2)
  assert.equal(sql, [
    "/* CREATE TABLE `ignored` (`q` int); */",
    "create /* keep */ table IF NOT EXISTS `a``b` (",
    "\t`a` varchar(24) DEFAULT ('it''s );'), -- column note",
    "\t`b` int, # last column",
    "\t-- keep index note",
    "\tunique INDEX `a``b_key` ((lower(`a`)), /* key note */ `b`)",
    ");",
    "",
  ].join("\r\n"))
  assert.deepEqual(inspectMigration(sql), { sql, issues: [] })
})

test("uses Drizzle's literal breakpoint split including markers on comment lines", () => {
  const source = "-- section " + marker + "\nCREATE TABLE t (`id` int);"
  assert.equal(inspectMigration(source).sql, "-- section " + marker + "\nCREATE TABLE IF NOT EXISTS t (`id` int);")
  const noBreakpoint = "ALTER TABLE `t` ADD `a` int;\nALTER TABLE `t` ADD `b` int;"
  assert.deepEqual(inspectMigration(noBreakpoint), { sql: noBreakpoint, issues: [] })
})

test("flags indexes on new tables but does not hoist them across dependent or unknown SQL", () => {
  const create = "CREATE TABLE IF NOT EXISTS `t` (`id` int);"
  const index = "CREATE INDEX `idx` ON `t` (`id`);"
  for (const source of [
    packets(index, create),
    packets(create, "ALTER TABLE `t` ADD `extra` int;", "CREATE UNIQUE INDEX `idx` ON `t` (`extra`);"),
    packets(create, "INSERT INTO `t` VALUES (1);", index),
    packets(create, "DROP TABLE `t`;", index),
    packets(create, "RENAME TABLE `t` TO `u`;", index),
    packets(create, "CREATE INDEX `idx` USING BTREE ON `t` (`id`);"),
    packets(create, "CREATE INDEX `idx` ON `t` (`id`) INVISIBLE;"),
    packets(create, "CREATE INDEX `idx` /* keep */ ON `t` (`id`);"),
  ]) {
    const { sql, issues } = inspectMigration(source)
    assert.equal(sql, source)
    assert.equal(issues.length, 1)
    assert.match(issues[0], /standalone CREATE INDEX/)
  }
})

for (const [migration, indexes, alters] of [
  ["0233_cloud_computer_grant", ["cloud_computer_grant_organization_member"], [
    "ALTER TABLE `worker` ADD `shared_name` varchar(64);",
    "ALTER TABLE `worker` ADD CONSTRAINT `worker_org_shared_name` UNIQUE(`org_id`,`shared_name`);",
  ]],
  ["0247_org_secret_logins_and_use", ["org_secret_use_secret", "org_secret_use_member"], [
    "ALTER TABLE `org_secret` MODIFY COLUMN `secret_type` enum('mcp_header','http_header','ssh_key','cli_env','web_login') NOT NULL;",
    "ALTER TABLE `org_secret` ADD `login_username` varchar(255);",
  ]],
] as const) {
  test(`hoists indexes across the unrelated ALTER TABLE packets in ${migration}`, () => {
    const source = readFileSync(new URL(`../drizzle/${migration}.sql`, import.meta.url), "utf8")
    const { sql } = inspectMigration(source)
    const [create, ...remaining] = sql.split(marker).map((packet) => packet.trim())
    assert.match(create, /^CREATE TABLE IF NOT EXISTS/)
    for (const index of indexes) assert.ok(create.includes(`INDEX \`${index}\` (`), index)
    assert.deepEqual(remaining, alters)
    assert.deepEqual(inspectMigration(sql), { sql, issues: [] })
  })
}

test("does not hoist across ALTER TABLE packets that reference the indexed table", () => {
  const create = "CREATE TABLE IF NOT EXISTS `t` (`id` int);"
  const index = "CREATE INDEX `idx` ON `t` (`id`);"
  for (const alter of [
    "ALTER TABLE `T` ADD `extra` int;",
    "ALTER TABLE `other` RENAME TO `T`;",
    "ALTER TABLE `other` ADD CONSTRAINT `fk` FOREIGN KEY (`id`) REFERENCES `T` (`id`);",
  ]) {
    const source = packets(create, alter, index)
    const { sql, issues } = inspectMigration(source)
    assert.equal(sql, source)
    assert.equal(issues.length, 1)
    assert.match(issues[0], /Cannot hoist across statement 2: ALTER TABLE/)
    assert.ok(issues[0].includes(alter.split(" ").slice(0, 5).join(" ")))
  }
})

test("leaves FULLTEXT indexes separate for manual review", () => {
  const create = "CREATE TABLE IF NOT EXISTS `t` (`body` text);"
  const sql = packets(create, "CREATE FULLTEXT INDEX `idx` ON `t` (`body`);")
  const result = inspectMigration(sql)
  assert.equal(result.sql, sql)
  assert.equal(result.issues.length, 1)
  assert.match(result.issues[0], /index syntax cannot be rewritten safely/)
})

test("guards CREATE TABLE with table options without inlining its index", () => {
  const create = "CREATE TABLE `t` (`id` int) ENGINE=InnoDB;"
  const index = "CREATE INDEX `idx` ON `t` (`id`);"
  const { sql, issues } = inspectMigration(packets(create, index))
  assert.equal(sql, packets(create.replace("CREATE TABLE", "CREATE TABLE IF NOT EXISTS"), index))
  assert.equal(issues.length, 2)
  assert.match(issues[1], /standalone CREATE INDEX/)
})

test("coalesces long adjacent ADD runs per table, including existing multi-ADDs and column comments", () => {
  const clauses = [
    "ADD `theme` varchar(24)",
    "ADD COLUMN `issue_id` varchar(64)",
    "ADD /* review */ `report_count` int DEFAULT 0 NOT NULL",
    "ADD `resolved_at` timestamp(3)",
    "ADD `commit` varchar(40)",
    "ADD `seen_count` int DEFAULT -1 NOT NULL, ADD `state` enum('a,b','c)')",
  ]
  const sql = packets(...clauses.map((clause) => `ALTER TABLE \`group\` ${clause};`),
    "ALTER TABLE `support` ADD `first` varchar(64);",
    "-- preserve this note\nALTER TABLE `support` ADD `second` varchar(512);\n",
  )
  const expected = packets(
    `ALTER TABLE \`group\` ${clauses.join(",\n\t")};`,
    "ALTER TABLE `support` ADD `first` varchar(64),\n\t-- preserve this note\n\tADD `second` varchar(512);\n",
  )
  const result = inspectMigration(sql)
  assert.equal(result.sql, expected)
  assert.equal(result.issues.filter((issue) => /atomic ALTER TABLE/.test(issue)).length, 2)
  assert.deepEqual(inspectMigration(expected), { sql: expected, issues: [] })
})

test("does not parse unquoted constraint keywords as column names", () => {
  const left = "ALTER TABLE `t` ADD `a` int;"
  for (const word of "INDEX KEY UNIQUE PRIMARY CONSTRAINT FOREIGN FULLTEXT SPATIAL CHECK".split(" ")) {
    const sql = packets(left, `ALTER TABLE \`t\` ADD ${word} int;`)
    assert.deepEqual(inspectMigration(sql), { sql, issues: [] }, word)
  }
  const quoted = packets(left, "ALTER TABLE `t` ADD `index` int;")
  assert.equal(inspectMigration(quoted).sql, "ALTER TABLE `t` ADD `a` int,\n\tADD `index` int;")
})

test("does not coalesce across other tables, dependent DDL/DML, or unsafe ADD clauses", () => {
  const left = "ALTER TABLE `t` ADD `a` int;"
  const right = "ALTER TABLE `t` ADD `b` int;"
  for (const barrier of [
    "UPDATE `t` SET `a` = 0;",
    "CREATE TABLE IF NOT EXISTS `other` (`id` int);",
    "CREATE INDEX `idx` ON `t` (`a`);",
    "ALTER TABLE `other` ADD COLUMN `x` int;",
    "ALTER TABLE `T` ADD COLUMN `x` int;",
    "ALTER TABLE `t` MODIFY `a` bigint;",
    "ALTER TABLE `t` ADD CONSTRAINT `x` UNIQUE (`a`);",
    "ALTER TABLE `t` ADD `x` int, DROP COLUMN `c`;",
    "ALTER TABLE `t` ADD `x` int AFTER `a`;",
    "ALTER TABLE `t` ADD `x` int FIRST;",
    "ALTER TABLE `t` ADD `x` int AUTO_INCREMENT;",
    "ALTER TABLE `t` ADD `x` int AS (`a` + 1);",
    "ALTER TABLE `t` ADD `x` int DEFAULT (`a` + 1);",
    "ALTER TABLE `t` ADD `x` int REFERENCES `other` (`id`);",
    "/*!80000 ALTER TABLE `t` ADD `x` int */;",
  ]) {
    const sql = packets(left, barrier, right)
    assert.deepEqual(inspectMigration(sql), { sql, issues: [] }, barrier)
  }
  const duplicate = packets(left, "ALTER TABLE `t` ADD `A` int;")
  assert.deepEqual(inspectMigration(duplicate), { sql: duplicate, issues: [] })
})
