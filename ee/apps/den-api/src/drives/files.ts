import { randomUUID } from "node:crypto"
import { and, eq, inArray, lt, sql } from "@openwork-ee/den-db/drizzle"
import { DriveEntryTable as entries } from "@openwork-ee/den-db/schema"
import { db } from "../db.js"
import { authorize, provider, readConnection, root, type Connection, type Owner, type Tx } from "./connection.js"
import { checkChange, DIRECT_LIMIT, DriveError, drivePath, hash, ordinary, parentOf, PROXY_LIMIT, publicItem, UPLOAD_TTL } from "./model.js"
import { readBytes } from "./s3.js"

export type Entry = typeof entries.$inferSelect
export type PackageKind = Exclude<Entry["kind"], "file" | "folder" | "data">
export const scope = (owner: Owner) => and(eq(entries.organizationId, owner.organizationId), eq(entries.memberId, owner.memberId))
export const ready = (owner: Owner) => and(scope(owner), eq(entries.state, "ready"))
const missing = () => new DriveError(404, "This file is no longer available. Refresh Drive.")
const conflict = () => new DriveError(409, "Another change is in progress. Refresh Drive and try again.")
const stagedKey = (config: Connection, entry: Entry) => [root(config), entry.memberId, ".staging", entry.id].join("/")
export const newEntry = (owner: Owner, path: string, kind: Entry["kind"]): Entry => ({
  id: randomUUID(), organizationId: owner.organizationId, memberId: owner.memberId, path, pathHash: hash(path), kind,
  state: "ready", syncToken: null, syncAt: null, objectKey: null, previousId: null, sizeBytes: 0, sha256: null, title: null, preview: null,
  resourceId: null, expiresAt: null, updatedAt: new Date(),
})

export async function rowAt(owner: Owner, path: string, database: Tx | typeof db.$primary = db.$primary) {
  const [row] = await database.select().from(entries).where(and(ready(owner), eq(entries.pathHash, hash(path)))).limit(1)
  return row?.path === path ? row : null
}

async function usage(owner: Owner, database: Tx | typeof db.$primary) {
  const [result] = await database.select({
    used: sql<number>`coalesce(sum(case when ${entries.state} = 'ready' then ${entries.sizeBytes} else 0 end), 0)`,
    reserved: sql<number>`coalesce(sum(case when ${entries.state} <> 'ready' then ${entries.sizeBytes} else 0 end), 0)`,
    count: sql<number>`count(*)`,
  }).from(entries).where(scope(owner))
  return { usedBytes: Number(result.used), reservedBytes: Number(result.reserved), count: Number(result.count) }
}

export async function listDrive(owner: Owner, raw: string, packages = true) {
  const path = drivePath(raw, true)
  const config = await authorize(owner)
  if (path && (await rowAt(owner, path))?.kind !== "folder") throw missing()
  const [items, stats] = await Promise.all([
    db.$primary.select().from(entries).where(and(ready(owner), sql`${entries.kind} <> 'data'`)),
    usage(owner, db.$primary),
  ])
  const children = items.filter(row => ordinary(row.kind) ? parentOf(row.path) === path : packages && !path)
  const sizes = packages && !path ? await db.$primary.select({
    resource: entries.resourceId, size: sql<number>`sum(${entries.sizeBytes})`,
  }).from(entries).where(and(ready(owner), eq(entries.kind, "data"))).groupBy(entries.resourceId) : []
  const bytes = new Map(sizes.map(r => [r.resource, Number(r.size)]))
  return {
    items: children.map(row => publicItem(ordinary(row.kind) ? row : { ...row, sizeBytes: bytes.get(row.id) ?? 0 })),
    usedBytes: stats.usedBytes, reservedBytes: stats.reservedBytes, quotaBytes: config.quotaBytes,
    directUploads: config.directUploads, maxFileBytes: config.directUploads ? DIRECT_LIMIT : PROXY_LIMIT,
  }
}

async function validateTarget(owner: Owner, tx: Tx, path: string, expected: string | null) {
  const nearby = await tx.select().from(entries).where(and(scope(owner),
    inArray(entries.pathHash, [hash(path), hash(parentOf(path))]), inArray(entries.state, ["pending", "ready"])))
  if (nearby.some(row => row.state === "pending" && row.path === path)) throw conflict()
  checkChange(nearby.filter(row => row.state === "ready"), path, expected)
}

export async function mkdir(owner: Owner, raw: string) {
  const path = drivePath(raw)
  return db.transaction(async tx => {
    await authorize(owner, tx)
    await validateTarget(owner, tx, path, null)
    if ((await usage(owner, tx)).count >= 10000) throw new DriveError(409, "Drive has reached its item limit.")
    const row = newEntry(owner, path, "folder")
    await tx.insert(entries).values(row)
    return publicItem(row)
  })
}

export function packagePath(kind: PackageKind, resource: string) {
  return kind === "workbot" ? ".workbot" : "." + kind + "s/" + resource
}

export async function managedFolder(owner: Owner, kind: PackageKind, resourceId: string, title: string, preview?: string) {
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(resourceId)) throw new DriveError(400, "Invalid Drive resource.")
  const path = packagePath(kind, resourceId)
  return db.transaction(async tx => {
    await authorize(owner, tx)
    const current = await rowAt(owner, path, tx)
    const labels = { title: title.slice(0, 255), preview: preview?.slice(0, 360) ?? null }
    if (current) {
      if (current.title !== labels.title || current.preview !== labels.preview) {
        await tx.update(entries).set({ ...labels, updatedAt: new Date() }).where(eq(entries.id, current.id))
      }
      return { ...current, ...labels }
    }
    const folder = { ...newEntry(owner, path, kind), ...labels, resourceId }
    await tx.insert(entries).values(folder)
    return folder
  })
}

type Change = { path: string; expected: string | null; size: number; folder?: Entry; direct?: boolean; digest?: string }
async function reserve(owner: Owner, change: Change) {
  const { size, expected, folder, direct } = change
  const path = folder ? folder.path + "/" + change.path : drivePath(change.path)
  return db.transaction(async tx => {
    // All writers lock this membership before checking versions and totals. No network I/O under the lock.
    const config = await authorize(owner, tx)
    if (direct && !config.directUploads) throw new DriveError(403, "Use the connection through OpenWork.")
    if (!Number.isSafeInteger(size) || size < 0 || size > (direct ? DIRECT_LIMIT : PROXY_LIMIT)) throw new DriveError(413, "Choose a smaller file.")
    if (folder) {
      if ((await rowAt(owner, folder.path, tx))?.id !== folder.id) throw missing()
      const current = await rowAt(owner, path, tx)
      if ((current?.id ?? null) !== expected) throw conflict()
    } else await validateTarget(owner, tx, path, expected)
    const stats = await usage(owner, tx)
    if (stats.usedBytes + stats.reservedBytes + size > config.quotaBytes) throw new DriveError(409, "There isn't enough space in My Drive. Free up space and try again.")
    if (stats.count >= 10000) throw new DriveError(409, "Drive has reached its item limit.")
    const entry = newEntry(owner, path, folder ? "data" : "file")
    const key = [root(config), owner.memberId, folder ? path : "files/" + path, entry.id].join("/")
    if (Buffer.byteLength(key) > 1024) throw new DriveError(400, "Use a shorter path.")
    entry.state = "pending"
    entry.previousId = expected
    entry.resourceId = folder?.id ?? null
    entry.sizeBytes = size
    entry.sha256 = change.digest ?? null
    entry.objectKey = key
    entry.expiresAt = new Date(Date.now() + UPLOAD_TTL)
    await tx.insert(entries).values(entry)
    return { entry, config }
  })
}

async function dispose(config: Connection, row: Entry) {
  if (row.objectKey) await provider(config).remove(row.objectKey)
  await db.delete(entries).where(and(eq(entries.id, row.id), eq(entries.state, "retired")))
}

async function publish(owner: Owner, entry: Entry, config: Connection, direct = false, folder?: Entry) {
  const prior = await db.transaction(async tx => {
    const active = await authorize(owner, tx)
    if (folder) {
      const [bound] = await tx.select().from(entries).where(and(ready(owner), eq(entries.id, folder.id))).for("update")
      if (!bound || bound.syncToken !== folder.syncToken) throw conflict()
    }
    if (direct && !active.directUploads) throw new DriveError(403, "Direct uploads are disabled.")
    const [reservation] = await tx.select().from(entries).where(and(scope(owner), eq(entries.id, entry.id), eq(entries.state, "pending"))).for("update")
    if (!reservation?.expiresAt || reservation.expiresAt.getTime() <= Date.now()) throw conflict()
    const current = await rowAt(owner, entry.path, tx)
    if ((current?.id ?? null) !== entry.previousId) throw conflict()
    if (current) await tx.update(entries).set({ state: "retired", expiresAt: new Date() }).where(eq(entries.id, current.id))
    await tx.update(entries).set({ state: "ready", objectKey: entry.objectKey, expiresAt: null, updatedAt: new Date() }).where(eq(entries.id, entry.id))
    if (entry.resourceId) await tx.update(entries).set({ updatedAt: new Date() }).where(and(ready(owner), eq(entries.id, entry.resourceId)))
    return current
  })
  if (prior) await dispose(config, prior).catch(() => {})
}

export async function saveBytes(owner: Owner, path: string, bytes: Uint8Array<ArrayBuffer>, expected: string | null, folder?: Entry) {
  const { entry, config } = await reserve(owner, { path, size: bytes.byteLength, digest: hash(bytes), expected, folder })
  try {
    await provider(config).put(entry.objectKey!, bytes)
    await publish(owner, entry, config, false, folder)
    return entry
  } catch (error) {
    // A lost response can mean COMMIT succeeded. Only retire an uncommitted reservation.
    await db.update(entries).set({ state: "retired", expiresAt: new Date() }).where(and(eq(entries.id, entry.id), eq(entries.state, "pending"))).catch(() => {})
    throw error
  }
}

export async function startDirect(owner: Owner, path: string, size: number, expected: string | null) {
  const { config, entry } = await reserve(owner, { path, size, expected, direct: true })
  return { id: entry.id, url: await provider(config).signUpload(stagedKey(config, entry), size) }
}

export async function finishDirect(owner: Owner, id: string) {
  const config = await authorize(owner)
  if (!config.directUploads) throw new DriveError(403, "Direct uploads are disabled.")
  const [row] = await db.$primary.select().from(entries).where(and(scope(owner), eq(entries.id, id), eq(entries.kind, "file"))).limit(1)
  if (!row || row.sha256 || row.state === "retired") throw missing()
  if (row.state === "ready") return publicItem(row)
  if (!row.expiresAt || row.expiresAt.getTime() <= Date.now()) throw conflict()
  // Each finalize has a different destination. A late retry can never overwrite the winner.
  const target = row.objectKey! + "-" + randomUUID()
  const storage = provider(config)
  try {
    await storage.promote(stagedKey(config, row), target, row.sizeBytes)
    await publish(owner, { ...row, objectKey: target }, config, true)
  } catch (error) {
    const [saved] = await db.$primary.select().from(entries).where(eq(entries.id, id)).limit(1)
    if (saved?.objectKey !== target) await storage.remove(target).catch(() => {})
    if (saved?.state === "ready") return publicItem(saved)
    throw error
  }
  await storage.remove(stagedKey(config, row)).catch(() => {})
  return publicItem(row)
}

export async function download(owner: Owner, id: string, folder?: Entry) {
  const config = await authorize(owner)
  const [row] = await db.$primary.select().from(entries).where(and(ready(owner), eq(entries.id, id))).limit(1)
  if (!row?.objectKey || (folder ? row.kind !== "data" || row.resourceId !== folder.id : row.kind !== "file")) throw missing()
  const response = await provider(config).get(row.objectKey)
  if (response.headers.get("content-length") !== String(row.sizeBytes)) {
    await response.body?.cancel()
    throw new DriveError(503, "Stored file size changed. Check the storage connection.")
  }
  return { row, body: response.body }
}

export async function readFile(owner: Owner, entry: Entry, folder?: Entry) {
  const { row, body } = await download(owner, entry.id, folder)
  const bytes = await readBytes(body, row.sizeBytes)
  if (bytes.byteLength !== row.sizeBytes || (row.sha256 && hash(bytes) !== row.sha256)) throw new DriveError(503, "Stored file failed its integrity check.")
  return bytes
}

export async function removeEntry(owner: Owner, id: string, folder?: Entry) {
  const { row, config } = await db.transaction(async tx => {
    const config = await authorize(owner, tx)
    const [row] = await tx.select().from(entries).where(and(ready(owner), eq(entries.id, id))).limit(1)
    if (!row || (folder ? row.kind !== "data" || row.resourceId !== folder.id : !ordinary(row.kind))) throw missing()
    if (row.kind === "folder") {
      const [child] = await tx.select({ id: entries.id }).from(entries).where(and(scope(owner), inArray(entries.state, ["ready", "pending"]),
        sql`locate(${row.path + "/"}, binary ${entries.path}) = 1`)).limit(1)
      if (child) throw new DriveError(409, "Empty the folder before deleting it.")
    }
    await tx.update(entries).set({ state: "retired", expiresAt: new Date() }).where(eq(entries.id, id))
    return { row, config }
  })
  await dispose(config, row).catch(() => {})
}

export async function cleanDriveStorage() {
  const now = new Date()
  const stale = await db.$primary.select().from(entries).where(and(inArray(entries.state, ["pending", "retired"]), lt(entries.expiresAt, now))).limit(50)
  for (const row of stale) {
    const config = await readConnection(row.organizationId)
    if (!config) continue
    try {
      if (row.state === "pending") {
        await db.update(entries).set({ state: "retired" }).where(and(eq(entries.id, row.id), eq(entries.state, "pending"), lt(entries.expiresAt, now)))
        const [retired] = await db.$primary.select().from(entries).where(and(eq(entries.id, row.id), eq(entries.state, "retired"))).limit(1)
        if (!retired) continue
      }
      if (row.kind === "file" && !row.sha256) await provider(config).remove(stagedKey(config, row))
      await dispose(config, row)
    } catch {
      await db.update(entries).set({ expiresAt: new Date(Date.now() + 600_000) }).where(eq(entries.id, row.id))
    }
  }
}
