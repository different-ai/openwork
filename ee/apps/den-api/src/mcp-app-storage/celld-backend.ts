import { waitForRestart } from "@openwork-ee/headless-protocol"
import { z } from "zod"
import {
  ArtifactMigrationInProgress,
  ArtifactRevisionConflict,
  McpAppStorageBackendError,
  type McpAppStorageBackend,
  type McpAppStorageSchema,
  type StorageDatabaseRef,
  type StorageStatement,
} from "./backend.js"
import { rebuildSqliteFile } from "./sqlite-file.js"

const DEN_ID = /^[a-z]{2,12}_[0-9a-z]{26}$/u
const REQUEST_TIMEOUT_MS = 15_000
const queryResult = z.object({ rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))).max(2_000) })
const writeResult = z.object({ changes: z.array(z.int().nonnegative()), sizeBytes: z.int().nonnegative() })

export function createCelldStorageBackend(input: { kind?: "celld" | "workerd"; url: string; token: string; schema: McpAppStorageSchema; fetch?: typeof fetch }): McpAppStorageBackend {
  const fetchRequest = waitForRestart(input.fetch ?? fetch)
  const base = input.url.replace(/\/+$/u, "")

  function pathFor(ref: StorageDatabaseRef) {
    if (!DEN_ID.test(ref.organizationId) || !DEN_ID.test(ref.appId)) {
      throw new McpAppStorageBackendError("The artifact database id is not valid.")
    }
    return `${base}/v1/databases/${ref.organizationId}/${ref.appId}`
  }

  async function request<T>(ref: StorageDatabaseRef, action: "query" | "write" | "delete" | "drive" | `drive-app/${string}`, init: RequestInit, parse: (response: Response) => Promise<T>): Promise<T> {
    const resource = pathFor(ref)
    try {
      const response = await fetchRequest(action === "delete" ? resource : `${resource}/${action}`, {
        ...init,
        headers: { authorization: `Bearer ${input.token}`, ...(init.body !== undefined ? { "content-type": action.startsWith("drive-app/") ? "application/octet-stream" : "application/json" } : {}) },
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (response.status === 409) {
        if (action === "drive" && z.object({ error: z.literal("drive_revision_conflict") }).safeParse(await response.json()).success) {
          throw new ArtifactRevisionConflict("This artifact changed. Reopen it and try again.")
        }
        throw new ArtifactMigrationInProgress("Saved data is temporarily read-only during migration. Try again shortly.")
      }
      return await parse(response)
    } catch (error) {
      if (error instanceof ArtifactMigrationInProgress || error instanceof ArtifactRevisionConflict) throw error
      throw new McpAppStorageBackendError(`The artifact database ${action} failed.`)
    }
  }

  function query(ref: StorageDatabaseRef, statement: StorageStatement, onRevision?: (revision: string | null) => void) {
    const trackRevision = input.kind === "workerd" && onRevision ? true : undefined
    const body = JSON.stringify({ schema: input.schema, statement, trackRevision })
    return request(ref, "query", { method: "POST", body }, async response => {
      if (response.status !== 200) throw new Error("Unexpected status")
      const result = queryResult.parse(await response.json())
      if (trackRevision) onRevision?.(response.headers.get("X-OpenWork-Storage-Revision"))
      return result
    })
  }

  const backend: McpAppStorageBackend = {
    kind: input.kind ?? "celld",
    query,
    async driveApp(ref, sha256, bytes) {
      if (!/^[0-9a-f]{64}$/.test(sha256)) throw new McpAppStorageBackendError("Invalid Drive app digest.")
      return request(ref, `drive-app/${sha256}`, bytes ? { method: "PUT", body: bytes } : { method: "GET" }, async response => {
        if ((bytes && response.status === 204) || (!bytes && response.status === 412)) return null
        if (bytes || response.status !== 200) throw new Error("Unexpected app response")
        return new Uint8Array(await response.arrayBuffer())
      })
    },
    async drive(ref, operation) {
      const body = JSON.stringify({ schema: input.schema, ...operation })
      return request(ref, "drive", { method: "POST", body }, async response => {
        if (response.status === 412) return null
        if (response.status !== 200) throw new Error("Unexpected status")
        return queryResult.parse(await response.json())
      })
    },
    async write(ref, statements) {
      return request(ref, "write", { method: "POST", body: JSON.stringify({ schema: input.schema, statements }) }, async (response) => {
        if (response.status !== 200) throw new Error("Unexpected status")
        const result = writeResult.parse(await response.json())
        if (result.changes.length !== statements.length) throw new Error("Unexpected number of change counts")
        return result
      })
    },
    async export(ref) {
      pathFor(ref)
      try {
        let revision: string | null | undefined
        return await rebuildSqliteFile(statement => query(ref, statement, current => {
          if (revision !== undefined && current !== revision) throw new Error("Artifact changed during export")
          revision = current
        }))
      } catch {
        throw new McpAppStorageBackendError("The artifact database export failed.")
      }
    },
    async delete(ref) {
      await request(ref, "delete", { method: "DELETE" }, async (response) => {
        if (response.status !== 204 && response.status !== 404) throw new Error("Unexpected status")
      })
    },
  }
  return backend
}
