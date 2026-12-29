import { randomUUID } from "node:crypto"
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"

// Same local user boundary as CLI profiles. Only the per-launch rendezvous
// secret lives on disk. The signed-in renderer supplies a fresh answer per call.
export async function serveCliSession(home, current) {
  const dir = join(home, ".openwork", "cli")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) {
    throw new Error("Private CLI directory required")
  }
  const key = randomUUID()
  const id = randomUUID()
  const endpoint = process.platform === "win32" ? '\\\\.\\pipe\\openwork-' + id : join(dir, id.slice(0, 12))
  const discovery = join(dir, "desktop.json")
  const record = JSON.stringify({ id, key })
  const server = createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store")
    if (request.method !== "GET" || request.url !== "/session" || request.headers.authorization !== "Bearer " + key) {
      response.writeHead(403).end()
      return
    }
    const session = await Promise.resolve().then(current).catch(() => null)
    response.end(JSON.stringify(session))
  })
  server.timeout = 3000
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(endpoint, resolve)
  })
  const temporary = join(dir, id + ".tmp")
  try {
    writeFileSync(temporary, record, { mode: 0o600, flag: "wx" })
    renameSync(temporary, discovery)
  } catch (error) {
    server.close()
    rmSync(temporary, { force: true })
    throw error
  }
  return () => {
    server.close()
    server.closeAllConnections()
    try {
      if (readFileSync(discovery, "utf8") === record) rmSync(discovery)
    } catch { /* Already removed. */ }
  }
}

// Only the active main frame can answer its own outstanding request.
export function requestCliSession(ipcMain, contents) {
  if (!contents || contents.isDestroyed()) return Promise.resolve(null)
  return new Promise(resolve => {
    const id = randomUUID()
    const channel = "openwork:cli-session:" + id
    const timer = setTimeout(() => finish(null), 1500)
    function finish(session) {
      clearTimeout(timer)
      ipcMain.off(channel, receive)
      resolve(session)
    }
    function receive(event, session) {
      if (event.sender === contents && !contents.isDestroyed() && event.senderFrame === contents.mainFrame) finish(session)
    }
    ipcMain.on(channel, receive)
    contents.send("openwork:cli-session", id)
  })
}
