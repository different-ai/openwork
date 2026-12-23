import { readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import type { Credentials } from "./pi-gateway.js"

export function checker(credentials: readonly Credentials[]) {
  const forms = credentials.flatMap(({ key, token }) => [key, token]).flatMap(value => {
    const bytes = Buffer.from(value)
    const hex = bytes.toString("hex")
    return [value, bytes.toString("base64"), bytes.toString("base64").replace(/=+$/, ""), bytes.toString("base64url"), hex, hex.toUpperCase()]
  })
  return {
    found: (data: Buffer | string) => forms.some(form => data.includes(form)),
    scrub: (data: string) => forms.reduce((text, form) => text.replaceAll(form, "[credential redacted]"), data),
  }
}

function readOptional(filename: string): Buffer | undefined {
  try { return readFileSync(filename) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error }
}
const quote = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`

export function scanDatabase(file: string, witness: DatabaseSync, found: ReturnType<typeof checker>["found"], markers: string[], definitionMarkers: string[]) {
  const raw = ["", "-wal", "-shm"].flatMap(suffix => {
    const data = readOptional(file + suffix)
    return data ? [{ file: suffix || "db", data }] : []
  })
  const schema = witness.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type,name").all()
  const dump: (string | Buffer)[] = [JSON.stringify(schema)]
  let cells = 0
  let tables = 0
  for (const { type, name } of schema) {
    if (type !== "table" || typeof name !== "string") continue
    const columns = witness.prepare("SELECT name FROM pragma_table_xinfo(?) ORDER BY cid").all(name)
    const statement = witness.prepare(`SELECT ${columns.map(column => quote(String(column.name))).join(", ")} FROM ${quote(name)}`)
    statement.setReadBigInts(true)
    tables++
    for (const row of statement.iterate()) {
      for (const value of Object.values(row)) {
        cells++
        dump.push(value instanceof Uint8Array ? Buffer.from(value) : String(value))
      }
    }
  }
  const has = (data: Buffer | string, marker: string) => data.includes(marker)
  return {
    raw: raw.map(({ file: name, data }) => ({ name, bytes: data.length })), tables, cells,
    credentialFound: raw.some(({ data }) => found(data)) || dump.some(found),
    controlsInRaw: markers.every(marker => raw.some(({ data }) => has(data, marker))),
    controlsInDump: markers.every(marker => dump.some(data => has(data, marker))),
    definitionFound: definitionMarkers.some(marker => raw.some(({ data }) => has(data, marker)) || dump.some(data => has(data, marker))),
  }
}

export function scanAfterCheckpoint(file: string, found: ReturnType<typeof checker>["found"]) {
  return ["", "-wal", "-shm"].some(suffix => {
    const data = readOptional(file + suffix)
    return data !== undefined && found(data)
  })
}
