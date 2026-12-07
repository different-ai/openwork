import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test, { type TestContext } from "node:test"
import { fileURLToPath } from "node:url"

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "den-db-hygiene-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, "ee/packages/den-db")
  function path(file: string) { return join(cwd, file) }
  function write(file: string, content: string) {
    mkdirSync(dirname(path(file)), { recursive: true })
    writeFileSync(path(file), content)
  }
  write("package.json", '{"type":"module"}')
  for (const file of ["scripts/generate-migrations.ts", "scripts/lint-migrations.ts", "src/migration-hygiene.ts"]) {
    mkdirSync(dirname(path(file)), { recursive: true })
    copyFileSync(new URL(`../${file}`, import.meta.url), path(file))
  }
  symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), path("node_modules"), "junction")
  function run(script: string, args: string[] = [], env = process.env, workingDirectory = cwd, packageDirectory = cwd) {
    const result = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), join(packageDirectory, `scripts/${script}.ts`), ...args], { cwd: workingDirectory, env, encoding: "utf8" })
    if (result.error) throw result.error
    return { status: result.status, output: result.stdout + result.stderr }
  }
  function git(...args: string[]) {
    return execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: root, encoding: "utf8" }).trim()
  }
  return { root, cwd, write, read: (file: string) => readFileSync(path(file), "utf8"), path, git, run }
}

const marker = "--> statement-breakpoint\n"

test("lint checks Git's exact historical bytes and only applies hygiene rules to new migrations", async (t) => {
  const { write, path, git, run } = fixture(t)
  const tag = "0251_historical"
  const sql = "CREATE TABLE `old` (`id` int);\r\n"
  const when = 1796345137787
  const onBase = { idx: 252, tag: "0252_on_base", when: when + 1 }
  const historical = { idx: 251, tag, when }
  const journal = (...entries: { tag: string; when: number; idx: number }[]) => write("drizzle/meta/_journal.json", JSON.stringify({ entries }))
  const allow = (at: number, hash: string) => write("scripts/superseded-migrations.ts", `export const supersededMigrationHashes = { ${at}: [${JSON.stringify(hash)}] }`)
  const oldFile = `drizzle/${tag}.sql`
  const candidate = `drizzle/${onBase.tag}.sql`
  const clean = "CREATE TABLE IF NOT EXISTS `new` (`id` int, INDEX `idx` (`id`));"
  write(oldFile, sql)
  write(candidate, clean.replace(" IF NOT EXISTS", ""))
  journal(historical, onBase)
  allow(when, "0".repeat(64))
  git("init", "-q")
  git("config", "core.autocrlf", "false")
  git("add", "ee/packages/den-db/drizzle")
  git("commit", "-qm", "baseline")
  const base = git("rev-parse", "HEAD")
  git("update-ref", "refs/remotes/origin/dev", base)
  const lint = () => run("lint-migrations", [], { ...process.env, DEN_DB_MIGRATION_BASE: "" })
  const hash = createHash("sha256").update(sql).digest("hex")

  await t.test("does not apply new SQL hygiene rules to any migration on the base", () => {
    const result = lint()
    assert.equal(result.status, 0, result.output)
  })
  await t.test("ignores a tracked mode-only change with identical SQL bytes", () => {
    git("config", "core.fileMode", "true")
    chmodSync(path(oldFile), 0o755)
    try {
      assert.match(git("diff", "--summary", base), /mode change 100644 => 100755/)
      const result = lint()
      assert.equal(result.status, 0, result.output)
    } finally {
      chmodSync(path(oldFile), 0o644)
    }
  })
  await t.test("lints an untracked SQL file regardless of its numeric prefix", () => {
    const added = "drizzle/0250_untracked.sql"
    write(added, "CREATE TABLE `new` (`id` int);")
    const result = lint()
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /0250_untracked\.sql.*IF NOT EXISTS.*db:generate/)
    rmSync(path(added))
  })
  await t.test("lints all three hygiene rules against an explicit PR base", () => {
    const tag = "0253_new"
    journal(historical, onBase, { tag, idx: 253, when: when + 2 })
    const file = `drizzle/${tag}.sql`
    write(file, [
      "CREATE TABLE `newer` (`id` int);",
      "CREATE INDEX `idx` ON `newer` (`id`);",
      "ALTER TABLE `older` ADD `a` int;",
      "ALTER TABLE `older` ADD `b` int;",
    ].join(marker))
    git("add", "ee/packages/den-db/drizzle")
    git("commit", "-qm", "PR changes")
    const result = run("lint-migrations", [], { ...process.env, DEN_DB_MIGRATION_BASE: base })
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /0253_new\.sql.*IF NOT EXISTS/)
    assert.match(result.output, /0253_new\.sql.*standalone CREATE INDEX/)
    assert.match(result.output, /0253_new\.sql.*atomic ALTER TABLE/)
    write(file, [
      "CREATE TABLE IF NOT EXISTS `newer` (`id` int, INDEX `idx` (`id`));",
      "CREATE INDEX `external` ON `older` (`id`);",
      "ALTER TABLE `older` ADD `a` int, ADD COLUMN `b` int;",
    ].join(marker))
    const patched = lint()
    assert.equal(patched.status, 0, patched.output)
  })
  await t.test("requires the prior SHA-256 at the exact journal timestamp for a historical edit", () => {
    write(oldFile, "-- schema-equivalent edit\n" + sql.replace("\r\n", "\n"))
    for (const [at, digest] of [[when, "0".repeat(64)], [when + 1, hash]] as const) {
      allow(at, digest)
      const result = lint()
      assert.equal(result.status, 1, result.output)
      assert.match(result.output, new RegExp(`0251_historical\\.sql.*${hash}.*${when}.*superseded-migrations\\.ts`))
      assert.doesNotMatch(result.output, /needs IF NOT EXISTS/)
    }
    allow(when, hash)
    const result = lint()
    assert.equal(result.status, 0, result.output)
  })
  await t.test("checks only the prior receipt for edits to migrations already on the base", () => {
    const original = clean.replace(" IF NOT EXISTS", "")
    write(candidate, "-- schema-equivalent edit\n" + original)
    const result = lint()
    assert.equal(result.status, 1, result.output)
    assert.doesNotMatch(result.output, /0252_on_base\.sql.*IF NOT EXISTS/)
    assert.match(result.output, /0252_on_base\.sql.*prior SHA-256/)
    write(candidate, original)
  })
  await t.test("rejects equal or decreasing journal timestamps and gaps in new indexes", () => {
    const first = { idx: 253, tag: "0253_new", when: onBase.when }
    const second = { idx: 255, tag: "0255_skipped_idx", when: onBase.when + 4 }
    const third = { idx: 255, tag: "0255_regressed_when", when: onBase.when + 3 }
    for (const entry of [second, third]) write(`drizzle/${entry.tag}.sql`, "SELECT 1;")
    journal(historical, onBase, first, second, third)
    const result = lint()
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /0253_new\.sql.*timestamp.*strictly greater/)
    assert.match(result.output, /0255_skipped_idx\.sql.*expected idx 254, got 255/)
    assert.match(result.output, new RegExp(`0255_regressed_when\\.sql.*timestamp.*strictly greater than ${second.when}`))
    for (const entry of [second, third]) rmSync(path(`drizzle/${entry.tag}.sql`))
    journal(historical, onBase, { ...first, when: onBase.when + 1 })
  })
  await t.test("rejects a changed journal timestamp and removal of committed SQL", () => {
    journal({ ...historical, when: when + 3 }, onBase, { idx: 253, tag: "0253_new", when: when + 2 })
    rmSync(path(oldFile))
    const result = lint()
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /0251_historical\.sql.*timestamp/)
    assert.match(result.output, /0251_historical\.sql.*missing SQL/)
  })
  await t.test("fails closed instead of silently skipping history when the base is missing", () => {
    const result = run("lint-migrations", [], { ...process.env, DEN_DB_MIGRATION_BASE: "missing-base" })
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /Cannot find the migration comparison base.*missing-base/)
    assert.equal(result.output.trim().split("\n").length, 1)
  })
})

test("lints against a directly fetched base SHA in a depth-one checkout without a merge base", (t) => {
  const { root, write, git, run } = fixture(t)
  write("scripts/superseded-migrations.ts", "export const supersededMigrationHashes = {}")
  const first = { idx: 1, tag: "0001_base", when: 1 }
  const next = { idx: 2, tag: "0002_new", when: 2 }
  write("drizzle/0001_base.sql", "CREATE TABLE `old` (`id` int);")
  write("drizzle/meta/_journal.json", JSON.stringify({ entries: [first] }))
  git("init", "-q")
  git("add", "ee/packages/den-db/package.json", "ee/packages/den-db/scripts", "ee/packages/den-db/src", "ee/packages/den-db/drizzle")
  git("commit", "-qm", "baseline")
  const base = git("rev-parse", "HEAD")
  write("drizzle/0002_new.sql", "CREATE TABLE `fresh` (`id` int);")
  write("drizzle/meta/_journal.json", JSON.stringify({ entries: [first, next] }))
  git("add", "ee/packages/den-db/drizzle")
  git("commit", "-qm", "PR merge checkout")
  git("clone", "-q", "--no-local", "--depth=1", root, "shallow")
  git("-C", "shallow", "fetch", "-q", "--no-tags", "--depth=1", "origin", base)
  assert.equal(git("-C", "shallow", "rev-parse", "--is-shallow-repository"), "true")
  assert.throws(() => git("-C", "shallow", "merge-base", "HEAD", base), { status: 1 })
  const cwd = join(root, "shallow/ee/packages/den-db")
  const lint = () => run("lint-migrations", [], { ...process.env, DEN_DB_MIGRATION_BASE: base }, cwd, cwd)
  const result = lint()
  assert.equal(result.status, 1, result.output)
  assert.match(result.output, /0002_new\.sql.*IF NOT EXISTS/)
  assert.doesNotMatch(result.output, /Cannot find the migration comparison base|0001_base\.sql/)
  writeFileSync(join(cwd, "drizzle/0002_new.sql"), "CREATE TABLE IF NOT EXISTS `fresh` (`id` int);")
  const patched = lint()
  assert.equal(patched.status, 0, patched.output)
})

test("db:generate normalizes real Drizzle output, but never rewrites existing SQL on change or no-op", (t) => {
  const { root, write, read, path, run } = fixture(t)
  write("drizzle.config.ts", 'import { defineConfig } from "drizzle-kit"; export default defineConfig({ dialect: "mysql", schema: "./schema.ts", out: "./drizzle" })')
  const imports = 'import { mysqlTable, int, index } from "drizzle-orm/mysql-core";'
  write("schema.ts", `${imports}\nexport const existing = mysqlTable("existing", { id: int("id") })`)
  mkdirSync(path("drizzle"))
  const baseline = run("generate-migrations", ["--name", "baseline"], process.env, root)
  assert.equal(baseline.status, 0, baseline.output)
  const oldFile = "drizzle/0000_baseline.sql"
  assert.match(read(oldFile), /CREATE TABLE IF NOT EXISTS `existing`/)
  const historicalSql = "CREATE TABLE `existing` (`id` int);\n"
  write(oldFile, historicalSql)
  write("schema.ts", `${imports}
    export const existing = mysqlTable("existing", { id: int("id"), a: int("a"), b: int("b") }, (t) => [index("existing_a").on(t.a)])
    export const added = mysqlTable("added", { a: int("a"), b: int("b") }, (t) => [index("added_ab").on(t.a, t.b)])
  `)
  const next = run("generate-migrations", ["--name", "next"])
  assert.equal(next.status, 0, next.output)
  const generated = read("drizzle/0001_next.sql")
  assert.match(generated, /CREATE TABLE IF NOT EXISTS `added`/)
  assert.match(generated, /\n\tINDEX `added_ab`\s*\(`a`,`b`\)/)
  assert.match(generated, /CREATE INDEX `existing_a` ON `existing`\s*\(`a`\)/)
  assert.match(generated, /ALTER TABLE `existing` ADD `a` int,\s*ADD `b` int/)
  assert.equal((generated.match(/ALTER TABLE `existing`/g) ?? []).length, 1)
  assert.equal(read(oldFile), historicalSql)
  const noop = run("generate-migrations")
  assert.equal(noop.status, 0, noop.output)
  assert.deepEqual(readdirSync(path("drizzle")).sort(), ["0000_baseline.sql", "0001_next.sql", "meta"])
  assert.equal(read(oldFile), historicalSql)
  assert.equal(read("drizzle/0001_next.sql"), generated)
})
