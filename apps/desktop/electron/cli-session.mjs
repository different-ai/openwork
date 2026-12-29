import { randomUUID } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

function validSession(session) {
  if (!session || typeof session.baseUrl !== "string" || !URL.canParse(session.baseUrl)) return false
  const url = new URL(session.baseUrl)
  return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash &&
    typeof session.token === "string" && session.token.trim() &&
    typeof session.orgId === "string" && session.orgId.trim()
}

export function syncCliSession(home, session, verified = false) {
  const root = join(home, ".openwork")
  const dir = join(root, "cli")
  const path = join(dir, "credentials.json")
  const valid = validSession(session)
  if (!existsSync(path) && !(valid && verified)) return
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const parent = lstatSync(root)
  if (!parent.isDirectory() || (process.getuid && (parent.uid !== process.getuid() || parent.mode & 0o022))) return
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) return
  if (!valid) {
    rmSync(path, { force: true })
    return
  }
  const { baseUrl, token, orgId } = session
  const record = JSON.stringify({ baseUrl, token, orgId })
  if (existsSync(path)) {
    const file = lstatSync(path)
    if (file.isFile() && file.size < 65536 && (!process.getuid || (file.uid === process.getuid() && !(file.mode & 0o077))) &&
        readFileSync(path, "utf8") === record) return
  }
  if (!verified) {
    rmSync(path, { force: true })
    return
  }
  const temporary = join(dir, randomUUID() + ".tmp")
  try {
    writeFileSync(temporary, record, { mode: 0o600, flag: "wx" })
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}
