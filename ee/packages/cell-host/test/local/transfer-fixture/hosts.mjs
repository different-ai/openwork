import { spawn, execFile } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

export const exec = promisify(execFile)
export const token = "transfer-fixture-".repeat(3)
export const celld = "http://127.0.0.1:18951",
  workerd = "http://127.0.0.1:18952"
const bin = process.env
const esbuild = fileURLToPath(new URL("../../../../../apps/headless-runner/node_modules/.bin/esbuild", import.meta.url))
const missing = []
for (const [k, f] of [
  ["WORKERD_BIN", "workerd"],
  ["CELLD_BIN", "celld"],
  ["RUSTFS_BIN", "rustfs"],
]) {
  try {
    await exec(bin[k] ?? f, ["--help"])
  } catch {
    missing.push(k)
  }
}
export const skip = missing.length ? "Missing binary: " + missing.join(", ") : false

export async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "cell-transfer-"))
  const processes = []
  const env = {
    PATH: bin.PATH,
    HOME: dir,
    TMPDIR: dir,
    CELLD_ESBUILD: esbuild,
    CELL_TRANSFER_TOKEN: token,
    AWS_REGION: "us-east-1",
    AWS_ACCESS_KEY_ID: "fixture-local",
    AWS_SECRET_ACCESS_KEY: "fixture-secret-local",
    AWS_EC2_METADATA_DISABLED: "true",
    RUSTFS_ACCESS_KEY: "fixture-local",
    RUSTFS_SECRET_KEY: "fixture-secret-local",
    RUSTFS_CONSOLE_ENABLE: "false",
    RUSTFS_OBS_LOG_DIRECTORY: dir,
    RUSTFS_OBS_LOG_STDOUT_ENABLED: "false",
    CELLD_CLOUD: "0",
    CELLD_WATCH: join(dir, "cache"),
    CELLD_READY_FLEET_GATE_MS: "0",
  }
  function launch(command, args) {
    const p = spawn(command, args, { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] })
    let tail = ""
    for (const s of [p.stdout, p.stderr])
      s.on("data", (b) => {
        tail = (tail + b).slice(-8000)
      })
    const ended = once(p, "exit")
    const stop = async () => {
      if (p.exitCode === null && !p.signalCode) p.kill("SIGTERM")
      const guard = setTimeout(() => p.kill("SIGKILL"), 10000).unref()
      try {
        await ended
      } finally {
        clearTimeout(guard)
      }
    }
    processes.push(stop)
    return {
      stop,
      stderr: () =>
        tail
          .replaceAll(token, "[redacted]")
          .replaceAll(env.AWS_SECRET_ACCESS_KEY, "[redacted]")
          .replaceAll(env.AWS_ACCESS_KEY_ID, "[redacted]"),
    }
  }
  t.after(async () => {
    for (const stop of processes.reverse()) await stop()
    await rm(dir, { recursive: true, force: true })
  })
  await exec(
    esbuild,
    [
      fileURLToPath(new URL("./worker.mjs", import.meta.url)),
      "--format=esm",
      "--platform=neutral",
      "--conditions=workerd,browser",
      "--external:node:*",
      "--bundle",
      "--outfile=" + join(dir, "index.js"),
    ],
    { env },
  )
  await writeFile(
    join(dir, "wrangler.json"),
    JSON.stringify({
      name: "transfer-fixture",
      main: "index.js",
      compatibility_date: "2026-09-20",
      compatibility_flags: ["nodejs_compat"],
      vars: { CELL_TRANSFER_TOKEN: token },
      durable_objects: { bindings: [{ name: "CELLS", class_name: "Sample" }] },
      migrations: [{ tag: "v1", new_sqlite_classes: ["Sample"] }],
    }),
    { mode: 0o600 },
  )
  await writeFile(
    join(dir, "worker.capnp"),
    `using W = import "/workerd/workerd.capnp";
const config :W.Config = ( services = [(name="fixture",worker=(modules=[(name="index.js",esModule=embed "index.js")],compatibilityDate="2026-09-20",compatibilityFlags=["nodejs_compat"], bindings=[(name="CELLS",durableObjectNamespace=(className="Sample")),(name="CELL_TRANSFER_TOKEN",fromEnvironment="CELL_TRANSFER_TOKEN")],durableObjectNamespaces=[(className="Sample",uniqueKey="cells:v1:16:transfer-fixture:Sample",enableSql=true)], durableObjectStorage=(localDisk="do-storage"))), (name="do-storage",disk=(writable=true))],sockets=[(name="http",http=(),service="fixture")]);`,
  )
  async function ready(url, p) {
    for (let i = 0; i < 200; i++) {
      try {
        if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return
      } catch {}
      await delay(100)
    }
    throw new Error("Fixture not ready: " + p.stderr())
  }
  const bucket = "http://127.0.0.1:18953"
  await mkdir(join(dir, "bucket"))
  const store = launch(bin.RUSTFS_BIN ?? "rustfs", [
    "server",
    "--address",
    "127.0.0.1:18953",
    "--console-address",
    "127.0.0.1:18954",
    join(dir, "bucket"),
  ])
  await ready(bucket + "/health/ready", store)
  await exec(
    "curl",
    [
      "-fsS",
      "--aws-sigv4",
      "aws:amz:us-east-1:s3",
      "-u",
      "fixture-local:fixture-secret-local",
      "-X",
      "PUT",
      bucket + "/transfer",
    ],
    { env },
  )
  const celldBin = bin.CELLD_BIN ?? "celld"
  await exec(celldBin, ["deploy", dir, "--bucket", "s3://transfer", "--endpoint", bucket], { env, cwd: dir })
  const c = launch(celldBin, [
    "--bucket",
    "s3://transfer",
    "--endpoint",
    bucket,
    "--listen",
    "127.0.0.1:18951",
    "--internal-listen",
    "127.0.0.1:18955",
  ])
  await ready(celld + "/id", c)
  const disk = join(dir, "workerd")
  let w
  async function freshWorkerd() {
    if (w) {
      await w.stop()
      await rm(disk, { recursive: true, force: true })
    }
    await mkdir(disk)
    w = launch(bin.WORKERD_BIN ?? "workerd", [
      "serve",
      "worker.capnp",
      "-s",
      "http=127.0.0.1:18952",
      "-d",
      "do-storage=" + disk,
    ])
    await ready(workerd + "/id", w)
  }
  await freshWorkerd()
  return { dir, freshWorkerd }
}
