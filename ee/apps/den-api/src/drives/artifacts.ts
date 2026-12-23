import { randomUUID } from "node:crypto"
import { and, desc, eq, isNull, lt, or } from "@openwork-ee/den-db/drizzle"
import { ConfigObjectVersionTable as versions, DriveEntryTable as entries, McpAppStorageTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "../db.js"
import { getMcpAppStorageHosts } from "../mcp-app-storage/index.js"
import { resolveStorageBackend } from "../mcp-app-storage/placement.js"
import { type StorageDatabaseRef } from "../mcp-app-storage/backend.js"
import { authorize, type Caller, type Tx } from "./connection.js"
import { cleanDriveStorage, newEntry, packagePath, ready, rowAt, saveSnapshot, type Entry } from "./files.js"
import { DriveError, hash, publicItem } from "./model.js"
import { syncCloudFiles } from "./workspaces.js"
import { expireApprovals } from "./approvals.js"
import { automationUpdateChangedRows } from "../automations/update-result.js"

const dirty = () => ({ syncToken: randomUUID(), syncAt: new Date(), expiresAt: null })

export async function bindArtifact(tx: Tx, caller: Caller, id: string, title: string, preview: string | null) {
  await authorize(caller, tx)
  await tx.insert(entries).values({
    ...newEntry(caller, packagePath("artifact", id), "artifact"), resourceId: id,
    title: title.slice(0, 255), preview: preview?.slice(0, 360) ?? null, ...dirty(),
  })
}

const byArtifact = (ref: StorageDatabaseRef) => and(
  eq(entries.organizationId, normalizeDenTypeId("organization", ref.organizationId)),
  eq(entries.kind, "artifact"), eq(entries.resourceId, ref.appId), eq(entries.state, "ready"),
)

export async function scheduleArtifact(ref: StorageDatabaseRef, database: Tx | typeof db = db, labels?: { title: string; preview: string }) {
  await database.update(entries).set({
    ...dirty(), ...(labels && { title: labels.title.slice(0, 255), preview: labels.preview.slice(0, 360) }),
  }).where(byArtifact(ref))
}

export async function removeArtifact(ref: StorageDatabaseRef) {
  await db.transaction(async tx => {
    const [folder] = await tx.select().from(entries).where(byArtifact(ref)).for("update")
    if (!folder) return
    await tx.update(entries).set({ state: "retired", expiresAt: new Date(), syncToken: null, syncAt: null })
      .where(and(ready(folder), or(eq(entries.id, folder.id), eq(entries.resourceId, folder.id))))
  })
}

export async function artifactPreview(caller: Caller, id: string) {
  await authorize(caller)
  const missing = () => new DriveError(404, "This artifact is no longer available.")
  const [folder] = await db.$primary.select().from(entries).where(and(
    ready(caller), eq(entries.id, id), eq(entries.kind, "artifact"),
  )).limit(1)
  if (!folder?.resourceId || !caller.userId) throw missing()
  const { resolveMcpMemberIdentity } = await import("../mcp/external-capabilities.js")
  const { loadMcpAppServerDefinition, McpAppError } = await import("../mcp-apps.js")
  const member = await resolveMcpMemberIdentity(caller)
  if (!member || member.orgMembershipId !== caller.memberId) throw missing()
  const definition = await loadMcpAppServerDefinition({
    organizationId: caller.organizationId, member, appId: folder.resourceId,
  }).catch(error => {
    if (error instanceof McpAppError) throw missing()
    throw error
  })
  const [source, database] = await Promise.all(["app.json", "database.sqlite"].map(name => rowAt(caller, folder.path + "/" + name)))
  return {
    title: definition.app.title, description: definition.app.description, text: definition.app.textFallback,
    collections: definition.storage?.collections.map(item => item.name) ?? [],
    appBytes: source?.sizeBytes ?? 0, databaseBytes: database?.sizeBytes ?? 0,
    savedAt: source?.updatedAt.toISOString() ?? null, sync: publicItem(folder).sync,
  }
}

async function snapshot(folder: Entry) {
  const organizationId = folder.organizationId
  if (!folder.resourceId) throw new Error("Missing artifact binding")
  const appId = normalizeDenTypeId("configObject", folder.resourceId)
  await authorize(folder)
  const [version] = await db.$primary.select().from(versions).where(and(
    eq(versions.organizationId, organizationId), eq(versions.configObjectId, appId),
  )).orderBy(desc(versions.createdAt), desc(versions.id)).limit(1)
  if (!version || version.isDeletedVersion) return removeArtifact({ organizationId, appId })
  const [claim] = await db.$primary.select().from(McpAppStorageTable).where(and(
    eq(McpAppStorageTable.organizationId, organizationId), eq(McpAppStorageTable.configObjectId, appId), isNull(McpAppStorageTable.deletedAt),
  )).limit(1)
  let database: Uint8Array<ArrayBuffer> | null = null
  if (claim) {
    const ref = { organizationId, appId }
    const backend = resolveStorageBackend(getMcpAppStorageHosts(), ref, claim.backend)
    const bytes = await backend.export(ref)
    if (bytes) database = new Uint8Array(bytes)
    else if (claim.rowCount > 0 || await rowAt(folder, folder.path + "/database.sqlite")) throw new Error("Artifact export incomplete")
  }
  const manifest = { appId, revisionId: version.id, schema: version.schemaVersion,
    source: JSON.parse(version.rawSourceText ?? "{}"), app: version.normalizedPayloadJson,
    database: database ? { name: "database.sqlite", sizeBytes: database.length, sha256: hash(database) } : null }
  await saveSnapshot(folder, [
    { path: "app.json", bytes: new TextEncoder().encode(JSON.stringify(manifest)) },
    ...(database ? [{ path: "database.sqlite", bytes: database }] : []),
  ])
}

export async function syncArtifacts(limit = 10) {
  const due = await db.$primary.select().from(entries).where(and(
    eq(entries.state, "ready"), eq(entries.kind, "artifact"), lt(entries.syncAt, new Date()),
  )).orderBy(entries.syncAt).limit(limit)
  for (const folder of due) {
    if (!folder.syncToken) continue
    const match = and(eq(entries.id, folder.id), eq(entries.syncToken, folder.syncToken))
    const lease = new Date(Date.now() + 120_000)
    const claimed = await db.update(entries).set({ syncAt: lease, expiresAt: lease }).where(and(match, lt(entries.syncAt, new Date())))
    if (!automationUpdateChangedRows(claimed)) continue
    try {
      await snapshot(folder)
      await db.update(entries).set({ syncToken: null, syncAt: null, expiresAt: null }).where(match)
    } catch {
      await db.update(entries).set({ syncAt: new Date(Date.now() + 60_000), expiresAt: null }).where(match)
    }
  }
}

export function startDriveMaintenance() {
  let running = false
  let cleanupAt = 0
  const timer = setInterval(async () => {
    if (running) return
    running = true
    try {
      await Promise.all([syncArtifacts(), syncCloudFiles()])
      if (Date.now() >= cleanupAt) {
        await cleanDriveStorage()
        await expireApprovals()
        cleanupAt = Date.now() + 60_000
      }
    } catch {
      console.warn("drive_maintenance_failed")
    } finally {
      running = false
    }
  }, 5000)
  timer.unref()
  return () => clearInterval(timer)
}
