import { execFileSync } from "node:child_process"
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as sleep } from "node:timers/promises"

const env = process.env
const cli = fileURLToPath(new URL("../../../packages/cell-host/bin/cell-host.mjs", import.meta.url))
const source = env.RUNNER_BUNDLE || fileURLToPath(new URL("../dist/workerd", import.meta.url))
const bucket = env.CELL_HOST_BUCKET
for (const key of ["POD_IP", "CELL_HOST_BUCKET", "WORKERD_CLUSTER_KEY", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_ENDPOINT_URL", "AWS_REGION", "HEADLESS_S3_BUCKET", "HEADLESS_API_TOKEN"]) {
  if (!env[key]) throw new Error("Missing " + key)
}
if (new URL(bucket).hostname === env.HEADLESS_S3_BUCKET) throw new Error("Use separate fleet and file buckets")
const staged = env.RUNNER_STAGE === "1"
if (staged && env.CELL_TRANSFER_TOKEN && env.CELL_TRANSFER_TOKEN.length < 32) throw new Error("Invalid transfer token")
if ((!staged && env.CELL_TRANSFER_TOKEN) || Object.keys(env).some(key => key.startsWith("CELL_MOVE_"))) throw new Error("Remove transfer settings before starting the direct runner")
const vars = Object.fromEntries(Object.entries(env).filter(([key]) => key.startsWith("HEADLESS_") && key !== "HEADLESS_DB_PATH" && key !== "HEADLESS_PORT").sort(([a], [b]) => a.localeCompare(b)))
Object.assign(vars, {
  ...(staged ? { HEADLESS_STAGE_FLEET: bucket, CELL_TRANSFER_TOKEN: env.CELL_TRANSFER_TOKEN || "" } : {}),
  HEADLESS_FILES: "s3",
  HEADLESS_S3_ENDPOINT: env.AWS_ENDPOINT_URL,
  HEADLESS_S3_REGION: env.AWS_REGION,
  HEADLESS_S3_ACCESS_KEY_ID: env.AWS_ACCESS_KEY_ID,
  HEADLESS_S3_SECRET_ACCESS_KEY: env.AWS_SECRET_ACCESS_KEY,
  HEADLESS_S3_FORCE_PATH_STYLE: "true",
})
const dir = mkdtempSync(join(tmpdir(), "publish-"))
try {
  const config = JSON.parse(readFileSync(join(source, "wrangler.json"), "utf8"))
  copyFileSync(join(source, staged ? "stage.js" : "index.js"), join(dir, "index.js"))
  writeFileSync(join(dir, "wrangler.json"), JSON.stringify({ ...config, vars }), { mode: 0o600 })
  for (let attempt = 1; ; attempt++) {
    try {
      execFileSync(process.execPath, [cli, "deploy", dir, "--bucket", bucket, "--json"], { stdio: "inherit", timeout: 30000 })
      break
    } catch (error) {
      if (attempt === 3) throw error
      await sleep(1000 * attempt)
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
process.execve(process.execPath, [
  process.execPath, cli, "node", "--service", "openwork-headless-runner", "--bucket", bucket,
  "--listen", "0.0.0.0:" + (env.HEADLESS_PORT || "8795"),
  "--cluster-addr", env.POD_IP + ":" + (env.PEER_PORT || "7000"), "--outbound", "public,private",
  "--data-dir", mkdtempSync(join(tmpdir(), "runner-")),
], env)
