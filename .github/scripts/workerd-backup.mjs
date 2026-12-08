// Back up a workerd fleet. Publish the logical index last. A raw copy can race compaction.
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { aws, checkS3, fleetBucket, fleets, host, origin, required, transfer } from "./workerd-ops.mjs"

export function guard(ids, limit) {
  if (!Number.isSafeInteger(limit) || limit < 1 || !Array.isArray(ids) || ids.some((id) => !/^[a-f0-9]{64}$/.test(id)))
    throw Error("Invalid cell inventory or cell limit")
  if (new Set(ids).size !== ids.length) throw Error("Duplicate IDs in inventory")
  if (!ids.length)
    throw Error("No stored cells. Check the fleet, deployment and class; not publishing an empty archive.")
  if (ids.length > limit) throw Error(`${ids.length} cells exceeds the ${limit}-cell wake-up budget`)
}
export function orphanCount(keys, prefix) {
  const data = new Set(),
    leaders = new Set()
  for (const key of keys) {
    if (!key.startsWith(prefix)) continue
    const m = /^v1\/do\/([^/]+\/[0-9a-f]{64})\/(leader\.json|(?:log|snapshot)\/.+)$/.exec(key.slice(prefix.length))
    if (m) (m[2] === "leader.json" ? leaders : data).add(m[1])
  }
  return [...data].filter((k) => !leaders.has(k)).length
}
export async function logical({ bucket, url, script, className, root, limit, target }) {
  const ids = JSON.parse(await host("cells", "--bucket", bucket, "--script", script, "--class", className, "--json"))
  guard(ids, limit)
  const file = join(root, "ids.txt"),
    dir = join(root, "archive")
  await writeFile(file, ids.join("\n"), { mode: 0o600, flag: "wx" })
  await transfer(
    "export",
    "--from",
    origin(url),
    "--from-token-env",
    "CELL_TRANSFER_TOKEN",
    "--ids-file",
    file,
    "--out",
    dir,
    "--concurrency",
    "1",
  )
  await transfer("verify", "--in", dir, "--to", url, "--to-token-env", "CELL_TRANSFER_TOKEN", "--concurrency", "1")
  await aws("s3", "cp", dir, `${target}/logical/`, "--recursive", "--exclude", "index.json", "--only-show-errors")
  await aws("s3", "cp", join(dir, "index.json"), `${target}/logical/index.json`, "--only-show-errors")
  console.log(`Uploaded verified logical archive of ${ids.length} cells`)
}
export async function inspectOwnership(bucket, prefix) {
  const keys =
    JSON.parse(
      await aws(
        "s3api",
        "list-objects-v2",
        "--bucket",
        bucket,
        "--prefix",
        prefix + "v1/do/",
        "--query",
        "Contents[].Key",
        "--output",
        "json",
      ),
    ) ?? []
  const lost = orphanCount(keys, prefix)
  if (lost)
    throw Error(
      `${lost} object(s) with log or snapshot data but no leader.json. Fence writers and investigate before waking these objects.`,
    )
}
export async function backup(layer) {
  checkS3()
  const fleet = required("FLEET"),
    bucket = required("CELL_HOST_BUCKET"),
    source = fleetBucket(fleet, bucket)
  const dest = required("BACKUP_BUCKET")
  if (source === dest || !/^[a-z0-9][a-z0-9.-]*$/.test(dest)) throw Error("Set a separate backup bucket name")
  const target = `s3://${dest}/workerd-backups/${fleet}/${new Date().toISOString().replaceAll(":", "-")}-${randomUUID()}`
  if (layer === "raw") {
    await aws("s3", "sync", bucket + "/", target + "/raw/", "--only-show-errors", "--copy-props", "none")
    const prefix = target.slice(`s3://${dest}/`.length) + "/raw/"
    await aws("s3api", "head-object", "--bucket", dest, "--key", prefix + "v1/deploy/catalog.json")
    await inspectOwnership(dest, prefix)
    console.log("Raw disaster copy finished. Validate by restore drill; this is not a consistent snapshot.")
  } else if (layer === "logical") {
    await inspectOwnership(source, `workerd/${fleet}/`)
    const root = await mkdtemp(join(tmpdir(), "workerd-backup-"))
    try {
      await logical({
        bucket,
        url: required("FLEET_URL"),
        ...fleets[fleet],
        root,
        limit: Number(process.env.MAX_CELLS || 500),
        target,
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  } else throw Error("Expected logical or raw")
  return target
}
if (import.meta.main) await backup(process.argv[2])
