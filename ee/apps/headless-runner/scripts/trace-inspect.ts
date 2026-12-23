import { readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { traceEventSchema, type TraceEvent } from "../src/trace/events.js"
import { renderSummary, summarizeTrace } from "../src/trace/summary.js"
import { buildTrajectories } from "../src/trace/trajectory.js"

export function inspectTrace(args: string[], readInput: (file: string) => string) {
  const [file, ...flags] = args
  const usage = { code: 2, text: "Usage: tsx scripts/trace-inspect.ts <file.jsonl|-> [--json] [--trajectory] [--now <ms>]" }
  if (!file || file.startsWith("--")) return usage
  let now: number | undefined
  let json = false
  let trajectory = false
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] === "--json") json = true
    else if (flags[i] === "--trajectory") trajectory = true
    else if (flags[i] === "--now") {
      const raw = flags[++i]
      if (!raw || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) return usage
      now = Number(raw)
    } else return usage
  }
  let input: string
  try {
    input = readInput(file)
  } catch (error) {
    const missing = error instanceof Error && "code" in error && error.code === "ENOENT"
    return { code: 2, text: missing ? "Trace file does not exist." : "Could not read trace input." }
  }
  const events: TraceEvent[] = []
  let invalidLines = 0
  for (const line of input.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      events.push(traceEventSchema.parse(JSON.parse(line)))
    } catch {
      invalidLines++
    }
  }
  const clock = now ?? events.reduce((at, e) => Math.max(at, e.ingestedAt), 0)
  if (trajectory) {
    const trajectories = buildTrajectories(events)
    return { code: 0, text: JSON.stringify(invalidLines ? { invalidLines, trajectories } : trajectories, null, 2) }
  }
  const summary = summarizeTrace(events, { now: clock })
  if (json) return { code: 0, text: JSON.stringify(invalidLines ? { invalidLines, summary } : summary, null, 2) }
  return { code: 0, text: `${invalidLines ? `Skipped invalid lines: ${invalidLines}.\n` : ""}${renderSummary(summary)}` }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const result = inspectTrace(process.argv.slice(2), file => readFileSync(file === "-" ? 0 : file, "utf8"))
  process.stdout.write(`${result.text}\n`)
  process.exitCode = result.code
}
