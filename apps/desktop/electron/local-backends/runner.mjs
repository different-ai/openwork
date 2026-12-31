import { accessSync, constants, mkdirSync } from "node:fs"
import { createServer } from "node:http"
import { delimiter, join } from "node:path"
import { pathToFileURL } from "node:url"
import { createProvider } from "@openwork/module-host/backend"

function resolvePrograms(names) {
  const result = {}
  if (!Array.isArray(names) || !names.length) return Object.freeze(result)
  const search = [
    ...(process.env.PATH ? process.env.PATH.split(delimiter) : []),
    ...(process.platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] : []),
    ...(process.platform === "linux" ? ["/usr/local/bin", "/usr/bin", "/bin"] : []),
  ].filter(Boolean)
  const suffixes = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""]
  for (const name of names) {
    if (typeof name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/.test(name)) continue
    let found = null
    for (const dir of search) {
      for (const suffix of suffixes) {
        const candidate = join(dir, name + suffix)
        try {
          accessSync(candidate, constants.X_OK)
          found = candidate
          break
        } catch {
        }
      }
      if (found) break
    }
    result[name] = found
  }
  return Object.freeze(result)
}

async function readBootConfig() {
  return await new Promise((resolve, reject) => {
    let buffer = ""
    const onData = chunk => {
      buffer += chunk.toString("utf8")
      const newline = buffer.indexOf("\n")
      if (newline === -1) {
        if (buffer.length > 2 * 1024 * 1024) {
          cleanup()
          reject(new Error("Boot config too large"))
        }
        return
      }
      cleanup()
      try {
        resolve(JSON.parse(buffer.slice(0, newline)))
      } catch (error) {
        reject(error)
      }
    }
    const onEnd = () => {
      cleanup()
      reject(new Error("Boot config closed"))
    }
    const cleanup = () => {
      process.stdin.off("data", onData)
      process.stdin.off("end", onEnd)
      process.stdin.off("error", onEnd)
    }
    process.stdin.on("data", onData)
    process.stdin.once("end", onEnd)
    process.stdin.once("error", onEnd)
  })
}

async function toWebRequest(req, origin) {
  const method = req.method ?? "GET"
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item)
    } else if (typeof value === "string") {
      headers.set(key, value)
    }
  }
  const abort = new AbortController()
  req.once("close", () => { if (!req.complete) abort.abort() })
  if (method === "GET" || method === "HEAD") {
    return new Request(origin + (req.url ?? "/"), { method, headers, signal: abort.signal })
  }
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.byteLength
    if (size > 1_048_576) throw new Error("Request too large")
    chunks.push(chunk)
  }
  return new Request(origin + (req.url ?? "/"), { method, headers, body: Buffer.concat(chunks), signal: abort.signal })
}

async function main() {
  const boot = await readBootConfig()
  const shutdown = new AbortController()
  mkdirSync(boot.dataDir, { recursive: true, mode: 0o700 })
  const programs = resolvePrograms(boot.programs)
  const mod = await import(pathToFileURL(boot.entryFile).href)
  const factory = typeof mod.createBackend === "function" ? mod.createBackend
    : typeof mod.default === "function" ? mod.default : null
  if (!factory) throw new Error("Local backend module must export createBackend or default")
  const context = Object.freeze({
    organizationId: boot.organizationId,
    memberId: boot.memberId,
    provider: Object.freeze({ ...boot.provider }),
    dataDir: boot.dataDir,
    programs,
    signal: shutdown.signal,
  })
  const handlers = await factory(context)
  if (!handlers || typeof handlers !== "object") throw new Error("Local backend factory must return an object")
  const provider = createProvider({
    token: boot.token,
    organizationId: boot.organizationId,
    descriptor: boot.descriptor,
    functions: handlers.functions ?? {},
    channels: handlers.channels ?? {},
    machines: handlers.machines ?? {},
    allowAgentTools: Boolean(boot.allowAgentTools),
  })
  let origin = ""
  const server = createServer(async (req, res) => {
    try {
      const request = await toWebRequest(req, origin)
      const response = await provider.fetch(request)
      res.statusCode = response.status
      for (const [key, value] of response.headers.entries()) res.setHeader(key, value)
      const body = Buffer.from(await response.arrayBuffer())
      res.end(body)
    } catch {
      if (!res.headersSent) res.statusCode = 403
      res.end(JSON.stringify({ error: "unavailable" }))
    }
  })

  let closing = false
  const closeAll = async () => {
    if (closing) return
    closing = true
    shutdown.abort()
    provider.close()
    try { await handlers.close?.() } catch {}
    server.closeAllConnections?.()
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 2_000).unref()
  }
  process.once("SIGTERM", () => { void closeAll() })
  process.once("SIGINT", () => { void closeAll() })
  process.stdin.once("end", () => { void closeAll() })
  process.stdin.once("close", () => { void closeAll() })
  process.stdin.resume()

  server.listen(0, "127.0.0.1", () => {
    const address = server.address()
    if (!address || typeof address === "string") {
      void closeAll()
      return
    }
    origin = `http://127.0.0.1:${address.port}`
    process.stdout.write(JSON.stringify({ ready: true, origin }) + "\n")
  })
}

main().catch(error => {
  const message = error instanceof Error ? error.message : "Local backend failed to start"
  process.stderr.write(message + "\n")
  process.exit(1)
})
