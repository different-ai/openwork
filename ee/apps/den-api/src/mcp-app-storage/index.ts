import { env } from "../env.js"
import type { McpAppStorageBackend } from "./backend.js"
import { createMcpAppStorageBackend } from "./backends.js"

export const artifactStorageSupported = env.features.deployment === "cloud"

let configured: McpAppStorageBackend | null | undefined

export function getMcpAppStorageBackend(): McpAppStorageBackend | null {
  if (configured === undefined) {
    const config = env.artifactStorage.backend
    configured = config ? createMcpAppStorageBackend(config) : null
    if (!config) console.warn("artifact_storage_backend_unavailable", { reason: env.artifactStorage.unavailableReason })
  }
  return configured
}

let legacyCelld: McpAppStorageBackend | undefined

export function getMcpAppStorageHosts() {
  const config = env.artifactStorage.legacyCelld
  if (config) legacyCelld ??= createMcpAppStorageBackend(config)
  return { primary: getMcpAppStorageBackend(), legacyCelld }
}

export function setMcpAppStorageBackendForTests(backend: McpAppStorageBackend | null | undefined): void {
  configured = backend
}
