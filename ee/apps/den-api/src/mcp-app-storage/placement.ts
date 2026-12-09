import { McpAppStorageBackendError, type McpAppStorageBackend, type StorageDatabaseRef } from "./backend.js"

export type StorageHosts = { primary: McpAppStorageBackend | null; legacyCelld?: McpAppStorageBackend | null }

export function resolveStorageBackend(hosts: StorageHosts, ref: StorageDatabaseRef, recorded: string): McpAppStorageBackend {
  for (const backend of [hosts.primary, hosts.legacyCelld]) {
    if (backend?.kind === recorded) return backend
  }
  console.error("mcp_app_storage_backend_mismatch", { organizationId: ref.organizationId, appId: ref.appId, recorded, configured: [hosts.primary?.kind, hosts.legacyCelld?.kind].filter(Boolean) })
  throw new McpAppStorageBackendError("The artifact storage backend has changed.")
}
