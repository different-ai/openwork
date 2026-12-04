// Restore into a fresh scratch prefix and disk, never into a live fleet. See docs/operations/workerd-fleets.md.
import { spawn } from "node:child_process"
import { once } from "node:events"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { aws, checkS3, cli, fleets, host, required, transfer } from "./workerd-ops.mjs"
import { inspectOwnership } from "./workerd-backup.mjs"

export function drillTarget(bucket) {
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(bucket)) throw Error("Set DRILL_BUCKET to a scratch bucket name, not a prefix")
  return `s3://${bucket}/workerd-drills/${randomUUID()}`
}
export async function drill(archive, bundle, raw) {
  if (!archive || !bundle) throw Error("Usage: workerd-restore-drill.mjs <archive-dir> <bundle-dir> [raw-backup-uri]")
  checkS3()
  const fleet = required("FLEET"),
    dest = required("DRILL_BUCKET"),
    target = drillTarget(dest)
  if (!Object.hasOwn(fleets, fleet)) throw Error("Unknown fleet")
  if (raw && !new RegExp(`^s3://[a-z0-9][a-z0-9.-]*/workerd-backups/${fleet}/[a-zA-Z0-9.-]+/raw$`).test(raw))
    throw Error("Not a workerd raw backup URI for this fleet")
  required("CELL_TRANSFER_TOKEN")
  const disk = await mkdtemp(join(tmpdir(), "workerd-drill-"))
  const peer = "127.0.0.1:18768",
    app = "127.0.0.1:18767",
    url = `http://${app}`
  let proc, end
  try {
    if (raw) {
      // Do not contact peers recorded in the source cluster. Keep the object leadership records for recovery.
      await aws(
        "s3",
        "sync",
        raw + "/",
        target + "/",
        "--exclude",
        "v1/nodes/*",
        "--only-show-errors",
        "--copy-props",
        "none",
      )
      await inspectOwnership(dest, target.slice(`s3://${dest}/`.length) + "/")
    } else await host("deploy", bundle, "--bucket", target)
    proc = spawn(
      process.execPath,
      [
        cli("cell-host"),
        "node",
        "--service",
        fleets[fleet].script,
        "--bucket",
        target,
        "--listen",
        app,
        "--cluster-addr",
        peer,
        "--data-dir",
        disk,
        "--outbound",
        "192.0.2.1/32",
      ],
      { stdio: "ignore" },
    )
    end = once(proc, "exit")
    await Promise.race([
      host("ready", "--cluster-addr", peer, "--url", url, "--timeout-ms", "60000"),
      end.then(() => {
        throw Error("Scratch node exited before readiness")
      }),
    ])
    const nodes = JSON.parse(await host("nodes", "--bucket", target, "--json"))
    if (nodes.length !== 1 || !nodes[0].fresh || nodes[0].address !== peer)
      throw Error("Scratch lease does not match the new node")
    const args = ["--in", archive, "--to", url, "--to-token-env", "CELL_TRANSFER_TOKEN", "--concurrency", "1"]
    if (!raw) await transfer("import", ...args)
    await transfer("verify", ...args)
    console.log(`${raw ? "Raw recovery" : "Logical restore"} matched every archived cell`)
  } finally {
    if (proc && proc.exitCode === null && !proc.signalCode) {
      proc.kill("SIGTERM")
      const timer = setTimeout(() => proc.kill("SIGKILL"), 15000)
      try {
        await end
      } finally {
        clearTimeout(timer)
      }
    }
    await rm(disk, { recursive: true, force: true })
    await aws("s3", "rm", target + "/", "--recursive", "--only-show-errors")
  }
}
if (import.meta.main) await drill(...process.argv.slice(2))
