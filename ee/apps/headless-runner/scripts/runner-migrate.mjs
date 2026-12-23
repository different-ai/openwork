import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { celldNamespaceKey } from "@openwork-ee/cell-host/identity"
import { s3BlobStore } from "../src/blobs.ts"
import { checkBackup, hash, plan, requireState, saveBackup } from "./volume-migration.mjs"
import { createBucketClient } from "../../../packages/cell-host/src/s3.mjs"

const usage = `runner-migrate inspect --source /var/data
runner-migrate backup --source /var/data --backup /backup/run1 --stopped
runner-migrate plan --backup /backup/run1
runner-migrate start|status|verify --backup /backup/run1 --to http://127.0.0.1:8795 [--canary]
runner-migrate rollback --backup /backup/run1 --restore-to /recovery/new --stopped`

function destination(origin) {
  const env = process.env
  for (const key of ["CELL_TRANSFER_TOKEN", "AWS_ENDPOINT_URL", "AWS_REGION", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "HEADLESS_S3_BUCKET", "CELL_HOST_BUCKET"]) {
    requireState(env[key], "missing " + key)
  }
  const url = new URL(origin)
  requireState(url.origin === origin && (url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))), "use an HTTPS origin or a local port-forward")
  const store = s3BlobStore({
    region: env.AWS_REGION, endpoint: env.AWS_ENDPOINT_URL, bucket: env.HEADLESS_S3_BUCKET,
    accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, forcePathStyle: true,
    createOnly: true,
  })
  const request = async (path, body) => {
    const response = await fetch(origin + path, {
      method: body ? "PUT" : "GET", body, headers: { authorization: "Bearer " + env.CELL_TRANSFER_TOKEN },
      signal: AbortSignal.timeout(120000), redirect: "error",
    })
    requireState(response.ok, "destination HTTP " + response.status + " on " + path.split("/").at(-1))
    return response.json()
  }
  return { store, request }
}

async function migrate({ cells, files }, options, command, scratch) {
  const { store, request } = destination(options.to)
  const config = await request("/cell-transfer/v1/stage")
  const env = process.env
  requireState(config.fleet === env.CELL_HOST_BUCKET && config.bucket === env.HEADLESS_S3_BUCKET &&
    config.endpoint === env.AWS_ENDPOINT_URL && config.region === env.AWS_REGION, "wrong destination storage")
  const expected = new Set(cells.map(cell => cell.id))
  const client = createBucketClient({ bucket: env.CELL_HOST_BUCKET })
  const actual = await client.cells(celldNamespaceKey("openwork-headless-runner", "HeadlessCell"))
  requireState(actual.every(id => expected.has(id)), "unexpected cells in destination fleet")
  const selected = options.canary ? cells.filter(cell => cell.family === cells[0].family) : cells
  const pending = []
  const missing = []
  for (const { id, digest } of selected) {
    const status = await request("/cell-transfer/v1/cells/" + id + "/status")
    requireState(status.marker === null, "destination has a handoff marker")
    if (status.pristine) pending.push({ id, digest })
    else requireState((await request("/cell-transfer/v1/cells/" + id + "/manifest")).digest === digest, "destination cell differs " + id)
  }
  for (const file of files) {
    const data = await store.get(file.key)
    if (data === null) missing.push(file)
    else requireState(hash(data) === file.sha256, "destination object differs")
  }
  if (command === "start") {
    for (const file of missing) {
      const data = readFileSync(join(options.backup, "volume", file.path))
      requireState(hash(data) === file.sha256, "source file changed")
      await store.put(file.key, data, file.type || "application/octet-stream")
      const stored = await store.get(file.key)
      requireState(stored && hash(stored) === file.sha256, "file readback failed")
    }
    for (const { id, digest } of pending) {
      const path = "/cell-transfer/v1/cells/" + id
      const result = await request(path + "/import", readFileSync(join(scratch, id)))
      requireState(result.digest === digest && (await request(path + "/manifest")).digest === digest, "cell readback failed " + id)
    }
  }
  const missingCells = command === "start" ? 0 : pending.length
  const missingFiles = command === "start" ? 0 : missing.length
  if (command === "verify") requireState(!missingCells && !missingFiles, "incomplete transfer")
  return { selected: selected.length, missingCells, missingFiles, complete: selected.length === cells.length && !missingCells && !missingFiles }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean" }, source: { type: "string" }, backup: { type: "string" }, to: { type: "string" },
      "restore-to": { type: "string" }, stopped: { type: "boolean" }, canary: { type: "boolean" },
    },
  })
  if (values.help) return usage
  const [command] = positionals
  requireState(positionals.length === 1 && ["inspect", "backup", "plan", "start", "verify", "status", "rollback"].includes(command), usage)
  requireState(command === "inspect" || values.backup, usage)
  requireState(!values.canary || command === "start", "--canary only applies to start")
  const scratch = mkdtempSync(join(tmpdir(), "runner-migrate-"))
  try {
    if (command === "rollback") {
      requireState(values.stopped && values["restore-to"], usage)
      checkBackup(values.backup, values["restore-to"])
      return { restored: true, trafficChanged: false }
    }
    const backup = command === "inspect" ? join(scratch, "inspection") : values.backup
    if (command === "inspect" || command === "backup") {
      requireState(values.source && (command === "inspect" || values.stopped), usage)
      saveBackup(values.source, backup)
    }
    const result = await plan(backup, scratch)
    const summary = { cells: result.cells.length, files: result.files.length, rows: result.counts }
    if (["inspect", "backup", "plan"].includes(command)) return summary
    requireState(values.to, usage)
    return { ...summary, ...await migrate(result, values, command, scratch) }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

process.umask(0o077)
try {
  const result = await main()
  console.log(typeof result === "string" ? result : JSON.stringify(result))
} catch (error) {
  const reason = error.message?.startsWith("migration: ") ? error.message : "migration failed: " + (error.code || error.name)
  console.error(reason)
  process.exitCode = 1
}
