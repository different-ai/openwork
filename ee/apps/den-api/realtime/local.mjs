import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { build } from "esbuild"
import { renderConfig } from "../../../packages/cell-host/src/workerd-config.mjs"

function binary() {
  if (process.env.WORKERD_BIN) return process.env.WORKERD_BIN
  const runner = createRequire(new URL("../../headless-runner/package.json", import.meta.url))
  return createRequire(runner.resolve("wrangler"))("workerd").default
}

export async function localRooms({ key = randomBytes(32).toString("hex"), port = 0 } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "workspace-rooms-"))
  const samples = []
  let child
  let exited
  async function stop() {
    if (child && child.exitCode === null && !child.signalCode) child.kill("SIGKILL")
    if (exited) await exited
    await rm(directory, { recursive: true, force: true })
  }
  try {
    const bundle = JSON.parse(await readFile(new URL("wrangler.json", import.meta.url), "utf8"))
    await build({ absWorkingDir: import.meta.dirname, entryPoints: [bundle.main], bundle: true, platform: "node",
      format: "esm", target: "es2022", external: ["cloudflare:workers"], outfile: join(directory, "index.js") })
    bundle.main = "index.js"
    bundle.vars = { WORKSPACE_ROOM_KEY: key }
    const config = renderConfig({ kind: "standalone", bundle, outbound: "127.0.0.1/32" })
    await writeFile(join(directory, "config.capnp"), config, { mode: 0o600 })
    child = spawn(binary(), ["serve", "config.capnp", "--directory-path", "do-storage=.",
      "--socket-addr", "http=127.0.0.1:" + port, "--control-fd", "3"], {
      env: { PATH: process.env.PATH }, cwd: directory, stdio: ["ignore", "pipe", "pipe", "pipe"],
    })
    exited = once(child, "close")
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on("line", line => {
        if (!line.startsWith('{"component":"workspace_room"')) return
        if (samples.length >= 2048) samples.shift()
        samples.push(JSON.parse(line))
      })
    }
    const control = createInterface({ input: child.stdio[3] })
    const [message] = await Promise.race([
      once(control, "line", { signal: AbortSignal.timeout(10_000) }),
      exited.then(() => { throw new Error("Could not start the local workspace room.") }),
    ])
    const { port: assigned } = JSON.parse(message)
    if (!Number.isInteger(assigned) || assigned < 1) throw new Error("No workspace port")
    const origin = "http://127.0.0.1:" + assigned
    return { origin, key, samples, pid: child.pid, stop, env: {
      OPENWORK_WORKSPACE_ROOM_URL: origin, OPENWORK_WORKSPACE_ROOM_KEY: key,
    } }
  } catch (error) {
    await stop()
    throw error
  }
}

if (import.meta.main) {
  const key = process.env.OPENWORK_WORKSPACE_ROOM_KEY
  if (!key || key.length < 32) throw new Error("Provide a local OPENWORK_WORKSPACE_ROOM_KEY of at least 32 characters.")
  const room = await localRooms({ key, port: Number(process.env.PORT ?? 8799) })
  console.log("Local extension rooms listening at " + room.origin)
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void room.stop())
}
