#!/usr/bin/env node
import { run, safeMessage } from "../src/transfer/client.mjs"

const args = process.argv.slice(2),
  json = args.includes("--json")
try {
  const summary = await run(args)
  if (json) process.stdout.write(JSON.stringify(summary) + "\n")
  else {
    for (const e of summary.errors) process.stderr.write(`${e.id}: ${e.message}\n`)
    process.stdout.write(
      `${summary.cells} cells, ${summary.tables} tables, ${summary.rows} rows, ${summary.bytes} bytes, ${summary.failures} failures\n`,
    )
  }
  if (summary.failures) process.exitCode = 1
} catch (e) {
  const error = safeMessage(e)
  process.stderr.write((json ? JSON.stringify({ error }) : error) + "\n")
  process.exitCode = 1
}
