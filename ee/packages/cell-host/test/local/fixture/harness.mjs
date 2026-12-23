import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { constants } from "node:fs"
import { access, copyFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { createBucketClient } from "../../../src/s3.mjs"

const exec = promisify(execFile)
const cli = fileURLToPath(new URL("../../../bin/cell-host.mjs", import.meta.url))
export const address = port => `127.0.0.1:${port}`
export const url = port => `http://${address(port)}`
export const script = "cell-host-test"
export const bucket = "s3://cell-host-tests/fleet"

export async function needs(...names) {
  for (const name of names) {
    if (!process.env[name] || !await access(process.env[name], constants.X_OK).then(() => true, () => false)) return `set ${name} to an executable for this integration test`
  }
  return false
}

export async function eventually(check, timeout = 15_000) {
  const deadline = Date.now() + timeout
  let error
  do {
    try { return await check() } catch (e) { error = e }
    await sleep(100)
  } while (Date.now() < deadline)
  throw error
}

export async function response(port, path, options) {
  return fetch(url(port) + path, { signal: AbortSignal.timeout(2000), ...options })
}
export async function text(port, path) {
  const r = await response(port, path)
  assert.equal(r.status, 200, path)
  return r.text()
}
export async function rows(port, name = "first") { return JSON.parse(await text(port, `/rows?name=${encodeURIComponent(name)}`)) }
export async function write(port, value, name = "first") {
  const r = await response(port, `/write?${new URLSearchParams({ name, value })}`, { method: "POST" })
  assert.equal(r.status, 200, "write status")
  const row = await r.json()
  assert.equal(row.value, value)
  assert.ok(Number.isSafeInteger(row.seq))
  return row
}

export async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "cell-host-test-"))
  const children = []
  t.after(async () => {
    for (const proc of children.reverse()) await proc.stop()
    await rm(root, { recursive: true, force: true })
  })
  const bundle = join(root, "bundle")
  await mkdir(bundle)
  for (const file of ["wrangler.json", "index.js"]) await copyFile(new URL(file, import.meta.url), join(bundle, file))
  const env = { HOME: root, PATH: process.env.PATH, TMPDIR: root, WORKERD_BIN: process.env.WORKERD_BIN,
    AWS_ACCESS_KEY_ID: "test-access", AWS_SECRET_ACCESS_KEY: randomBytes(24).toString("hex"),
    AWS_REGION: "us-east-1", AWS_ENDPOINT_URL: url(18910), WORKERD_CLUSTER_KEY: randomBytes(32).toString("hex"),
  }
  const workspaceEsbuild = fileURLToPath(new URL("../../../../../apps/headless-runner/node_modules/.bin/esbuild", import.meta.url))
  if (process.env.CELLD_ESBUILD) env.CELLD_ESBUILD = process.env.CELLD_ESBUILD
  else if (await access(workspaceEsbuild, constants.X_OK).then(() => true, () => false)) env.CELLD_ESBUILD = workspaceEsbuild
  env.CELLD_CLOUD = "0"
  const command = async (...args) => (await exec(process.execPath, [cli, ...args], { env, cwd: root, timeout: 30_000 })).stdout.trim()
  function start(program, args, extra = {}) {
    const child = spawn(program, args, { cwd: root, env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] })
    let log = ""
    for (const stream of [child.stdout, child.stderr]) stream.on("data", b => { log = (log + b).slice(-4000) })
    const closed = new Promise(resolve => { child.on("error", resolve); child.once("close", (code, signal) => resolve({ code, signal })) })
    const proc = {
      async stop(signal = "SIGTERM") {
        if (child.exitCode === null && !child.signalCode) child.kill(signal)
        const timer = setTimeout(() => child.kill("SIGKILL"), 10_000)
        try { return await closed } finally { clearTimeout(timer) }
      },
      async checkReady(check) {
        await Promise.race([check(), closed.then(({ code, signal }) => { throw new Error(`${program} stopped (${code ?? signal}): ${program === process.env.RUSTFS_BIN ? "RustFS startup failed" : log}`) })])
      },
    }
    children.push(proc)
    return proc
  }
  const startHost = (...args) => start(process.execPath, [cli, ...args])
  return { root, bundle, start, startHost, env, command }
}

export async function fleet(t) {
  const f = await fixture(t)
  const { env, root, bundle, command } = f
  const volume = join(root, "bucket-data")
  await mkdir(volume)
  const store = f.start(process.env.RUSTFS_BIN, ["server", "--address", address(18910), volume], {
    RUSTFS_ACCESS_KEY: env.AWS_ACCESS_KEY_ID, RUSTFS_SECRET_KEY: env.AWS_SECRET_ACCESS_KEY,
    RUSTFS_CONSOLE_ENABLE: "false", RUSTFS_CHECK_UPDATE: "false", RUSTFS_OBS_LOG_DIRECTORY: "",
  })
  await store.checkReady(() => eventually(async () => { const r = await response(18910, "/health/ready"); assert.equal(r.status, 200); await r.body?.cancel() }))
  const client = createBucketClient({ bucket, env })
  await client.createBucket()
  async function deploy(...args) { return JSON.parse(await command("deploy", bundle, "--bucket", bucket, "--json", ...args)) }
  async function node(port, ...args) {
    const dir = join(root, `node-${port}`)
    const p = f.startHost("node", "--service", script, "--bucket", bucket, "--listen", address(port), "--cluster-addr", address(port + 10), "--data-dir", dir, ...args)
    await p.checkReady(() => command("ready", "--cluster-addr", address(port + 10), "--url", url(port), "--timeout-ms", "15000"))
    assert.equal((await stat(join(dir, "node.capnp"))).mode & 0o777, 0o600)
    return { ...p, dir }
  }
  const nodes = async () => JSON.parse(await command("nodes", "--bucket", bucket, "--json"))
  const cells = async () => JSON.parse(await command("cells", "--bucket", bucket, "--script", script, "--class", "Ledger", "--json"))
  return { ...f, deploy, node, cells, nodes, client }
}
