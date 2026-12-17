import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { address, bucket, eventually, fleet, needs, url } from "../../../packages/cell-host/test/local/fixture/harness.mjs"
import { createBucketClient } from "../../../packages/cell-host/src/s3.mjs"

const secret = () => randomBytes(32).toString("hex")
const required = await needs("WORKERD_BIN", "RUSTFS_BIN")
test("self-hosted runner on a two-node fleet", { skip: required }, async t => {
  const f = await fleet(t)
  const vars = join(f.root, "vars.json")
  writeFileSync(vars, JSON.stringify({ HEADLESS_FILES: "off" }))
  execFileSync(process.execPath, ["--import", "tsx", "scripts/celld-bundle.ts", f.bundle, vars], { cwd: new URL("../", import.meta.url) })
  const env = {
    ...f.env, CELL_HOST_BUCKET: bucket, POD_IP: "127.0.0.1", RUNNER_BUNDLE: f.bundle,
    HEADLESS_API_TOKEN: secret(), HEADLESS_GRANT_KEY: secret(), HEADLESS_DEN_CALLBACK_TOKEN: secret(),
    HEADLESS_MODEL: "test", HEADLESS_MODEL_PROTOCOL: "openai", HEADLESS_MODEL_BASE_URL: url(18900),
    HEADLESS_S3_BUCKET: "runner-files", CELL_TRANSFER_TOKEN: secret(),
  }
  await createBucketClient({ bucket: "s3://runner-files", env }).createBucket()
  const launch = async port => {
    const proc = f.start(process.execPath, [join(import.meta.dirname, "self-host-workerd.mjs")], {
      ...env, HEADLESS_PORT: String(port), PEER_PORT: String(port + 10),
    })
    await proc.checkReady(() => f.command("ready", "--cluster-addr", address(port + 10), "--url", url(port), "--timeout-ms", "15000"))
    await eventually(async () => assert.equal((await fetch(url(port) + "/health")).status, 200))
    return proc
  }
  await Promise.all([launch(18931), launch(18932)])
})
