import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import {
  MCP_APP_STORAGE_SCHEMA, type DriveDatabaseHead, type McpAppStorageBackend,
  type StorageDatabaseRef, type StorageStatement, type StorageValue,
} from "../mcp-app-storage/backend.js"
import { DriveError, hash } from "./model.js"

type Bytes = Uint8Array<ArrayBuffer>
const damaged = () => new DriveError(503, "The saved artifact database could not be verified.")
const columns = ["collection", "id", "owner", "created_by", "created_by_name", "updated_by", "updated_by_name", "created_at", "updated_at", "data"]
const rowCount = (db: DatabaseSync) => Number(db.prepare("SELECT count(*) AS n FROM artifact_rows").get()?.n)

async function withFile<T>(bytes: Bytes | null, run: (file: string) => Promise<T>) {
  const directory = await mkdtemp(join(tmpdir(), "openwork-artifact-"))
  try {
    const file = join(directory, "database.sqlite")
    if (bytes) await writeFile(file, bytes, { mode: 0o600 })
    return await run(file)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function verified(file: string, head: DriveDatabaseHead, readOnly: boolean) {
  const db = new DatabaseSync(file, { readOnly, allowExtension: false })
  try {
    db.exec("PRAGMA trusted_schema=OFF")
    if (db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok" || rowCount(db) !== head.rowCount) throw damaged()
    return db
  } catch {
    db.close()
    throw damaged()
  }
}

export type SavedDatabase = DriveDatabaseHead & { name: "database.sqlite"; sizeBytes: number }

export async function changeDatabase(previous: { bytes: Bytes; head: DriveDatabaseHead } | null, statements: StorageStatement[]) {
  return withFile(previous?.bytes ?? null, async file => {
    const db = previous ? verified(file, previous.head, false) : new DatabaseSync(file)
    let count: number
    let changes: number[]
    try {
      db.exec("BEGIN IMMEDIATE")
      if (!previous) for (const ddl of MCP_APP_STORAGE_SCHEMA.statements) db.exec(ddl)
      changes = statements.map(s => Number(db.prepare(s.sql).run(...(s.params ?? [])).changes))
      count = rowCount(db)
      db.exec("COMMIT")
    } finally {
      db.close()
    }
    const bytes = await readFile(file)
    const head: SavedDatabase = {
      name: "database.sqlite", generation: (previous?.head.generation ?? 0) + 1, rowCount: count,
      sha256: hash(bytes), sizeBytes: bytes.byteLength,
    }
    return { bytes, head, changes }
  })
}

export function queryDatabase(bytes: Bytes, head: DriveDatabaseHead, statement: StorageStatement) {
  return withFile(bytes, async file => {
    const db = verified(file, head, true)
    try {
      const rows = db.prepare(statement.sql).all(...(statement.params ?? []))
      return { rows: rows.map(row => Object.fromEntries(Object.entries(row).map(([k, v]): [string, StorageValue] => {
        if (v === null || typeof v === "number" || typeof v === "string") return [k, v]
        throw damaged()
      }))) }
    } finally {
      db.close()
    }
  })
}

export async function restoreDatabase(
  drive: NonNullable<McpAppStorageBackend["drive"]>, ref: StorageDatabaseRef, head: DriveDatabaseHead, bytes: Bytes,
) {
  await withFile(bytes, async file => {
    const db = verified(file, head, true)
    try {
      let offset = 0
      let rows: Array<Array<string | null>> = []
      let size = 0
      const flush = async () => {
        if (!await drive(ref, { action: "restore", head, offset, rows })) throw damaged()
        offset += rows.length
        rows = []
        size = 0
      }
      for (const record of db.prepare("SELECT " + columns.join(",") + " FROM artifact_rows ORDER BY collection, id").iterate()) {
        const row = columns.map(name => {
          const value = record[name]
          if (typeof value === "string" || (name === "owner" && value === null)) return value
          throw damaged()
        })
        const length = Buffer.byteLength(JSON.stringify(row)) + 1
        if (rows.length && (rows.length >= 500 || size + length > 900 * 1024)) await flush()
        size += length
        rows.push(row)
      }
      await flush()
    } finally {
      db.close()
    }
  })
}
