import { MCP_APP_STORAGE_SCHEMA, type McpAppStorageBackend } from "./backend.js"
import { createCelldStorageBackend } from "./celld-backend.js"
import type { ArtifactStorageBackendConfig } from "./config.js"
import { createLocalStorageBackend } from "./local-backend.js"

export function createMcpAppStorageBackend(config: ArtifactStorageBackendConfig): McpAppStorageBackend {
  return config.kind === "local"
    ? createLocalStorageBackend({ ...config, schema: MCP_APP_STORAGE_SCHEMA })
    : createCelldStorageBackend({ ...config, schema: MCP_APP_STORAGE_SCHEMA })
}
