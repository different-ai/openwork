import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { inspectMigration } from "../src/migration-hygiene.ts"
import { supersededMigrationHashes } from "./superseded-migrations.ts"

const journalPath = "meta/_journal.json"
const folder = fileURLToPath(new URL("../drizzle/", import.meta.url))

type JournalEntry = { tag: string; idx: number; when: number }
function journal(json: string): JournalEntry[] {
  return JSON.parse(json).entries
}

function git(...args: string[]) {
  return execFileSync("git", args, { cwd: folder, stdio: ["ignore", "pipe", "pipe"] })
}

function gitPaths(...args: string[]) {
  return git(...args).toString("utf8").split("\0").filter(Boolean)
}

function hash(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex")
}

function lint() {
  const explicitBase = process.env.DEN_DB_MIGRATION_BASE
  let base: string
  try {
    base = (explicitBase
      ? git("rev-parse", "--verify", "--end-of-options", `${explicitBase}^{commit}`)
      : git("merge-base", "HEAD", "--", "origin/dev")).toString("utf8").trim()
  } catch {
    console.error(`Cannot find the migration comparison base (${explicitBase || "origin/dev"}). Fetch the target branch and its history for local comparisons, or fetch the PR base commit and set DEN_DB_MIGRATION_BASE to its SHA.`)
    process.exit(1)
  }
  const oldEntries = journal(git("show", `${base}:./${journalPath}`).toString("utf8"))
  const oldJournal = new Map(oldEntries.map((entry) => [`${entry.tag}.sql`, entry]))
  const newEntries = journal(readFileSync(join(folder, journalPath), "utf8"))
  const newJournal = new Map(newEntries.map((entry) => [`${entry.tag}.sql`, entry]))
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
  let previousWhen = Math.max(-Infinity, ...oldEntries.map((entry) => entry.when))
  let expectedIndex = Math.max(-1, ...oldEntries.map((entry) => entry.idx)) + 1
  const seen = new Set<string>()
  for (const [position, entry] of newEntries.entries()) {
    const file = `${entry.tag}.sql`
    if (seen.has(file)) issues.push(`${file}: The Drizzle journal lists this migration more than once.`)
    seen.add(file)
    if (!current.has(file)) issues.push(`${file}: The Drizzle journal references a missing SQL file.`)
    if (oldJournal.has(file)) continue
    if (position < oldEntries.length || entry.idx !== expectedIndex) {
      issues.push(`${file}: Append new Drizzle journal entries in contiguous index order (expected idx ${expectedIndex}, got ${entry.idx}).`)
    }
    if (!Number.isSafeInteger(entry.when) || entry.when <= previousWhen) {
      issues.push(`${file}: Drizzle journal timestamp (when ${entry.when}) must be strictly greater than ${previousWhen}, or upgrades can skip this migration.`)
    }
    if (Number.isSafeInteger(entry.when)) previousWhen = Math.max(entry.when, previousWhen)
    expectedIndex++
  }
  for (const file of changed) {
    if (!existing.has(file)) continue
    if (!current.has(file)) {
      issues.push(`${file}: Do not remove or rename committed SQL. Add a new migration instead.`)
      continue
    }
    const priorHash = hash(git("show", `${base}:./${file}`))
    if (hash(readFileSync(join(folder, file))) === priorHash) continue
    const entry = oldJournal.get(file)
    if (!entry) {
      issues.push(`${file}: Do not edit committed SQL without a matching Drizzle receipt. Add a new migration instead.`)
    } else if (!supersededMigrationHashes[entry.when]?.includes(priorHash)) {
      issues.push(`${file}: Committed SQL changed. Prefer a new migration. For a schema-equivalent edit, register the prior SHA-256 ${priorHash} under journal timestamp ${entry.when} in scripts/superseded-migrations.ts.`)
    }
  }
  for (const file of current) {
    if (existing.has(file)) continue
    const { issues: hygiene } = inspectMigration(readFileSync(join(folder, file), "utf8"))
    for (const issue of hygiene) {
      issues.push(`${file}: ${issue} Fix the SQL manually, or for an unpublished generated migration remove the SQL, its journal entry and snapshot, then rerun pnpm --dir ee/packages/den-db db:generate.`)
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
