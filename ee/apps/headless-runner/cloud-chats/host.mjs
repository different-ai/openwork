import { spawn } from "node:child_process"
import { copyFile, lstat, mkdir } from "node:fs/promises"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { renderConfig } from "../../../packages/cell-host/src/workerd-config.mjs"
import { binary, run, writeConfig } from "../../../packages/cell-host/src/workerd-process.mjs"

const worker = fileURLToPath(new URL("./worker.mjs", import.meta.url))
const esbuild = fileURLToPath(new URL("../node_modules/.bin/esbuild", import.meta.url))
const envNames = [
  "OPENWORK_CHAT_CELL_TOKEN",
  "OPENWORK_CHAT_CATALOG",
  "OPENWORK_CHAT_COMPUTER_URL",
  "OPENWORK_CHAT_COMPUTER_TOKEN",
  "OPENWORK_CHAT_DEN_URL",
  "OPENWORK_CHAT_DEN_TOKEN",
  "OPENWORK_CHAT_MODEL_URL",
  "OPENWORK_CHAT_MODEL_KEY",
  "OPENWORK_CHAT_MODEL_ID",
  "OPENWORK_CHAT_DELEGATION_DEPTH",
  "OPENWORK_CHAT_DELEGATION_CONCURRENCY",
]

function localBindings(env) {
  const vars = {}
  for (const name of envNames) {
    const value = env[name]
    if (value === undefined) continue
    if (typeof value !== "string" || !value.isWellFormed()) throw new Error(`${name} must be UTF-8 text`)
    if (name.endsWith("_URL") && value) {
      const url = URL.parse(value)
      if (!url || !["http:", "https:"].includes(url.protocol) || url.hostname !== "127.0.0.1" || url.username || url.password || url.search || url.hash) {
        throw new Error(`${name} must be a 127.0.0.1 HTTP(S) URL without credentials, query or fragment`)
      }
      if (name === "OPENWORK_CHAT_DEN_URL" && url.href !== `${url.origin}/`) {
        throw new Error("OPENWORK_CHAT_DEN_URL must be a loopback origin")
      }
    }
    vars[name] = value
  }
  if (!vars.OPENWORK_CHAT_CELL_TOKEN?.trim()) throw new Error("OPENWORK_CHAT_CELL_TOKEN is required")
  if (vars.OPENWORK_CHAT_CELL_TOKEN === vars.OPENWORK_CHAT_COMPUTER_TOKEN) throw new Error("Use separate chat cell and Computer tokens")
  const denToken = vars.OPENWORK_CHAT_DEN_TOKEN
  if (vars.OPENWORK_CHAT_DEN_URL || denToken) {
    if (!vars.OPENWORK_CHAT_DEN_URL || !denToken || !/^[!-~]+$/.test(denToken)) throw new Error("Cloud chat Den service configuration is incomplete")
    if ([vars.OPENWORK_CHAT_CELL_TOKEN, vars.OPENWORK_CHAT_COMPUTER_TOKEN, vars.OPENWORK_CHAT_MODEL_KEY].includes(denToken)) {
      throw new Error("Use a separate chat Den service token")
    }
  }
  return vars
}

async function privateDirectory(path) {
  await mkdir(path, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error })
  const info = await lstat(path)
  if (!info.isDirectory() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid()) {
    throw new Error("Chat host requires a private directory owned by this user")
  }
}

async function listeningPort(stream, signal) {
  const lines = createInterface({ input: stream, signal })
  try {
    for await (const line of lines) {
      const event = JSON.parse(line)
      if (event?.event === "listen" && event.socket === "http" && Number.isInteger(event.port) && event.port > 0 && event.port <= 65535) {
        stream.resume()
        return event.port
      }
    }
  } finally { lines.close() }
  throw new Error("workerd did not report its HTTP port")
}

export async function startChatHost({ root, env = process.env, port = 0 }) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid chat host port")
  const vars = localBindings(env)
  const bin = await binary()
  const dir = resolve(root, "chat-host")
  const disk = join(dir, "disk")
  await mkdir(resolve(root), { recursive: true, mode: 0o700 })
  await privateDirectory(dir)
  await privateDirectory(disk)
  await run(esbuild, [worker, "--bundle", "--conditions=workerd,browser", "--main-fields=module,main", "--platform=node",
    "--format=esm", "--external:cloudflare:*", `--outfile=${join(dir, "index.js")}`], { discard: true })
  await copyFile(fileURLToPath(import.meta.resolve("quickjs-wasi/quickjs.wasm")), join(dir, "quickjs.wasm"))
  const config = join(dir, "chat.capnp")
  await writeConfig(config, renderConfig({ kind: "standalone", outbound: "127.0.0.1/32", bundle: {
    name: "openwork-local-chat", main: "index.js", compatibility_date: "2026-09-24", vars,
    wasm_modules: { OPENWORK_CHAT_SCRIPT_VM: "quickjs.wasm" },
    durable_objects: { bindings: [{ name: "CHATS", class_name: "ChatCell" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["ChatCell"] }],
  } }))

  let active
  async function stop() {
    if (!active) return
    const { child, exited } = active
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM")
    const timer = setTimeout(() => child.kill("SIGKILL"), 2000)
    try { await exited } finally { clearTimeout(timer); active = undefined }
  }

  async function boot() {
    const child = spawn(bin, ["serve", config, `--socket-addr=http=127.0.0.1:${port}`,
      `--directory-path=do-storage=${disk}`, "--control-fd=3"], {
      cwd: dir, env: {}, stdio: ["ignore", "ignore", "ignore", "pipe"],
    })
    const onExit = new AbortController()
    child.once("error", () => onExit.abort())
    const exited = new Promise(resolve => child.once("close", () => { onExit.abort(); resolve() }))
    active = { child, exited }
    const signal = AbortSignal.any([onExit.signal, AbortSignal.timeout(15_000)])
    try {
      const reported = await listeningPort(child.stdio[3], signal)
      if (port && port !== reported) throw new Error("Port changed")
      port = reported
      const url = `http://127.0.0.1:${port}`
      while (!signal.aborted) {
        const response = await fetch(`${url}/health`, { redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]) }).catch(() => null)
        await response?.body?.cancel()
        if (response?.ok) return url
        await delay(100, undefined, { signal })
      }
      throw new Error("Readiness check timed out")
    } catch {
      await stop()
      throw new Error("Local chat workerd did not become ready; check the pinned workerd binary, worker bundle and port")
    }
  }

  const url = await boot()
  let pending = Promise.resolve()
  let closed = false
  function serialize(fn) {
    const next = pending.then(fn)
    pending = next.catch(() => {})
    return next
  }
  return {
    url,
    close() {
      closed = true
      return serialize(stop)
    },
    restart() {
      return serialize(async () => {
        if (closed) throw new Error("Chat host is closed")
        await stop()
        return boot()
      })
    },
  }
}
