import { readFile } from "node:fs/promises"
import { parseArgs } from "node:util"
import { z } from "zod"

const usage = `usage:
  cell-move pull   --to <origin> --to-token-env <NAME> [--ids-file cells.txt] [--concurrency 4] [--json] [id ...]
  cell-move status --at <origin> --token-env <NAME> [--ids-file cells.txt] [--json] [id ...]

pull asks the host at --to to take each cell over from its peer. Ids are 64-hex HeadlessCell ids, one per line in
--ids-file (from \`cell-host cells\` or \`celld cell list\`), or as arguments. A busy cell (a reply running) is reported
and left where it is: run the command again later. Exit status 1 means at least one cell failed.`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    to: { type: "string" }, at: { type: "string" }, "to-token-env": { type: "string" }, "token-env": { type: "string" },
    "ids-file": { type: "string" }, concurrency: { type: "string", default: "4" }, json: { type: "boolean", default: false },
  },
})
const [command, ...rest] = positionals
const origin = command === "pull" ? values.to : values.at
const tokenName = command === "pull" ? values["to-token-env"] : values["token-env"]
const token = tokenName ? process.env[tokenName] : undefined
if ((command !== "pull" && command !== "status") || !origin || !token || token.length < 32) {
  console.error(usage)
  process.exit(64)
}
const base = new URL(origin).origin
const fromFile = values["ids-file"] ? (await readFile(values["ids-file"], "utf8")).split("\n") : []
const ids = [...new Set([...fromFile, ...rest].map((line) => line.trim().replace(/^HeadlessCell:/, "").toLowerCase()).filter((line) => line && !line.startsWith("#")))]
const invalid = ids.filter((id) => !/^[0-9a-f]{64}$/.test(id))
if (invalid.length) {
  console.error(`not a 64-hex cell id: ${invalid.slice(0, 3).join(", ")}`)
  process.exit(64)
}
const concurrency = Math.min(16, Math.max(1, Number(values.concurrency) || 4))

const pulled = z.discriminatedUnion("state", [
  z.object({ state: z.literal("active"), gen: z.number(), digest: z.string().nullable() }),
  z.object({ state: z.literal("busy") }),
  z.object({ state: z.literal("failed"), error: z.string() }),
])
type Row = { id: string; state: string; gen?: number; digest?: string | null; error?: string; marker?: unknown }

async function one(id: string): Promise<Row> {
  const path = `${base}/cell-move/v1/cells/${id}/${command === "pull" ? "pull" : "status"}`
  try {
    const response = await fetch(path, { method: command === "pull" ? "POST" : "GET", headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(90_000) })
    const body: unknown = await response.json().catch(() => null)
    if (command === "status") return response.ok ? { id, state: "read", marker: z.object({ marker: z.unknown() }).parse(body).marker } : { id, state: "failed", error: `http_${response.status}` }
    const parsed = pulled.safeParse(body)
    if (!parsed.success) return { id, state: "failed", error: `http_${response.status}` }
    return parsed.data.state === "active" ? { id, state: "moved", gen: parsed.data.gen, digest: parsed.data.digest } : { id, ...parsed.data }
  } catch {
    return { id, state: "failed", error: "unreachable" }
  }
}

const rows: Row[] = new Array(ids.length)
let next = 0
await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, async () => {
  while (next < ids.length) {
    const index = next++
    rows[index] = await one(ids[index])
  }
}))
const count = (state: string) => rows.filter((row) => row.state === state).length
const summary = { cells: rows, moved: count("moved"), busy: count("busy"), failed: count("failed") }
const print = (line: string) => process.stdout.write(`${line}\n`)
if (values.json) print(JSON.stringify(summary))
else {
  for (const row of rows) print(`${row.id}\t${row.state}${row.gen ? `\tgen ${row.gen}` : ""}${row.error ? `\t${row.error}` : ""}${row.marker !== undefined ? `\t${JSON.stringify(row.marker)}` : ""}`)
  if (command === "pull") print(`moved ${summary.moved}, busy ${summary.busy}, failed ${summary.failed}`)
}
process.exitCode = summary.failed > 0 ? 1 : 0
