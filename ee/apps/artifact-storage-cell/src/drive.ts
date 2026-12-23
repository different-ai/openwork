import { z } from "zod"

export const driveHeadKey = "drive.head"
export const stagingKey = "drive.staging"
const written = "written"
const head = z.object({ generation: z.int().positive(), sha256: z.string().regex(/^[0-9a-f]{64}$/), rowCount: z.int().nonnegative() })
const row = z.tuple([
  z.string(), z.string(), z.string().nullable(), z.string(), z.string(),
  z.string(), z.string(), z.string(), z.string(), z.string(),
])
const restore = z.object({ action: z.literal("restore"), head, offset: z.int().nonnegative(), rows: z.array(row).max(500) })
const progress = z.object({ head, offset: z.int().nonnegative() })
const columns = "collection,id,owner,created_by,created_by_name,updated_by,updated_by_name,created_at,updated_at,data"

type Head = z.infer<typeof head>
const same = (a: Head, b: Head) => a.generation === b.generation && a.sha256 === b.sha256 && a.rowCount === b.rowCount
const stale = () => Response.json({ error: "drive_revision_conflict" }, { status: 409 })
const missing = () => Response.json({ error: "drive_restore_required" }, { status: 412 })
const ok = () => Response.json({ rows: [] })

function matches(storage: CellStorage, expected: Head) {
  if (storage.kv.get(written) !== true) return false
  const table = storage.sql.exec("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='artifact_rows'").toArray()
  return table.length === 1 && storage.sql.exec("SELECT count(*) AS n FROM artifact_rows").toArray()[0].n === expected.rowCount
}

function install(storage: CellStorage, next: Head) {
  if (storage.sql.exec("SELECT count(*) AS n FROM artifact_rows").toArray()[0].n !== next.rowCount) throw new Error("Incomplete Drive revision")
  storage.sql.exec("DROP TABLE IF EXISTS drive_import").toArray()
  storage.kv.delete(stagingKey)
  storage.kv.put(written, true)
  storage.kv.put(driveHeadKey, next)
  return ok()
}

function stage(storage: CellStorage, input: z.infer<typeof restore>, schema: string[]) {
  const { head: next, offset, rows } = input
  if (offset + rows.length > next.rowCount || (!rows.length && next.rowCount)) return stale()
  const staged = progress.safeParse(storage.kv.get(stagingKey))
  if (staged.success && same(staged.data.head, next)) {
    if (offset + rows.length <= staged.data.offset) return ok()
    if (offset !== staged.data.offset) return stale()
  } else {
    if (offset !== 0 || (staged.success && staged.data.head.generation >= next.generation)) return stale()
    for (const ddl of schema) storage.sql.exec(ddl).toArray()
    storage.sql.exec("DROP TABLE IF EXISTS drive_import").toArray()
    storage.sql.exec("CREATE TABLE drive_import AS SELECT " + columns + " FROM artifact_rows WHERE 0").toArray()
  }
  for (const values of rows) storage.sql.exec("INSERT INTO drive_import VALUES (?,?,?,?,?,?,?,?,?,?)", ...values).toArray()
  const received = offset + rows.length
  if (received < next.rowCount) {
    storage.kv.put(stagingKey, { head: next, offset: received })
    return ok()
  }
  storage.sql.exec("DELETE FROM artifact_rows").toArray()
  storage.sql.exec("INSERT INTO artifact_rows (" + columns + ") SELECT " + columns + " FROM drive_import").toArray()
  return install(storage, next)
}

export const driveRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("query"), head }),
  restore,
  z.object({
    action: z.literal("advance"), head, previous: head,
    statements: z.array(z.object({ sql: z.string().min(1), params: z.array(z.union([z.string(), z.number(), z.null()])).optional() })).min(1).max(64),
  }),
])

export function driveOperation(storage: CellStorage, input: z.infer<typeof driveRequest>, schema: string[]): Response | null {
  const stored = storage.kv.get(driveHeadKey)
  const current = stored === undefined ? null : head.parse(stored)
  if (!current && storage.kv.get(written) === true) return stale()
  if (current && current.generation >= input.head.generation) {
    if (!same(current, input.head)) return stale()
    if (matches(storage, current)) return input.action === "query" ? null : ok()
  }
  if (input.action === "query") return missing()
  if (input.action === "restore") return storage.transactionSync(() => stage(storage, input, schema))

  const staged = progress.safeParse(storage.kv.get(stagingKey))
  if (staged.success && staged.data.head.generation >= input.head.generation && !same(staged.data.head, input.head)) return stale()
  if (!current || !same(current, input.previous) || input.head.generation !== current.generation + 1 || !matches(storage, current)) return missing()
  return storage.transactionSync(() => {
    for (const statement of input.statements) {
      storage.sql.exec(statement.sql, ...(statement.params ?? [])).toArray()
      if (storage.sql.exec("SELECT changes() AS n").toArray()[0].n !== 1) throw new Error("Drive change failed")
    }
    return install(storage, input.head)
  })
}
