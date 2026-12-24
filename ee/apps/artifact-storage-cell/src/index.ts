import { driveHeadKey, driveOperation, driveRequest, stagingKey } from "./drive.js"
import { importMode, markerKey, nextMarker, readMarker, readOnly, migrationAction } from "./migration.js"
import { cellTransfer, dropUserObjects } from "@openwork-ee/cell-host/transfer"
import { DurableObject } from "cloudflare:workers"
import { createHash, randomUUID, timingSafeEqual } from "node:crypto"
import { z } from "zod"

type Env = { ARTIFACT_STORAGE_TOKEN?: string; CELL_TRANSFER_TOKEN?: string; ARTIFACT_DATABASE: CellNamespace }

const MAX_TRANSFER_BYTES = 64 * 1024 * 1024

const DEN_ID = /^[a-z]{2,12}_[0-9a-z]{26}$/u
const MAX_BODY_BYTES = 1024 * 1024
const MAX_APP_BYTES = 2 * 1024 * 1024 + 4096
const MAX_STATEMENTS = 64
const MAX_ROWS = 2_000
const WRITTEN = "written"
const value = z.union([z.string(), z.number(), z.null()])
const schema = z.object({ version: z.int().nonnegative(), statements: z.array(z.string().min(1)).max(MAX_STATEMENTS) })
const statement = z.object({ sql: z.string().min(1), params: z.array(value).optional() })
const queryBody = z.object({ schema, statement, trackRevision: z.boolean().optional() })
const writeBody = z.object({ schema, statements: z.array(statement).max(MAX_STATEMENTS) })

function error(status: number, code: string, message: string): Response {
  return Response.json({ error: code, message }, { status })
}

function digest(value: string) {
  return createHash("sha256").update(value).digest()
}

async function boundedBody(request: Request, limit = MAX_BODY_BYTES): Promise<Uint8Array<ArrayBuffer> | Response> {
  const tooLarge = () => error(413, "body_too_large", "Request body exceeds the storage limit.")
  if (Number(request.headers.get("content-length")) > limit) return tooLarge()
  const reader = request.body?.getReader()
  if (!reader) return error(400, "invalid_body", "A JSON body is required.")
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        void reader.cancel().catch(() => {})
        return tooLarge()
      }
      if (value.byteLength > 0) chunks.push(value)
    }
  } catch {
    return error(400, "invalid_body", "The request body could not be read.")
  } finally {
    reader.releaseLock()
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (env.CELL_TRANSFER_TOKEN && env.CELL_TRANSFER_TOKEN.length >= 32) {
      const transfer = cellTransfer.route(request, { token: env.CELL_TRANSFER_TOKEN, namespace: env.ARTIFACT_DATABASE })
      if (transfer) return transfer
    }
    const pathname = new URL(request.url).pathname
    if (request.method === "GET" && pathname === "/health") return Response.json({ ok: true })
    const control = /^\/migration\/v1\/([^/]+)\/([^/]+)\/(freeze|release|activate|retire|discard|staged)\/([1-9][0-9]*)$/u.exec(pathname)
    if (control) {
      const [, org, app, action, attempt] = control
      const token = env.CELL_TRANSFER_TOKEN
      if (!token || token.length < 32) return error(404, "not_found", "Migration is disabled.")
      if (!timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${token}`))) return error(401, "unauthorized", "Migration token required.")
      if (request.method !== "POST" || !DEN_ID.test(org) || !DEN_ID.test(app) || !Number.isSafeInteger(Number(attempt))) return error(400, "invalid_request", "Invalid migration request.")
      return env.ARTIFACT_DATABASE.getByName(`${org}/${app}`).fetch(new Request(`https://artifact-storage.internal/migration/${action}/${attempt}`, { method: "POST" }))
    }
    const token = env.ARTIFACT_STORAGE_TOKEN
    if (!token || token.length < 24) return error(503, "unavailable", "Artifact storage is not configured.")
    if (!timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${token}`))) {
      return error(401, "unauthorized", "A valid storage token is required.")
    }
    const app = /^\/v1\/databases\/([^/]+)\/([^/]+)\/drive-app\/([a-f0-9]{64})$/u.exec(pathname)
    if (app) {
      const [, org, id, hash] = app
      if (!DEN_ID.test(org) || !DEN_ID.test(id)) return error(400, "invalid_id", "Invalid artifact.")
      if (request.method !== "GET" && request.method !== "PUT") return error(405, "method_not_allowed", "Method not allowed.")
      const body = request.method === "PUT" ? await boundedBody(request, MAX_APP_BYTES) : undefined
      if (body instanceof Response) return body
      return env.ARTIFACT_DATABASE.getByName(`${org}/${id}`).fetch(new Request(
        `https://artifact-storage.internal/drive-app/${hash}`, { method: request.method, body },
      ))
    }
    const match = /^\/v1\/databases\/([^/]*)\/([^/]*)(?:\/(query|write|drive))?$/u.exec(pathname)
    if (!match) return error(404, "not_found", "Route not found.")
    const [, organizationId, appId, action] = match
    if (!DEN_ID.test(organizationId) || !DEN_ID.test(appId)) return error(400, "invalid_id", "The artifact database id is not valid.")
    if (request.method !== (action ? "POST" : "DELETE")) return error(405, "method_not_allowed", "Method not allowed.")
    const body = action ? await boundedBody(request) : undefined
    if (body instanceof Response) return body
    try {
      const cell = env.ARTIFACT_DATABASE.getByName(`${organizationId}/${appId}`)
      return await cell.fetch(new Request(`https://artifact-storage.internal/${action ?? ""}`, { method: request.method, body }))
    } catch {
      return error(503, "unavailable", "The artifact database is unavailable.")
    }
  },
}

export class ArtifactDatabase extends DurableObject<Env> {
  private appliedVersion = -1
  private exportRevision?: string
  private application?: { hash: string; bytes: Uint8Array<ArrayBuffer> }

  private applySchema(next: z.infer<typeof schema>) {
    if (next.version > this.appliedVersion) {
      for (const ddl of next.statements) this.ctx.storage.sql.exec(ddl).toArray()
      this.exportRevision = undefined
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (cellTransfer.isCellRequest(request)) {
      return cellTransfer.handle(request, this.ctx, {
        token: this.env.CELL_TRANSFER_TOKEN,
        maxBytes: MAX_TRANSFER_BYTES,
        migrationImport: (kv, attempt) => importMode(readMarker(this.ctx.storage.kv.get(markerKey)), kv.get(markerKey), attempt),
        afterImport: () => {
          this.appliedVersion = -1
          this.application = undefined
          this.exportRevision = undefined
        },
      })
    }
    const storage = this.ctx.storage
    const app = /^\/drive-app\/([a-f0-9]{64})$/u.exec(new URL(request.url).pathname)
    if (app) {
      const hash = app[1]
      if (readOnly(readMarker(storage.kv.get(markerKey)))) return error(409, "artifact_migrating", "Artifact is moving.")
      if (request.method === "PUT") {
        const bytes = new Uint8Array(await request.arrayBuffer())
        if (createHash("sha256").update(bytes).digest("hex") !== hash) return error(400, "invalid_digest", "Invalid app checksum.")
        this.application = { hash, bytes }
        return new Response(null, { status: 204 })
      }
      if (this.application?.hash !== hash) return new Response(null, { status: 412 })
      return new Response(this.application.bytes, { headers: { "content-type": "application/octet-stream", "cache-control": "no-store" } })
    }
    const migration = /^\/migration\/(freeze|release|activate|retire|discard|staged)\/([1-9][0-9]*)$/u.exec(new URL(request.url).pathname)
    const locked = () => error(409, "artifact_migrating", "Saved data is temporarily read-only during migration. Try saving again shortly.")
    if (migration) {
      return this.ctx.blockConcurrencyWhile(async () => storage.transactionSync(() => {
        const current = readMarker(storage.kv.get(markerKey))
        if (migration[1] === "staged") {
          return current?.phase === "frozen" && current.attempt === Number(migration[2])
            ? Response.json({ id: this.ctx.id.toString() }) : locked()
        }
        const action = migrationAction.parse(migration[1])
        const next = nextMarker(current, action, Number(migration[2]))
        if (!next) return locked()
        if (next !== current && (action === "retire" || action === "discard")) {
          if (action === "discard" && !current) {
            const keys = Array.from(storage.kv.list({ limit: 1 }))
            const tables = storage.sql.exec("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB '_cf_*' AND name NOT GLOB '_litestream_*' AND name NOT GLOB 'sqlite_*' LIMIT 1").toArray()
            if (keys.length || tables.length) return Response.json({ preserved: true })
          }
          dropUserObjects(storage.sql)
          for (const [key] of Array.from(storage.kv.list())) storage.kv.delete(key)
          this.appliedVersion = -1
          this.application = undefined
          this.exportRevision = undefined
        }
        storage.kv.put(markerKey, next)
        return Response.json({ id: this.ctx.id.toString() })
      }))
    }
    if (request.method === "DELETE") {
      return this.ctx.blockConcurrencyWhile(async () => {
        try {
          const marker = readMarker(storage.kv.get(markerKey))
          if (readOnly(marker)) return locked()
          if (marker) {
            storage.transactionSync(() => {
              dropUserObjects(storage.sql)
              for (const [key] of Array.from(storage.kv.list())) if (key !== markerKey) storage.kv.delete(key)
            })
          } else await storage.deleteAll()
          this.appliedVersion = -1
          this.application = undefined
          this.exportRevision = undefined
          return new Response(null, { status: 204 })
        } catch {
          return error(503, "unavailable", "The artifact database could not be deleted.")
        }
      })
    }
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return error(400, "invalid_body", "A valid JSON body is required.")
    }
    try {
      const path = new URL(request.url).pathname
      if (path === "/drive") {
        const operation = driveRequest.safeParse(body)
        const ddl = z.object({ schema }).safeParse(body)
        if (!operation.success || !ddl.success) return error(400, "invalid_body", "Invalid Drive operation.")
        if (readOnly(readMarker(storage.kv.get(markerKey)))) return locked()
        const result = driveOperation(storage, operation.data, ddl.data.schema.statements)
        if (result) {
          if (result.ok) this.exportRevision = undefined
          return result
        }
      }
      if (path === "/query" || path === "/drive") {
        const parsed = queryBody.safeParse(body)
        if (!parsed.success) return error(400, "invalid_body", "Invalid query body.")
        if (readMarker(storage.kv.get(markerKey))?.phase === "retired") return locked()
        if (storage.kv.get(WRITTEN) !== true) return Response.json({ rows: [] })
        const input = parsed.data
        if (input.schema.version > this.appliedVersion && !readOnly(readMarker(storage.kv.get(markerKey)))) {
          storage.transactionSync(() => this.applySchema(input.schema))
          this.appliedVersion = input.schema.version
        }
        const rows = []
        for (const row of storage.sql.exec(input.statement.sql, ...(input.statement.params ?? []))) {
          if (rows.length >= MAX_ROWS) return error(400, "too_many_rows", "A query may return at most 2,000 rows.")
          const parsedRow = z.record(z.string(), value).safeParse(row)
          if (!parsedRow.success) return error(400, "invalid_value", "Query values must be strings, numbers or null.")
          rows.push(parsedRow.data)
        }
        if (!input.trackRevision) return Response.json({ rows })
        this.exportRevision ??= randomUUID()
        return Response.json({ rows }, { headers: { "X-OpenWork-Storage-Revision": this.exportRevision } })
      }
      if (storage.kv.get(driveHeadKey) !== undefined || storage.kv.get(stagingKey) !== undefined) {
        return error(409, "drive_revision_required", "Save this artifact through Drive.")
      }
      const parsed = writeBody.safeParse(body)
      if (!parsed.success) return error(400, "invalid_body", "Invalid write body.")
      const input = parsed.data
      if (readOnly(readMarker(storage.kv.get(markerKey)))) return locked()
      const changes = storage.transactionSync(() => {
        this.applySchema(input.schema)
        let previous = storage.sql.exec("SELECT total_changes() AS total").toArray()[0].total
        const counts = input.statements.map(({ sql, params }) => {
          storage.sql.exec(sql, ...(params ?? [])).toArray()
          const [{ total, direct }] = storage.sql.exec("SELECT total_changes() AS total, changes() AS direct").toArray()
          const directRowsChanged = total === previous ? 0 : direct
          previous = total
          return directRowsChanged
        })
        if (storage.kv.get(WRITTEN) !== true) storage.kv.put(WRITTEN, true)
        return counts
      })
      this.exportRevision = undefined
      this.appliedVersion = Math.max(this.appliedVersion, input.schema.version)
      return Response.json({ changes, sizeBytes: storage.sql.databaseSize })
    } catch (cause) {
      return error(400, "sql_error", cause instanceof Error ? cause.message : "SQLite operation failed.")
    }
  }
}
