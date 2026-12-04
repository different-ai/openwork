import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { inspectMigration } from "../src/migration-hygiene.ts"
import { supersededMigrationHashes } from "./superseded-migrations.ts"

const lastPreHygieneIndex = 251
const journalPath = "meta/_journal.json"
const folder = fileURLToPath(new URL("../drizzle/", import.meta.url))

type JournalEntry = { tag: string; idx: number; when: number }
function journal(json: string): Map<string, JournalEntry> {
  const entries: JournalEntry[] = JSON.parse(json).entries
  return new Map(entries.map((entry) => [`${entry.tag}.sql`, entry]))
}

function git(...args: string[]) {
  return execFileSync("git", args, { cwd: folder, stdio: ["ignore", "pipe", "pipe"] })
}

function gitPaths(...args: string[]) {
  return git(...args).toString("utf8").split("\0").filter(Boolean)
}

function lint() {
  const baseRef = process.env.DEN_DB_MIGRATION_BASE || "origin/dev"
  let base: string
  try {
    base = git("merge-base", "HEAD", "--", baseRef).toString("utf8").trim()
  } catch {
    throw new Error(`Cannot find the migration comparison base (${baseRef}). Fetch the target branch and its history, or set DEN_DB_MIGRATION_BASE to the PR base ref.`)
  }
  const oldJournal = journal(git("show", `${base}:./${journalPath}`).toString("utf8"))
  const newJournal = journal(readFileSync(join(folder, journalPath), "utf8"))
  const existing = new Set(gitPaths("ls-tree", "-z", "--name-only", base, "--", ".").filter((file) => file.endsWith(".sql")))
  const current = new Set(readdirSync(folder).filter((file) => file.endsWith(".sql")))
  const changed = gitPaths("diff", "--name-only", "--no-renames", "--relative", "-z", base, "--", ".")
  const issues: string[] = []

  for (const [file, entry] of oldJournal) {
    const next = newJournal.get(file)
    if (!next || next.when !== entry.when || next.idx !== entry.idx) {
      issues.push(`${file}: Keep the committed journal tag, index and timestamp (${entry.when}) unchanged. Add a new migration instead.`)
    }
  }
  for (const file of newJournal.keys()) {
    if (!current.has(file)) issues.push(`${file}: The Drizzle journal references a missing SQL file.`)
  }
  for (const file of changed) {
    if (!existing.has(file)) continue
    const entry = oldJournal.get(file)
    if (!current.has(file) || !entry) {
      issues.push(`${file}: Do not remove, rename or edit committed SQL without a matching Drizzle receipt. Add a new migration instead.`)
      continue
    }
    const priorBytes = new Uint8Array(git("show", `${base}:./${file}`))
    const priorHash = createHash("sha256").update(priorBytes).digest("hex")
    if (!(supersededMigrationHashes[entry.when]?.includes(priorHash))) {
      issues.push(`${file}: Committed SQL changed. Prefer a new migration. For a schema-equivalent edit, register the prior SHA-256 ${priorHash} under journal timestamp ${entry.when} in scripts/superseded-migrations.ts.`)
    }
  }
  for (const file of current) {
    const index = newJournal.get(file)?.idx ?? Number(/^(\d+)_/.exec(file)?.[1] ?? 0)
    if (index <= lastPreHygieneIndex && existing.has(file) && !(newJournal.has(file) && !oldJournal.has(file))) continue
    const { issues: hygiene } = inspectMigration(readFileSync(join(folder, file), "utf8"))
    for (const issue of hygiene) {
      issues.push(`${file}: ${issue} Run pnpm --dir ee/packages/den-db db:generate for new schema changes, or fix this SQL manually.`)
    }
  }
  if (issues.length) {
    for (const issue of issues) console.error(issue)
    process.exitCode = 1
  } else {
    process.stdout.write("Den DB migration hygiene checks passed.\n")
  }
}

lint()
