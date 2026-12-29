import { lstatSync, readFileSync } from "node:fs"
import { request } from "node:http"
import { join } from "node:path"
import type { Session } from "./config.ts"
import type { Io } from "./io.ts"
import { optionalText } from "./json.ts"

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

function readSession(socketPath: string, key: string): Promise<unknown> {
  return new Promise(resolve => {
    const req = request({
      socketPath, path: "/session", agent: false, signal: AbortSignal.timeout(2000),
      headers: { authorization: "Bearer " + key },
    }, response => {
      let body = ""
      response.setEncoding("utf8")
      response.on("error", () => resolve(null))
      response.on("data", chunk => {
        body += chunk
        if (body.length > 65536) req.destroy()
      })
      response.on("end", () => {
        try { resolve(response.statusCode === 200 ? JSON.parse(body) : null) }
        catch { resolve(null) }
      })
    })
    req.on("error", () => resolve(null))
    req.on("close", () => resolve(null))
    req.end()
  })
}

export async function desktopSession(io: Io, requestedOrg: string | null): Promise<Session | null> {
  if (io.env.CI || io.env.OPENWORK_CONFIG_DIR || io.env.OPENWORK_CREDENTIALS_PATH) return null
  const dir = join(io.homeDir, ".openwork", "cli")
  try {
    const stat = lstatSync(dir)
    if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) return null
    const record = JSON.parse(readFileSync(join(dir, "desktop.json"), "utf8"))
    const id = optionalText(record, "id")
    const key = optionalText(record, "key")
    if (!id || !key || !uuid.test(id) || !uuid.test(key)) return null
    const endpoint = process.platform === "win32" ? '\\\\.\\pipe\\openwork-' + id : join(dir, id.slice(0, 12))
    const result = await readSession(endpoint, key)
    const baseUrl = optionalText(result, "baseUrl")
    const value = optionalText(result, "token")
    const orgId = optionalText(result, "orgId")
    if (!baseUrl || !value || !orgId || !URL.canParse(baseUrl)) return null
    const url = new URL(baseUrl)
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null
    // Never redirect a Desktop credential to an API selected by the calling shell.
    if (io.env.OPENWORK_API_URL && io.env.OPENWORK_API_URL.replace(/\/+$/, "") !== baseUrl) return null
    return { baseUrl, auth: { kind: "token", value }, orgId, requestedOrg, source: "desktop", profile: null }
  } catch {
    return null
  }
}
