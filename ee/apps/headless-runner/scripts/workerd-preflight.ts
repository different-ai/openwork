import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { parseArgs } from "node:util"
import { z } from "zod"

const { positionals, values } = parseArgs({ allowPositionals: true, options: { outbound: { type: "string", default: "public" } } })
if (positionals.length !== 1 || !process.env.CELL_HOST_BUCKET) throw new Error("Set CELL_HOST_BUCKET to a disposable bucket prefix and pass <bundle dir> [--outbound LIST]")
const bundle = resolve(positionals[0])
const config = z.object({ name: z.literal("openwork-headless-runner"), vars: z.object({ HEADLESS_API_TOKEN: z.string().min(32) }) }).parse(JSON.parse(await readFile(join(bundle, "wrangler.json"), "utf8")))
const root = await mkdtemp(join(tmpdir(), "runner-preflight-"))
const bucket = `${process.env.CELL_HOST_BUCKET.replace(/\/$/, "")}/preflight-${crypto.randomUUID()}`
const host = join(import.meta.dirname, "../node_modules/.bin/cell-host")
const tsx = join(import.meta.dirname, "../node_modules/.bin/tsx")
const { WORKERD_CLUSTER_KEY_FILE: _unused, ...inherited } = process.env
const nodeEnv = { ...inherited, WORKERD_CLUSTER_KEY: crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "") }
const controller = new AbortController()
const abort = () => controller.abort()
process.once("SIGTERM", abort)
process.once("SIGINT", abort)
let node: ChildProcess | undefined

async function run(bin: string, args: string[], env = process.env) {
  const child = spawn(bin, args, { env, stdio: "inherit", signal: controller.signal })
  const [code] = await once(child, "exit")
  if (code !== 0) throw new Error(`${args[0]} exited with ${code}`)
}
async function address() {
  const socket = createServer().listen(0, "127.0.0.1")
  await once(socket, "listening")
  const bound = socket.address()
  assert.ok(bound && typeof bound === "object")
  await new Promise<void>(resolve => socket.close(() => resolve()))
  return `127.0.0.1:${bound.port}`
}
async function start(label: string) {
  const listen = await address()
  const cluster = await address()
  node = spawn(host, ["node", "--service", config.name, "--bucket", bucket, "--listen", listen, "--cluster-addr", cluster, "--data-dir", join(root, label), "--outbound", values.outbound], { env: nodeEnv, stdio: "inherit" })
  await Promise.race([
    run(host, ["ready", "--cluster-addr", cluster, "--url", `http://${listen}`]),
    once(node, "exit").then(([code]) => { throw new Error(`preflight node exited (${code})`) }),
  ])
  return `http://${listen}`
}
async function stop() {
  if (node?.pid && node.exitCode === null && !node.signalCode) {
    const done = once(node, "exit")
    node.kill("SIGKILL")
    await done
  }
}
try {
  process.stdout.write(`Preflight bucket prefix: ${bucket}\n`)
  await run(host, ["deploy", bundle, "--bucket", bucket])
  const first = await start("writer")
  const token = config.vars.HEADLESS_API_TOKEN
  await run(tsx, [join(import.meta.dirname, "celld-smoke.ts")], { ...process.env, SMOKE_BASE: first, HEADLESS_API_TOKEN: token })

  const id = `hs_${crypto.randomUUID().replaceAll("-", "")}`
  const path = `/v1/sessions/${id}`
  const title = `restore-${crypto.randomUUID()}`
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" }
  const write = await fetch(first + path, { method: "PUT", headers, body: JSON.stringify({ title }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]) })
  assert.equal(write.status, 201, "session write must be acknowledged before losing the disk")
  await write.body?.cancel()
  await stop()
  await rm(join(root, "writer"), { recursive: true })
  const second = await start("reader")
  for (const deadline = Date.now() + 60_000; ; await sleep(250, undefined, { signal: controller.signal })) {
    const read = await fetch(second + path, { headers, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]) })
    if (read.status === 503 && Date.now() < deadline) { await read.body?.cancel(); continue }
    assert.equal(read.status, 200, "empty-disk node did not recover the acknowledged session from the bucket")
    const view = z.object({ session: z.object({ id: z.literal(id), title: z.literal(title) }) })
    assert.ok(view.safeParse(await read.json()).success, "empty-disk node returned the wrong session data")
    break
  }
  process.stdout.write("PASS the empty-disk node read the acknowledged session from the bucket\n")
} finally {
  controller.abort()
  await stop()
  await rm(root, { recursive: true, force: true })
  process.off("SIGINT", abort)
  process.off("SIGTERM", abort)
}
