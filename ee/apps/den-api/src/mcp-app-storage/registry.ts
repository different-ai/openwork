import { and, eq, isNotNull, isNull } from "@openwork-ee/den-db/drizzle"
import { McpAppStorageTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { scheduleArtifact } from "../drives/artifacts.js"
import { automationAffectedRows } from "../automations/update-result.js"
import { ORGANIZATION_DELETION_METADATA_KEY } from "../organization-metadata.js"
import { readOrganizationMetadata } from "@openwork/types/den/managed-models-policy"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "../db.js"
import type { McpAppStorageBackendKind, StorageDatabaseRef } from "./backend.js"
import { McpAppStorageError } from "./service.js"

export type McpAppStorageRecord = {
  appId: string
  organizationId: string
  backend: string
  migrationState: typeof McpAppStorageTable.$inferSelect.migrationState
  migrationAttempts: number
  migratedAt: Date | null
  rowCount: number
  sizeBytes: number
  deletedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

function record(row: typeof McpAppStorageTable.$inferSelect): McpAppStorageRecord {
  return {
    appId: row.configObjectId,
    organizationId: row.organizationId,
    backend: row.backend,
    migrationState: row.migrationState,
    migrationAttempts: row.migrationAttempts,
    migratedAt: row.migratedAt,
    rowCount: row.rowCount,
    sizeBytes: row.sizeBytes,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function appId(ref: StorageDatabaseRef) {
  return normalizeDenTypeId("configObject", ref.appId)
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

async function organizationKeepsBindings(tx: Transaction, organizationId: string) {
  const [org] = await tx.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable)
    .where(eq(OrganizationTable.id, normalizeDenTypeId("organization", organizationId))).for("share")
  return org && !(ORGANIZATION_DELETION_METADATA_KEY in readOrganizationMetadata(org.metadata))
}

export async function readMcpAppStorageRecord(ref: StorageDatabaseRef, database: Transaction | typeof db.$primary = db.$primary): Promise<McpAppStorageRecord | null> {
  const [row] = await database.select().from(McpAppStorageTable).where(eq(McpAppStorageTable.configObjectId, appId(ref))).limit(1)
  return row && row.organizationId === normalizeDenTypeId("organization", ref.organizationId) ? record(row) : null
}

export async function claimMcpAppStorage(ref: StorageDatabaseRef, backend: McpAppStorageBackendKind): Promise<McpAppStorageRecord> {
  const result = await db.transaction(async (tx) => {
    if (!await organizationKeepsBindings(tx, ref.organizationId)) {
      throw new McpAppStorageError("storage_failed", "This organization is being removed and cannot save new artifact data.")
    }
    const inserted = await tx.insert(McpAppStorageTable).ignore().values({
      configObjectId: appId(ref), organizationId: normalizeDenTypeId("organization", ref.organizationId), backend,
    })
    const claimed = await readMcpAppStorageRecord(ref, tx)
    if (!claimed) throw new Error("The artifact storage record belongs to another organization.")
    return { claimed, placed: automationAffectedRows(inserted) === 1 }
  })
  if (result.placed) console.info("mcp_app_storage_placed", { organizationId: ref.organizationId, appId: ref.appId, backend: result.claimed.backend })
  return result.claimed
}

export async function recordMcpAppStorageUsage(ref: StorageDatabaseRef, usage: { rowCount: number; sizeBytes: number }): Promise<void> {
  await scheduleArtifact(ref)
  await db.update(McpAppStorageTable).set(usage)
    .where(and(eq(McpAppStorageTable.configObjectId, appId(ref)), isNull(McpAppStorageTable.deletedAt)))
}

export async function markMcpAppStorageDeleted(ref: StorageDatabaseRef): Promise<void> {
  await db.update(McpAppStorageTable).set({ deletedAt: new Date() })
    .where(and(eq(McpAppStorageTable.configObjectId, appId(ref)), isNull(McpAppStorageTable.deletedAt)))
}

export async function markOrganizationMcpAppStorageDeleted(organizationId: string): Promise<void> {
  await db.update(McpAppStorageTable).set({ deletedAt: new Date() })
    .where(and(eq(McpAppStorageTable.organizationId, normalizeDenTypeId("organization", organizationId)), isNull(McpAppStorageTable.deletedAt)))
}

export async function listOrganizationMcpAppStorage(organizationId: string): Promise<McpAppStorageRecord[]> {
  const rows = await db.$primary.select().from(McpAppStorageTable)
    .where(eq(McpAppStorageTable.organizationId, normalizeDenTypeId("organization", organizationId)))
  return rows.map(record)
}

export async function listMcpAppStoragePendingDelete(limit: number): Promise<McpAppStorageRecord[]> {
  const rows = await db.$primary.select().from(McpAppStorageTable).where(isNotNull(McpAppStorageTable.deletedAt)).limit(limit)
  return rows.map(record)
}

export async function removeMcpAppStorageRecord(ref: StorageDatabaseRef, database: Transaction | typeof db = db): Promise<void> {
  await database.delete(McpAppStorageTable)
    .where(and(eq(McpAppStorageTable.configObjectId, appId(ref)), isNotNull(McpAppStorageTable.deletedAt)))
}

export async function finishMcpAppStorageDelete(ref: McpAppStorageRecord, forget: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    if (forget || !await organizationKeepsBindings(tx, ref.organizationId)) {
      await removeMcpAppStorageRecord(ref, tx)
      return
    }
    if (!ref.deletedAt) return
    await tx.update(McpAppStorageTable).set({ deletedAt: null, rowCount: 0, sizeBytes: 0 })
      .where(and(eq(McpAppStorageTable.configObjectId, appId(ref)), eq(McpAppStorageTable.deletedAt, ref.deletedAt)))
  })
}
