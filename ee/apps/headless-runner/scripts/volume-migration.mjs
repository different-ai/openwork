import { createHash } from "node:crypto"
import { closeSync, openSync, readSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { celldNamespaceKey, cellId } from "@openwork-ee/cell-host/identity"
import { cellTransfer } from "@openwork-ee/cell-host/transfer"
import { SESSION_CELL_ID } from "../src/cells.ts"
import { Store } from "../src/store.ts"
import { nodeSqlite } from "../src/node-sqlite.ts"
import { STAGE_MAX_BYTES } from "../src/worker/stage-limit.ts"

export const hash = data => createHash("sha256").update(data).digest("hex")
const namespace = celldNamespaceKey("openwork-headless-runner", "HeadlessCell")
const filename = "headless.sqlite"

export function requireState(ok, reason) {
  if (!ok) throw new Error("migration: " + reason)
}

function fileHash(path) {
  const fd = openSync(path, "r")
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    const digest = createHash("sha256")
    for (;;) {
      const bytes = readSync(fd, buffer)
      if (!bytes) return digest.digest("hex")
      digest.update(buffer.subarray(0, bytes))
    }
  } finally {
    closeSync(fd)
  }
}

function inventory(root) {
  const result = []
  function walk(relative) {
    const path = join(root, relative)
    const stat = lstatSync(path)
    if (stat.isDirectory()) {
      for (const entry of readdirSync(path).sort()) {
        if (!relative && entry === "lost+found") continue
        walk(join(relative, entry))
      }
    } else {
      requireState(stat.isFile(), "unexpected symlink or special file")
      if (relative === filename + "-shm") return
      if (relative.startsWith("files/")) {
        requireState(/^[a-zA-Z0-9._/-]+$/.test(relative), "invalid file key")
      } else {
        requireState([filename, filename + "-wal"].includes(relative), "unexpected volume layout")
      }
      result.push({ path: relative, size: stat.size, sha256: fileHash(path) })
    }
  }
  walk("")
  requireState(result.some(row => row.path === filename && row.size > 0), "missing database")
  return result
}

function copyVolume(source, target, entries) {
  const base = realpathSync(source)
  const dest = join(realpathSync(dirname(resolve(target))), basename(resolve(target)))
  requireState(dest !== base && !dest.startsWith(base + sep), "choose a separate destination")
  mkdirSync(dest, { mode: 0o700 })
  for (const { path } of entries) {
    mkdirSync(dirname(join(dest, path)), { recursive: true, mode: 0o700 })
    copyFileSync(join(base, path), join(dest, path))
  }
  requireState(JSON.stringify(entries) === JSON.stringify(inventory(dest)), "copy changed")
}

export function saveBackup(source, destination) {
  const records = inventory(source)
  requireState(!existsSync(destination), "backup must be a new directory")
  const parent = realpathSync(dirname(resolve(destination)))
  requireState(!(parent + sep).startsWith(realpathSync(source) + sep), "keep backups outside the source")
  mkdirSync(destination, { mode: 0o700 })
  copyVolume(source, join(destination, "volume"), records)
  requireState(JSON.stringify(inventory(source)) === JSON.stringify(records), "source changed during backup")
  writeFileSync(join(destination, "manifest.json"), JSON.stringify(records), { mode: 0o600, flag: "wx" })
}

export function checkBackup(backup, restoreTo) {
  const volume = join(backup, "volume")
  const entries = inventory(volume)
  requireState(JSON.stringify(entries) === readFileSync(join(backup, "manifest.json"), "utf8"), "backup checksum mismatch")
  if (restoreTo) copyVolume(volume, restoreTo, entries)
  return entries
}

function integrity(db) {
  requireState(db.prepare("PRAGMA integrity_check").get().integrity_check === "ok", "SQLite integrity error")
  requireState(!db.prepare("PRAGMA foreign_key_check").get(), "dangling foreign key")
}

function sqlSource(db) {
  return {
    exec(query, ...args) {
      const statement = db.prepare(query)
      return {
        [Symbol.iterator]: () => statement.iterate(...args),
        *raw() {
          statement.setReturnArrays(true)
          for (const row of statement.iterate(...args)) {
            yield row.map(value => value instanceof Uint8Array ? Uint8Array.from(value).buffer : value)
          }
        },
      }
    },
  }
}

function checkFiles(db, files) {
  const objects = new Map(files.map(file => [file.key, file]))
  for (const table of ["segments", "large_bodies", "saved_files"]) {
    const columns = table === "saved_files" ? "size AS bytes, NULL AS sha256, media_type" : "bytes, sha256, NULL AS media_type"
    for (const row of db.prepare("SELECT storage_key, " + columns + " FROM " + table).iterate()) {
      const file = objects.get(row.storage_key)
      requireState(file && file.size === row.bytes && (table === "saved_files" || file.sha256 === row.sha256), "missing or corrupt " + table + " object")
      if (row.media_type) file.type = row.media_type
    }
  }
}

function groupSessions(db) {
  const groups = new Map()
  function group(name) {
    if (!groups.has(name)) groups.set(name, { name, ids: [] })
    return groups.get(name)
  }
  const sessions = db.prepare("SELECT id, owner, options FROM sessions ORDER BY rowid").all()
  for (const { id, owner, options } of sessions) {
    requireState(/^hs_[a-zA-Z0-9_-]{8,96}$/.test(id), "unroutable session")
    const config = JSON.parse(options || "{}")
    requireState(config?.engine !== "pi-durable", "Pi sessions require separate migration")
    if (owner !== null) {
      requireState(owner.length > 0 && owner.length <= 200 && /^[ -~]+$/.test(owner) && owner === owner.trim(), "invalid owner")
      group("owner:" + owner)
    }
    requireState(owner || !SESSION_CELL_ID.test(id), "missing owner for session cell")
    const ownCell = !owner || SESSION_CELL_ID.test(id)
    const target = group(ownCell ? "session:" + id : "owner:" + owner)
    target.ids.push(id)
    if (ownCell && owner) target.owner = owner
    if (config?.memoryOf) {
      requireState(!ownCell && !SESSION_CELL_ID.test(config.memoryOf) &&
        db.prepare("SELECT 1 FROM sessions WHERE id=? AND owner=?").get(config.memoryOf, owner), "cross-cell memory reference")
    }
  }
  for (const { owner } of db.prepare("SELECT DISTINCT owner FROM owner_memory").all()) group("owner:" + owner)
  for (const { key } of db.prepare("SELECT key FROM cells_meta").all()) {
    requireState(key.startsWith("memory_adopted:"), "existing cell state or pending cleanup")
    group("owner:" + key.slice("memory_adopted:".length))
  }
  requireState(groups.size, "no sessions or owner data in source")
  return { groups, sessions }
}

const filter = (table, group) => {
  const owner = group.name.startsWith("owner:") ? group.name.slice(6) : null
  if (table === "sessions") return ["id IN (SELECT id FROM selected)"]
  if (table === "owner_memory") return ["owner = ?", owner]
  if (table === "cells_meta") return ["key = ?", owner && "memory_adopted:" + owner]
  if (table === "storage_deletions") return ["0"]
  return ["session_id IN (SELECT id FROM selected)"]
}

async function convertCell(db, group, tables, counts, scratch) {
  const target = new DatabaseSync(":memory:")
  try {
    target.exec("PRAGMA foreign_keys=OFF")
    target.prepare("ATTACH DATABASE ? AS src").run(db)
    target.exec("CREATE TEMP TABLE selected (id TEXT PRIMARY KEY)")
    const select = target.prepare("INSERT INTO selected VALUES (?)")
    for (const id of group.ids) select.run(id)
    for (const { name, sql } of tables) {
      target.exec(sql)
      const [condition, ...params] = name === "meta" ? ["1"] : filter(name, group)
      const result = target.prepare(`INSERT INTO main."${name}" (rowid, ${columns(target, name)}) SELECT rowid,* FROM src."${name}" WHERE ${condition}`).run(...params)
      if (name !== "meta") counts[name] -= Number(result.changes)
    }
    for (const { sql } of target.prepare("SELECT sql FROM src.sqlite_schema WHERE type='index' AND sql IS NOT NULL ORDER BY rowid").all()) target.exec(sql)
    if (group.owner) {
      target.prepare("INSERT INTO cells_meta VALUES ('owner', ?), ('import', 'live')").run(group.owner)
    }
    if (group.name.startsWith("owner:")) {
      target.prepare(`INSERT INTO owner_directory
        (session_id, owner, title, ref, created_at, updated_at, has_turns, deleted, version)
        SELECT id, owner, title, ref, created_at, updated_at, EXISTS(SELECT 1 FROM src.turns WHERE session_id=s.id), 0, 0
        FROM src.sessions s WHERE owner=? AND id NOT IN (SELECT id FROM selected)`).run(group.name.slice(6))
    }
    target.exec("DROP TABLE selected; DETACH DATABASE src")
    integrity(target)
    const id = cellId(namespace, group.name)
    const storage = { sql: sqlSource(target), kv: { list: () => [["cell", group.name]] }, getAlarm: () => null }
    const snapshot = await cellTransfer.snapshotCell({ id, storage }, STAGE_MAX_BYTES)
    writeFileSync(join(scratch, id), snapshot.body, { mode: 0o600, flag: "wx" })
    return { id, digest: snapshot.digest, family: group.owner ? "owner:" + group.owner : group.name }
  } finally {
    target.close()
  }
}

function columns(db, name) {
  return db.prepare(`PRAGMA main.table_info("${name}")`).all().map(row => '"' + row.name.replaceAll('"', '""') + '"').join(",")
}

export async function plan(backup, scratch) {
  const entries = checkBackup(backup)
  const files = entries.filter(item => item.path.startsWith("files/")).map(item => ({ ...item, key: item.path.slice(6) }))
  const path = join(scratch, filename)
  for (const entry of entries.filter(item => !item.path.startsWith("files/"))) {
    copyFileSync(join(backup, "volume", entry.path), join(scratch, entry.path))
  }
  const source = new DatabaseSync(path)
  try {
    integrity(source)
    requireState(source.prepare("SELECT 1 FROM sqlite_schema WHERE name='sessions' AND type='table'").get(), "missing sessions table")
    if (source.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='meta'").get()) {
      const version = source.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value
      requireState(/^[1-9]$/.test(version), "unsupported schema version")
    }
  } finally {
    source.close()
  }
  const driver = nodeSqlite(path)
  try {
    requireState(!new Store(driver).migrationError, "schema upgrade failed on copy")
  } finally {
    driver.close()
  }
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    integrity(db)
    requireState(!db.prepare("SELECT 1 FROM turns WHERE status IN ('running','queued')").get(), "drain active turns first")
    for (const table of ["owner_directory", "directory_outbox", "session_forwards", "split_progress", "split_handoff", "storage_deletions"]) {
      requireState(!db.prepare("SELECT 1 FROM " + table).get(), "drain or reconcile " + table + " first")
    }
    requireState(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('view','trigger')").get(), "unexpected schema objects")
    const tables = db.prepare("SELECT name, sql FROM sqlite_schema WHERE type='table' ORDER BY rowid").all()
    const counts = {}
    for (const { name } of tables) {
      requireState(/^[a-z_]+$/.test(name) && !name.startsWith("sqlite_"), "unsupported table")
      counts[name] = db.prepare("SELECT COUNT(*) AS n FROM " + name).get().n
    }
    const remaining = { ...counts }
    checkFiles(db, files)
    const { groups, sessions } = groupSessions(db)
    const cells = []
    for (const group of groups.values()) cells.push(await convertCell(path, group, tables, remaining, scratch))
    for (const [name, count] of Object.entries(remaining)) requireState(name === "meta" || count === 0, "unmapped rows in " + name)
    return { cells, files, sessions, counts }
  } finally {
    db.close()
  }
}
