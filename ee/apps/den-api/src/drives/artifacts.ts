import { and, eq, or } from "@openwork-ee/den-db/drizzle"
import { DriveEntryTable as entries } from "@openwork-ee/den-db/schema"
import { db } from "../db.js"
import type { StorageDatabaseRef } from "../mcp-app-storage/backend.js"
import { byArtifact } from "./artifact-package.js"
import { authorize, type Caller } from "./connection.js"
import { cleanDriveStorage, ready, rowAt } from "./files.js"
import { DriveError, publicItem } from "./model.js"
import { syncCloudFiles } from "./workspaces.js"
import { expireApprovals } from "./approvals.js"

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

export function startDriveMaintenance() {
  let running = false
  let cleanupAt = 0
  const timer = setInterval(async () => {
    if (running) return
    running = true
    try {
      await syncCloudFiles()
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
