import { and, eq } from "@openwork-ee/den-db/drizzle"
import { DriveEntryTable as entries, McpAppStorageTable as stores } from "@openwork-ee/den-db/schema"
import { db } from "../db.js"
import {
  ArtifactMigrationInProgress, McpAppStorageBackendError,
  type McpAppStorageBackend, type StorageDatabaseRef, type StorageStatement,
} from "../mcp-app-storage/backend.js"
import { resolveStorageBackend, type StorageHosts } from "../mcp-app-storage/placement.js"
import { organizationKeepsBindings, readMcpAppStorageRecord } from "../mcp-app-storage/registry.js"
import { changed, commitDatabase, loadDriveArtifact, lockActiveArtifact, type DriveArtifact } from "./artifact-package.js"
import { changeDatabase, queryDatabase, restoreDatabase } from "./artifact-sqlite.js"
import { readFile, ready } from "./files.js"

const unavailable = () => new McpAppStorageBackendError("The Drive database is unavailable. No stored data was replaced.")

async function registry(ref: StorageDatabaseRef, artifact: DriveArtifact, primary: McpAppStorageBackend) {
  const { version, folder, source, manifest: { database } } = artifact
  if (!database) throw unavailable()
  const existing = await readMcpAppStorageRecord(ref)
  if (existing?.deletedAt) throw unavailable()
  if (existing && ["copying", "activating", "releasing"].includes(existing.migrationState)) {
    throw new ArtifactMigrationInProgress("Saved data is moving. Try again shortly.")
  }
  if (existing && existing.rowCount === database.rowCount && existing.sizeBytes === database.sizeBytes) return existing
  return db.transaction(async tx => {
    if (!await organizationKeepsBindings(tx, version.organizationId)) throw unavailable()
    const [locked] = await tx.select({ id: entries.id }).from(entries).where(and(ready(folder), eq(entries.id, source.id))).for("update")
    if (!locked) throw changed()
    await lockActiveArtifact(tx, version)
    const [claim] = await tx.select().from(stores).where(eq(stores.configObjectId, version.configObjectId)).for("update")
    const usage = { rowCount: database.rowCount, sizeBytes: database.sizeBytes }
    if (!claim) {
      await tx.insert(stores).values({
        organizationId: version.organizationId, configObjectId: version.configObjectId, backend: primary.kind, ...usage,
      })
    } else {
      if (claim.organizationId !== version.organizationId || claim.deletedAt || ["copying", "activating", "releasing"].includes(claim.migrationState)) throw unavailable()
      await tx.update(stores).set(usage).where(eq(stores.configObjectId, version.configObjectId))
    }
    const record = await readMcpAppStorageRecord(ref, tx)
    if (!record) throw unavailable()
    return record
  })
}

export async function driveStorage(
  ref: StorageDatabaseRef, hosts: StorageHosts, revisionId?: string, loaded?: DriveArtifact,
) {
  const artifact = loaded ?? await loadDriveArtifact(ref)
  if (!artifact) return null
  if (revisionId && (revisionId !== artifact.version.id || !artifact.manifest.app.storage)) throw changed()
  if (!artifact.database && !revisionId) return null
  if (!artifact.database || !artifact.manifest.database || !hosts.primary) throw unavailable()
  const record = await registry(ref, artifact, hosts.primary)
  const host = resolveStorageBackend(hosts, ref, record.backend)
  let current = artifact
  let head = artifact.manifest.database
  let copy: Promise<Uint8Array<ArrayBuffer>> | undefined
  const bytes = () => {
    if (!current.database) throw unavailable()
    return copy ??= readFile(current.folder, current.database, current.folder)
  }

  async function query(statement: StorageStatement) {
    if (host.kind === "local") return queryDatabase(await bytes(), head, statement)
    if (!host.drive) throw unavailable()
    const operation = { action: "query" as const, statement, head }
    const cached = await host.drive(ref, operation)
    if (cached) return cached
    await restoreDatabase(host.drive, ref, head, await bytes())
    const restored = await host.drive(ref, operation)
    if (!restored) throw unavailable()
    return restored
  }

  const backend: McpAppStorageBackend = {
    kind: host.kind,
    managesUsage: true,
    query: (_, statement) => query(statement),
    export: () => bytes(),
    delete: () => { throw unavailable() },
    async write(_, statements) {
      if (host.kind !== "local") await query({ sql: "SELECT 1" })
      const previous = head
      const update = await changeDatabase({ head, bytes: await bytes() }, statements)
      if (update.changes.some(n => n > 0)) {
        current = await commitDatabase(current, update, host.kind)
        head = update.head
        copy = Promise.resolve(update.bytes)
        await host.drive?.(ref, { action: "advance", previous, head, statements }).catch(() => null)
      }
      return { changes: update.changes, sizeBytes: head.sizeBytes }
    },
  }
  return { backend, record }
}
