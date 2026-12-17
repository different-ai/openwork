import { readFile } from "node:fs/promises"
import { parseArgs } from "node:util"

const usage = `usage:
  cell-move pull   --to <origin> --to-token-env <NAME> [--ids-file cells.txt] [--concurrency 4] [--json] [id ...]
  cell-move verify --at <source> --token-env <NAME> --to <destination> --to-token-env <NAME> --ids-file cells.txt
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
const destinationToken = values["to-token-env"] && process.env[values["to-token-env"]]
if ((command === "verify" && (!values.to || !destinationToken || destinationToken.length < 32)) || (command !== "verify" && command !== "pull" && command !== "status") || !origin || !token || token.length < 32) {
  console.error(usage)
  process.exit(64)
}
const base = new URL(origin).origin
const fromFile = values["ids-file"] ? (await readFile(values["ids-file"], "utf8")).split("\n") : []
const ids = [...new Set([...fromFile, ...rest].map((line) => line.trim().replace(/^HeadlessCell:/, "").toLowerCase()).filter((line) => line && !line.startsWith("#")))]
const invalid = ids.filter((id) => !/^[0-9a-f]{64}$/.test(id))
if (!ids.length || invalid.length) {
  console.error(`not a 64-hex cell id: ${invalid.slice(0, 3).join(", ")}`)
  process.exit(64)
}
const concurrency = Math.min(16, Math.max(1, Number(values.concurrency) || 4))

type Row = { id: string; state: string; gen?: number; digest?: string | null; error?: string; marker?: unknown }

function pullResult(id: string, status: number, body: unknown): Row {
  if (typeof body !== "object" || body === null || !("state" in body)) return { id, state: "failed", error: `http_${status}` }
  if (body.state === "busy") return { id, state: "busy" }
  if (body.state === "failed" && "error" in body && typeof body.error === "string") return { id, state: "failed", error: body.error }
  if (body.state === "active" && "gen" in body && typeof body.gen === "number" && "digest" in body && (typeof body.digest === "string" || body.digest === null)) {
    return { id, state: "moved", gen: body.gen, digest: body.digest }
  }
  return { id, state: "failed", error: `http_${status}` }
}

async function one(id: string): Promise<Row> {
  const path = `${base}/cell-move/v1/cells/${id}/${command === "pull" ? "pull" : "status"}`
  try {
    const response = await fetch(path, { method: command === "pull" ? "POST" : "GET", headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(90_000) })
    const body: unknown = await response.json().catch(() => null)
    if (command === "verify" && response.ok && body && typeof body === "object" && "marker" in body) {
      const source = body.marker
      const target = await fetch(new URL(new URL(path).pathname, values.to), {
        headers: { authorization: `Bearer ${destinationToken}` }, redirect: "error", signal: AbortSignal.timeout(90000),
      })
      const active = target.ok ? (await target.json()).marker : null
      if (source && typeof source === "object" && "state" in source && source.state === "moved" &&
        "gen" in source && typeof source.gen === "number" && "digest" in source && (typeof source.digest === "string" || source.digest === null) &&
        active?.state === "active" && active.gen === source.gen && active.digest === source.digest) {
        return { id, state: "verified", gen: source.gen, digest: source.digest }
      }
      return { id, state: "failed", error: "handoff_mismatch" }
    }
    if (command === "verify") return { id, state: "failed", error: "source_unavailable" }
    if (command === "pull") return pullResult(id, response.status, body)
    if (response.ok && typeof body === "object" && body !== null && "marker" in body) return { id, state: "read", marker: body.marker }
    return { id, state: "failed", error: `http_${response.status}` }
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
const summary = { cells: rows, verified: count("verified"), moved: count("moved"), busy: count("busy"), failed: count("failed") }
const print = (line: string) => process.stdout.write(`${line}\n`)
if (values.json) print(JSON.stringify(summary))
else {
  for (const row of rows) print(`${row.id}\t${row.state}${row.gen ? `\tgen ${row.gen}` : ""}${row.error ? `\t${row.error}` : ""}${row.marker !== undefined ? `\t${JSON.stringify(row.marker)}` : ""}`)
  if (command === "pull") print(`moved ${summary.moved}, busy ${summary.busy}, failed ${summary.failed}`)
}
process.exitCode = summary.failed > 0 ? 1 : 0
