import { Buffer } from "node:buffer"
import { createHash, timingSafeEqual } from "node:crypto"
import {
  Problem,
  checkSchema,
  dropUserObjects,
  insertRows,
  invalid,
  rowsOf,
  schemaOf,
  type Schema,
  type Sql,
} from "./sql.js"

interface Storage {
  sql: Sql
  kv: { list(options?: { limit: number }): Iterable<[string, unknown]>; put(key: string, value: unknown): void }
  deleteAll(): Promise<void>
  getAlarm(): Promise<number | null>
  setAlarm(at: number): Promise<void>
  deleteAlarm(): Promise<void>
  transactionSync<T>(fn: () => T): T
}
interface State {
  id: { toString(): string }
  storage: Storage
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>
}
interface Namespace<Id> {
  idFromString(hex: string): Id
  get(id: Id): { fetch(request: Request): Promise<Response> }
}
interface Options {
  token: unknown
  untouched?: () => boolean
  migrationImport?: (snapshot: Map<string, unknown>, attempt: number) => "empty" | "replace" | "reject"
  afterImport?: () => void
  maxBytes?: number
}

const prefix = "/cell-transfer/v1/"
const hash = () => createHash("sha256")
const jsonLine = (v: unknown) => JSON.stringify(v) + "\n"
const notFound = () => new Problem(404, "not_found", "Transfer endpoint not found.")
const tooLarge = (size: number, limit: number) =>
  new Problem(413, "cell_too_large", `Transfer requires at least ${size} bytes; limit is ${limit}.`)
const mismatch = () => new Problem(422, "digest_mismatch", "Transfer data and digest differ.")
const wrongId = () => new Problem(400, "id_mismatch", "Archive and destination must name the same cell.")

function authenticate(request: Request, token: unknown) {
  if (typeof token !== "string" || token.length < 32) throw notFound()
  const a = hash()
    .update(request.headers.get("authorization") ?? "")
    .digest()
  const b = hash()
    .update("Bearer " + token)
    .digest()
  if (!timingSafeEqual(a, b)) throw new Problem(401, "unauthorized", "A valid transfer bearer is required.")
}

async function respond(fn: () => Promise<Response>) {
  try {
    return await fn()
  } catch (e) {
    const p = e instanceof Problem ? e : new Problem(500, "transfer_failed", "Cell storage operation failed.")
    return Response.json(
      { error: p.code, message: p.message },
      { status: p.status, headers: { "cache-control": "no-store" } },
    )
  }
}

function target(request: Request) {
  const path = new URL(request.url).pathname
  const match = /^\/cell-transfer\/v1\/cells\/([^/]*)\/(export|import|manifest)$/.exec(path)
  if (!match) throw notFound()
  if (!/^[0-9a-f]{64}$/i.test(match[1])) throw new Problem(400, "invalid_id", "Expected a 64-hex cell id.")
  if (request.method !== (match[2] === "import" ? "PUT" : "GET"))
    throw new Problem(405, "method_not_allowed", "Unsupported transfer method.")
  return { id: match[1].toLowerCase(), op: match[2] }
}

function canonicalValue(value: unknown, seen: Set<object>): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value
  if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) return value
  if (!value || typeof value !== "object" || seen.has(value)) throw new Error()
  seen.add(value)
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length) throw new Error()
    return Array.from(value, (v) => canonicalValue(v, seen))
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new Error()
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, canonicalValue(v, seen)]),
  )
}

function snapshot(storage: Storage, id: string, alarm: number | null, max: number, keep: boolean, omitKey?: string) {
  const whole = hash(),
    ddl = hash(),
    kvHash = hash()
  const chunks: Uint8Array[] = []
  let pending = "",
    bytes = 0
  function emit(v: unknown, part?: ReturnType<typeof hash>, end = false) {
    const line = jsonLine(v)
    bytes += Buffer.byteLength(line)
    if (bytes > max) throw tooLarge(bytes, max)
    if (!end) whole.update(line)
    part?.update(line)
    if (keep) {
      pending += line
      if (pending.length >= 65536) {
        chunks.push(Buffer.from(pending))
        pending = ""
      }
    }
  }
  const schema = schemaOf(storage.sql)
  emit({ type: "header", version: 1, id })
  for (const s of schema) emit(s, ddl)
  const tables = []
  for (const s of schema.filter((s) => s.kind === "table")) {
    const table = hash()
    let rows = 0
    for (const row of rowsOf(storage.sql, s.name)) {
      emit(row, table)
      rows++
    }
    tables.push({ name: s.name, rows, digest: table.digest("hex") })
  }
  let entries = 0
  for (const [key, v] of storage.kv.list()) {
    if (key === omitKey) continue
    let value
    try {
      value = canonicalValue(v, new Set())
    } catch {
      throw new Problem(422, "unsupported_kv", `${key}: expected a JSON value tree.`)
    }
    emit({ type: "kv", key, value }, kvHash)
    entries++
  }
  emit({ type: "alarm", at: alarm })
  const digest = whole.digest("hex")
  emit({ type: "end", digest }, undefined, true)
  if (pending) chunks.push(Buffer.from(pending))
  const manifest = {
    version: 1,
    id,
    tables,
    schemaDigest: ddl.digest("hex"),
    kv: { entries, digest: kvHash.digest("hex") },
    alarm,
    digest,
  }
  return { manifest, bytes, chunks }
}

type Archive = {
  schema: Schema[]
  rows: Map<string, string[]>
  kv: Map<string, unknown>
  alarm: number | null
  digest: string
}
async function readArchive(req: Request, id: string, limit: number): Promise<Archive> {
  if (!req.body) invalid("Missing archive body.")
  const size = Number(req.headers.get("content-length"))
  if (size > limit) throw tooLarge(size, limit)
  const reader = req.body.getReader(),
    decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  const sum = hash(),
    schema: Schema[] = [],
    rows = new Map<string, string[]>(),
    kv = new Map<string, unknown>()
  let phase = "header",
    digest = "",
    alarm: number | null = null,
    bytes = 0
  const fragments: string[] = []
  function accept(line: string) {
    const v = JSON.parse(line)
    if (phase === "done" || !v || typeof v !== "object") invalid()
    if (v.type === "end") {
      if (phase !== "end") invalid("Missing alarm or premature end.")
      digest = sum.digest("hex")
      if (v.digest !== digest) throw mismatch()
      phase = "done"
      return
    }
    sum.update(line + "\n")
    if (phase === "header") {
      if (v.type !== "header" || v.version !== 1) invalid("Expected v1 archive header.")
      if (v.id !== id) throw wrongId()
      phase = "schema"
    } else if (v.type === "schema" && phase === "schema") {
      if (![v.kind, v.name, v.table, v.sql].every((k) => typeof k === "string")) invalid()
      checkSchema(v)
      schema.push(v)
      if (v.kind === "table") {
        if (rows.has(v.name)) invalid("Duplicate table.")
        rows.set(v.name, [])
      }
    } else if (v.type === "row" && (phase === "schema" || phase === "row")) {
      const table = rows.get(v.table)
      if (!table || !Array.isArray(v.values)) invalid("Unknown table or invalid row.")
      table.push(line)
      phase = "row"
    } else if (v.type === "kv" && phase !== "end") {
      if (typeof v.key !== "string" || !Object.hasOwn(v, "value") || kv.has(v.key)) invalid("Invalid KV entry.")
      kv.set(v.key, v.value)
      phase = "kv"
    } else if (v.type === "alarm" && phase !== "end") {
      if (v.at !== null && (!Number.isSafeInteger(v.at) || v.at <= 0)) invalid("Invalid alarm timestamp.")
      alarm = v.at
      phase = "end"
    } else invalid("Unexpected archive record.")
  }
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > limit) throw tooLarge(bytes, limit)
      const lines = decoder.decode(chunk.value, { stream: true }).split("\n")
      const tail = lines.pop()
      for (const line of lines) {
        if (fragments.length) {
          fragments.push(line)
          accept(fragments.join(""))
          fragments.length = 0
        } else accept(line)
      }
      if (tail) fragments.push(tail)
    }
    if (decoder.decode() || fragments.length || !digest) invalid("Truncated archive.")
  } catch (e) {
    await reader.cancel().catch(() => {})
    if (e instanceof Problem) throw e
    invalid("Invalid archive encoding or JSON.")
  } finally {
    reader.releaseLock()
  }
  return { schema, rows, kv, alarm, digest }
}

function applyArchive(storage: Storage, a: Archive) {
  storage.transactionSync(() => {
    storage.sql.exec("PRAGMA defer_foreign_keys = ON")
    const loaded = new Set<string>()
    function load(name: string) {
      const lines = a.rows.get(name)
      if (!loaded.has(name) && lines) {
        insertRows(storage.sql, name, lines)
        loaded.add(name)
      }
    }
    for (const s of a.schema) {
      if (s.kind === "index" || s.kind === "trigger") load(s.table)
      try {
        storage.sql.exec(s.sql)
      } catch {
        throw new Problem(422, "unsupported_schema", `${s.name}: destination rejected ${s.kind} DDL.`)
      }
      const installed = [
        ...storage.sql.exec("SELECT tbl_name FROM sqlite_schema WHERE name=? AND type=?", s.name, s.kind),
      ]
      if (installed.length !== 1 || installed[0].tbl_name !== s.table) invalid("Schema target mismatch.")
    }
    for (const name of a.rows.keys()) load(name)
    for (const [k, v] of a.kv) storage.kv.put(k, v)
  })
}

async function clear(storage: Storage) {
  await storage.deleteAlarm()
  await storage.deleteAll()
  storage.transactionSync(() => dropUserObjects(storage.sql))
}

async function importCell(ctx: State, a: Archive, options: Options, replace: boolean, max: number) {
  const storage = ctx.storage,
    id = ctx.id.toString()
  if (!replace) {
    const kv = [...storage.kv.list({ limit: 1 })]
    const schema = [...storage.sql.exec("SELECT name FROM sqlite_schema WHERE sql IS NOT NULL")].some(
      (r) => !/^(?:_cf_|_litestream_|sqlite_)/i.test(String(r.name)),
    )
    if ((await storage.getAlarm()) !== null || kv.length || (schema && !options.untouched?.()))
      throw new Problem(409, "cell_not_empty", "Destination already holds cell state.")
  }
  await clear(storage)
  try {
    applyArchive(storage, a)
    if (a.alarm !== null) await storage.setAlarm(a.alarm)
    const result = snapshot(storage, id, await storage.getAlarm(), max, false)
    if (result.manifest.digest !== a.digest) throw mismatch()
    options.afterImport?.()
    return Response.json(result.manifest, { headers: { "cache-control": "no-store" } })
  } catch (e) {
    await clear(storage)
    throw e
  }
}

export const cellTransfer = {
  route<Id>(
    request: Request,
    { token, namespace }: { token: unknown; namespace: Namespace<Id> },
  ): Promise<Response> | null {
    const path = new URL(request.url).pathname
    if (!path.startsWith("/cell-transfer/")) return null
    return respond(async () => {
      authenticate(request, token)
      if (path === prefix + "health" && request.method === "GET")
        return Response.json({ ok: true, version: 1 }, { headers: { "cache-control": "no-store" } })
      const { id } = target(request)
      let parsed
      try {
        parsed = namespace.idFromString(id)
      } catch {
        throw new Problem(400, "invalid_id", "Id does not belong to this namespace.")
      }
      return namespace.get(parsed).fetch(request)
    })
  },
  isCellRequest(request: Request) {
    return new URL(request.url).pathname.startsWith(prefix)
  },
  async snapshotCell(ctx: State, maxBytes = 32 * 1024 * 1024, frozen?: { omitKey: string; alarm: number | null }) {
    const alarm = frozen ? frozen.alarm : await ctx.storage.getAlarm()
    const s = snapshot(ctx.storage, ctx.id.toString(), alarm, maxBytes, true, frozen?.omitKey)
    return { body: Buffer.concat(s.chunks), digest: s.manifest.digest, bytes: s.bytes }
  },
  async restoreCell(ctx: State, body: Uint8Array<ArrayBuffer>, options: { maxBytes?: number; expectedDigest?: string; afterImport?: () => void } = {}) {
    const max = options.maxBytes ?? 32 * 1024 * 1024
    const id = ctx.id.toString()
    const archive = await readArchive(new Request("https://cell.internal/import", { method: "PUT", body }), id, max)
    if (options.expectedDigest !== undefined && archive.digest !== options.expectedDigest) throw mismatch()
    const imported = await importCell(ctx, archive, { token: null, afterImport: options.afterImport }, true, max)
    const manifest: { digest: string } = await imported.json()
    return manifest.digest
  },
  handle(request: Request, ctx: State, options: Options): Promise<Response> {
    return respond(async () => {
      authenticate(request, options.token)
      const { id, op } = target(request)
      if (id !== ctx.id.toString()) throw wrongId()
      const max = options.maxBytes ?? 32 * 1024 * 1024
      if (!Number.isSafeInteger(max) || max <= 0)
        throw new Problem(500, "invalid_limit", "Invalid transfer byte limit.")
      const archive = op === "import" ? await readArchive(request, id, max) : null
      return ctx.blockConcurrencyWhile(() =>
        respond(async () => {
          if (archive) {
            const params = new URL(request.url).searchParams
            let replace = params.get("replace") === "1"
            if (params.has("migrationAttempt")) {
              const mode = options.migrationImport?.(archive.kv, Number(params.get("migrationAttempt")))
              if (!mode || mode === "reject") throw new Problem(409, "migration_conflict", "Destination is not eligible for this import.")
              replace = mode === "replace"
            }
            return importCell(ctx, archive, options, replace, max)
          }
          const s = snapshot(ctx.storage, id, await ctx.storage.getAlarm(), max, op === "export")
          const headers = { "cache-control": "no-store", "x-cell-transfer-bytes": String(s.bytes) }
          return op === "export"
            ? new Response(Buffer.concat(s.chunks), { headers: { ...headers, "content-type": "application/x-ndjson" } })
            : Response.json(s.manifest, { headers })
        }),
      )
    })
  },
}

export { dropUserObjects } from "./sql.js"
