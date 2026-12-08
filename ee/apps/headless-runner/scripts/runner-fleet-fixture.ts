import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { constants } from "node:fs"
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { promisify } from "node:util"
import { AwsClient } from "aws4fetch"
import { namespaceHash, celldNamespaceKey } from "@openwork-ee/cell-host/identity"

const app = join(import.meta.dirname, "..")
const bin = (name: string) => join(app, "node_modules/.bin", name)
const script = "openwork-headless-runner"
const className = "HeadlessCell"
const namespace = namespaceHash(celldNamespaceKey(script, className))
const address = (port: number) => `127.0.0.1:${port}`
const origin = (port: number) => `http://${address(port)}`
const exec = promisify(execFile)

export function pass(message: string) { process.stdout.write(`PASS ${message}\n`) }

export async function until(what: string, predicate: () => boolean | Promise<boolean>, ms = 60_000) {
  const start = Date.now()
  while (!await predicate()) {
    assert.ok(Date.now() - start < ms, `timed out waiting for ${what} after ${Date.now() - start}ms`)
    await sleep(80)
  }
}

async function requireFree(port: number) {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => { probe.once("error", reject); probe.listen(port, "127.0.0.1", resolve) })
  await new Promise<void>(resolve => probe.close(() => resolve()))
}

async function fixture(root: string, port: number) {
  const bucketName = "runner-fleet"
  const bucket = `s3://${bucketName}/fleet`
  const filesBucket = "runner-files"
  const credentials = { AWS_ACCESS_KEY_ID: "test-access", AWS_SECRET_ACCESS_KEY: randomBytes(24).toString("hex"), AWS_REGION: "us-east-1" }
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: root, WORKERD_BIN: process.env.WORKERD_BIN,
    CELLD_BIN: process.env.CELLD_BIN, CELLD_CLOUD: "0", CELLD_ESBUILD: bin("esbuild"),
    ...credentials,
    AWS_ENDPOINT_URL: origin(port), WORKERD_CLUSTER_KEY: randomBytes(32).toString("hex"),
  }
  const bundle = join(root, "bundle")
  const stops: Array<() => Promise<void>> = []
  const killGroups = new Set<() => void>()
  const commands = { cwd: app, env, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }
  const host = async (...args: string[]) => (await exec(bin("cell-host"), args, commands)).stdout.trim()
  function start(program: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
    const child = spawn(program, args, { env: { ...env, ...extra }, cwd: root, stdio: ["ignore", "pipe", "pipe"], detached: true })
    let log = ""
    let version = ""
    const record = (b: Buffer) => {
      log = (log + b).slice(-16_384)
      version = log.match(/cluster: serving deployment "openwork-headless-runner" at version ([a-f0-9]{64})/)?.[1] ?? version
    }
    child.stdout.on("data", record)
    child.stderr.on("data", record)
    const closed = new Promise<void>(resolve => { child.once("close", () => resolve()) })
    let spawnError: Error | undefined
    child.on("error", e => { spawnError = e })
    const signalGroup = (signal: NodeJS.Signals) => {
      if (child.pid && child.exitCode === null && !child.signalCode) process.kill(-child.pid, signal)
    }
    const kill = () => signalGroup("SIGKILL")
    killGroups.add(kill)
    void closed.then(() => killGroups.delete(kill))
    async function stop(signal: NodeJS.Signals = "SIGTERM") {
      signalGroup(signal)
      const timer = setTimeout(() => signalGroup("SIGKILL"), 20_000)
      try { await closed } finally { clearTimeout(timer) }
    }
    stops.push(stop)
    const ready = async (path: string) => until(path, async () => {
      if (spawnError) throw spawnError
      assert.ok(child.exitCode === null && !child.signalCode, `process stopped before ${path} (${child.exitCode ?? child.signalCode})`)
      return fetch(path, { signal: AbortSignal.timeout(1500) }).then(async r => { await r.body?.cancel(); return r.ok }, () => false)
    })
    return { stop, ready, version: () => version }
  }
  const signer = new AwsClient({ accessKeyId: credentials.AWS_ACCESS_KEY_ID, secretAccessKey: credentials.AWS_SECRET_ACCESS_KEY, region: env.AWS_REGION, service: "s3", retries: 0 })
  async function s3(path: string, method = "GET") {
    const r = await signer.fetch(`${origin(port)}/${path}`, { method, signal: AbortSignal.timeout(10_000) })
    assert.ok(r.ok, `S3 ${method} ${path}: ${r.status}`)
    return r
  }
  const filesVars = { HEADLESS_FILES: "s3", HEADLESS_S3_ENDPOINT: origin(port), HEADLESS_S3_BUCKET: filesBucket,
    HEADLESS_S3_ACCESS_KEY_ID: credentials.AWS_ACCESS_KEY_ID, HEADLESS_S3_SECRET_ACCESS_KEY: credentials.AWS_SECRET_ACCESS_KEY,
    HEADLESS_S3_REGION: credentials.AWS_REGION, HEADLESS_S3_FORCE_PATH_STYLE: "true", HEADLESS_SEGMENTS: "on",
    HEADLESS_SEGMENT_TARGET_BYTES: "1024", HEADLESS_LARGE_BODY_BYTES: "1024", HEADLESS_CONTEXT_CHAR_BUDGET: "10000" }
  return { root, env, bundle, host, filesVars,
    killGroups() { for (const kill of killGroups) kill() },
    async startBucket() {
      await requireFree(port)
      const volume = join(root, "bucket")
      await mkdir(volume)
      const rustfs = process.env.RUSTFS_BIN
      assert.ok(rustfs)
      const p = start(rustfs, ["server", "--address", address(port), volume], { RUSTFS_ACCESS_KEY: env.AWS_ACCESS_KEY_ID, RUSTFS_SECRET_KEY: env.AWS_SECRET_ACCESS_KEY, RUSTFS_CONSOLE_ENABLE: "false", RUSTFS_CHECK_UPDATE: "false", RUSTFS_OBS_LOG_DIRECTORY: "" })
      await p.ready(`${origin(port)}/health/ready`)
      for (const name of [bucketName, filesBucket]) await (await s3(name, "PUT")).body?.cancel()
    },
    async build(vars: Record<string, string>, dir = bundle) {
      const varsPath = join(root, "vars.json")
      await writeFile(varsPath, JSON.stringify({ ...filesVars, ...vars }), { mode: 0o600 })
      await exec(bin("tsx"), ["scripts/celld-bundle.ts", dir, varsPath], commands)
    },
    async ids(names: string[]): Promise<Record<string, string>> {
      const text = await host("ids", "--script", script, "--class", className, ...names)
      return Object.fromEntries(text.split("\n").map(line => line.split("\t").reverse()))
    },
    async nodes(): Promise<Array<{id: string; address: string; fresh: boolean}>> { return JSON.parse(await host("nodes", "--bucket", bucket, "--json")) },
    async cells(): Promise<string[]> { return JSON.parse(await host("cells", "--bucket", bucket, "--script", script, "--class", className, "--json")) },
    async leader(id: string): Promise<string> { return (await (await s3(`${bucketName}/fleet/v1/do/${namespace}/${id}/leader.json`)).json()).node },
    async keys(prefix: string): Promise<string[]> {
      const text = await (await s3(`${filesBucket}?list-type=2&prefix=${encodeURIComponent(prefix)}`)).text()
      assert.match(text, /<IsTruncated>false<\/IsTruncated>/)
      return Array.from(text.matchAll(/<Key>([^<]+)<\/Key>/g), match => match[1])
    },
    async deploy(): Promise<{version: string; revision: number}> { return JSON.parse(await host("deploy", bundle, "--bucket", bucket, "--json")) },
    async node(port: number) {
      await Promise.all([requireFree(port), requireFree(port + 5)])
      const dir = join(root, `node-${port}`)
      const peer = address(port + 5)
      const p = start(bin("cell-host"), ["node", "--service", script, "--bucket", bucket, "--listen", address(port), "--cluster-addr", peer, "--data-dir", dir, "--outbound", "public,private,local"])
      await host("ready", "--cluster-addr", peer, "--url", origin(port), "--timeout-ms", "60000")
      return { ...p, port, peer, url: origin(port), dir }
    },
    async local(kind: "celld" | "workerd", port: number, dir = bundle) {
      await requireFree(port)
      const data = join(root, `dev-${port}`)
      const program = kind === "celld" ? env.CELLD_BIN : bin("cell-host")
      assert.ok(program)
      const p = start(program, ["dev", dir, "--host", "127.0.0.1", "--port", String(port), ...(kind === "celld" ? ["--no-watch", "--logs"] : ["--data-dir", data])])
      await p.ready(`${origin(port)}/health`)
      return { ...p, url: origin(port), data }
    },
    async transfer(...args: string[]) {
      const result = await exec(bin("cell-transfer"), [...args, "--json"], commands).catch(e => {
        if (e.code !== 1 || !e.stdout) throw e
        return { stdout: String(e.stdout), failed: true }
      })
      const summary: { cells: number; rows: number; bytes: number; failures: number; errors: Array<{id: string; message: string}> } = JSON.parse(result.stdout)
      assert.equal("failed" in result, summary.failures > 0)
      return summary
    },
    async cleanup() { for (const stop of stops.reverse()) await stop() },
  }
}
export type RunnerFleet = Awaited<ReturnType<typeof fixture>>
export async function withFleet(port: number, celld: boolean, run: (f: RunnerFleet) => Promise<void>) {
  for (const name of ["WORKERD_BIN", "RUSTFS_BIN", ...(celld ? ["CELLD_BIN"] : [])]) {
    const executable = process.env[name]
    if (!executable || !await access(executable, constants.X_OK).then(() => true, () => false)) {
      console.error(`SKIP set ${name} to an executable for this integration test`)
      process.exitCode = 2
      return
    }
  }
  const root = await mkdtemp(join(tmpdir(), "runner-fleet-"))
  const f = await fixture(root, port)
  const interrupt = () => { f.killGroups(); process.exit(130) }
  process.once("SIGINT", interrupt)
  process.once("SIGTERM", interrupt)
  try { await f.startBucket(); await run(f) } finally {
    try { await f.cleanup() } finally {
      process.off("SIGINT", interrupt)
      process.off("SIGTERM", interrupt)
      await rm(root, { recursive: true, force: true })
    }
  }
}
