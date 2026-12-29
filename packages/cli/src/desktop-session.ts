import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Session } from "./config.ts"
import type { Io } from "./io.ts"
import { optionalText } from "./json.ts"

export function desktopSession(io: Io, requestedOrg: string | null): Session | null {
  if (io.env.CI || io.env.OPENWORK_CONFIG_DIR || io.env.OPENWORK_CREDENTIALS_PATH) return null
  const root = join(io.homeDir, ".openwork")
  const dir = join(root, "cli")
  const path = join(dir, "credentials.json")
  try {
    const parent = lstatSync(root)
    if (!parent.isDirectory() || (process.getuid && (parent.uid !== process.getuid() || parent.mode & 0o022))) return null
    const stat = lstatSync(dir)
    if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) return null
    const file = lstatSync(path)
    if (!file.isFile() || file.size >= 65536 || (process.getuid && (file.uid !== process.getuid() || file.mode & 0o077))) return null
    const result = JSON.parse(readFileSync(path, "utf8"))
    const baseUrl = optionalText(result, "baseUrl")
    const value = optionalText(result, "token")
    const orgId = optionalText(result, "orgId")
    if (!baseUrl || !value || !orgId || !URL.canParse(baseUrl)) return null
    const url = new URL(baseUrl)
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null
    if (io.env.OPENWORK_API_URL && io.env.OPENWORK_API_URL.replace(/\/+$/, "") !== baseUrl) return null
    return { baseUrl, auth: { kind: "token", value }, orgId, requestedOrg, source: "desktop", profile: null }
  } catch {
    return null
  }
}
