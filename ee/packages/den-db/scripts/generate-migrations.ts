import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { inspectMigration } from "../src/migration-hygiene.ts"

const args = process.argv.slice(2)
if (args.some((arg) => /^--(?:config|out)(?:=|$)/.test(arg))) {
  throw new Error("db:generate uses the package's drizzle.config.ts and drizzle output directory.")
}

const folder = fileURLToPath(new URL("../drizzle/", import.meta.url))
const before = new Set(readdirSync(folder))
const result = spawnSync(process.execPath, [
  "--conditions=development", "--import", "tsx", "./node_modules/drizzle-kit/bin.cjs",
  "generate", "--config", "drizzle.config.ts", ...args,
], { stdio: "inherit" })
if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status ?? 1)

for (const entry of readdirSync(folder, { withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith(".sql") || before.has(entry.name)) continue
  const path = join(folder, entry.name)
  const source = readFileSync(path, "utf8")
  const { sql } = inspectMigration(source)
  if (sql !== source) {
    writeFileSync(path, sql)
    process.stdout.write(`Normalized drizzle/${entry.name}\n`)
  }
  const { issues } = inspectMigration(sql)
  for (const issue of issues) console.error(`drizzle/${entry.name}: ${issue} Review and fix the generated SQL manually.`)
  if (issues.length) process.exitCode = 1
}
