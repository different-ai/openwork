import { removeArtifact } from "../drives/artifacts.js"
import type { StorageDatabaseRef } from "./backend.js"
import { getMcpAppStorageHosts } from "./index.js"
import { resolveStorageBackend } from "./placement.js"
import {
  listMcpAppStoragePendingDelete,
  listOrganizationMcpAppStorage,
  markMcpAppStorageDeleted,
  markOrganizationMcpAppStorageDeleted,
  finishMcpAppStorageDelete,
  type McpAppStorageRecord,
} from "./registry.js"

const RETRY_BATCH = 50

async function purge(record: McpAppStorageRecord, forget = false): Promise<boolean> {
  if (["copying", "activating", "releasing"].includes(record.migrationState)) return false
  const ref: StorageDatabaseRef = { organizationId: record.organizationId, appId: record.appId }
  try {
    const backend = resolveStorageBackend(getMcpAppStorageHosts(), ref, record.backend)
    await backend.delete(ref)
    await finishMcpAppStorageDelete(record, forget)
    return true
  } catch {
    console.error("mcp_app_storage_delete_failed", { organizationId: ref.organizationId, appId: ref.appId })
    return false
  }
}

export async function retryMcpAppStorageDeletes(limit = RETRY_BATCH): Promise<{ deleted: number; failed: number }> {
  let deleted = 0
  let failed = 0
  try {
    for (const record of await listMcpAppStoragePendingDelete(limit)) {
      if (await purge(record)) deleted++
      else failed++
    }
  } catch {
    console.error("mcp_app_storage_delete_failed", {})
    failed++
  }
  return { deleted, failed }
}

export async function deleteMcpAppStorage(ref: StorageDatabaseRef): Promise<void> {
  try {
    await markMcpAppStorageDeleted(ref)
    await removeArtifact(ref)
    await retryMcpAppStorageDeletes()
  } catch {
    console.error("mcp_app_storage_delete_failed", { organizationId: ref.organizationId, appId: ref.appId })
  }
}

export async function deleteOrganizationMcpAppStorage(organizationId: string): Promise<{ deleted: number; failed: number }> {
  let deleted = 0
  let failed = 0
  try {
    await markOrganizationMcpAppStorageDeleted(organizationId)
    for (const record of await listOrganizationMcpAppStorage(organizationId)) {
      if (await purge(record, true)) deleted++
      else failed++
    }
  } catch {
    console.error("mcp_app_storage_delete_failed", { organizationId })
    failed++
  }
  return { deleted, failed }
}

export function startMcpAppStorageDeleteRetries(intervalMs = 10 * 60_000): () => void {
  const timer = setInterval(() => { void retryMcpAppStorageDeletes() }, intervalMs)
  timer.unref()
  return () => clearInterval(timer)
}
