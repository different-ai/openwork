import type { StorageDatabaseRef } from "./backend.js"

type Host = { url: string; token: string }
export type ArtifactMove = StorageDatabaseRef & { attempt: number }

export class MigrationFailure extends Error {
  constructor(readonly category: string) { super(category) }
}

async function request(host: Host, path: string, method: string, body?: ArrayBuffer) {
  const response = await fetch(host.url + path, {
    method, headers: { authorization: `Bearer ${host.token}` }, body,
    redirect: "error", signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new MigrationFailure(`host_${response.status}`)
  }
  return response
}

async function control(host: Host, move: ArtifactMove, action: string) {
  const path = `/migration/v1/${encodeURIComponent(move.organizationId)}/${encodeURIComponent(move.appId)}/${action}/${move.attempt}`
  return (await request(host, path, "POST")).json()
}

export function migrationHosts(source: Host, target: Host) {
  return {
    async copy(move: ArtifactMove): Promise<string> {
      const { id } = await control(source, move, "freeze")
      if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) throw new MigrationFailure("invalid_cell_id")
      const path = `/cell-transfer/v1/cells/${id}`
      const archive = await request(source, path + "/export", "GET")
      const size = Number(archive.headers.get("x-cell-transfer-bytes"))
      if (!Number.isSafeInteger(size) || size <= 0 || size > 64 * 1024 * 1024) {
        await archive.body?.cancel()
        throw new MigrationFailure("invalid_export_size")
      }
      const bytes = await archive.arrayBuffer()
      if (bytes.byteLength !== size) throw new MigrationFailure("truncated_export")
      const imported = await request(target, path + `/import?migrationAttempt=${move.attempt}`, "PUT", bytes)
      const { digest } = await imported.json()
      const manifest = async (host: Host) => (await request(host, path + "/manifest", "GET")).json()
      const [before, after] = await Promise.all([manifest(source), manifest(target)])
      if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest) ||
          before.id !== id || after.id !== id || before.digest !== digest || after.digest !== digest) {
        throw new MigrationFailure("verification_failed")
      }
      // Older worker versions may understand the transfer format but cannot activate a staged artifact.
      const staged = await control(target, move, "staged")
      if (staged.id !== id) throw new MigrationFailure("target_not_staged")
      return digest
    },
    async release(move: ArtifactMove) {
      await control(source, move, "release")
      await control(target, move, "discard")
    },
    async activate(move: ArtifactMove) {
      await control(target, move, "activate")
      await control(source, move, "retire")
    },
  }
}
