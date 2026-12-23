import { Buffer } from "node:buffer"

export type Bind = string | number | null | ArrayBuffer
export interface Sql {
  exec(statement: string, ...bindings: Bind[]): Iterable<Record<string, unknown>> & { raw(): Iterable<unknown[]> }
}
export type Schema = { type: "schema"; kind: string; name: string; table: string; sql: string }
export type Value = null | ["i" | "b" | "t", string] | ["r", number]
export type Row = { type: "row"; table: string; values: Value[] }

export class Problem extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function invalid(message = "Invalid transfer archive."): never {
  throw new Problem(400, "invalid_archive", message)
}

function unsupported(name: string, reason: string): never {
  throw new Problem(422, "unsupported_schema", `${name}: ${reason}`)
}

const reserved = /^(?:_cf_|_litestream_|sqlite_)/i
const ident = (s: string) => '"' + s.replaceAll('"', '""') + '"'
const tokens =
  /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]|[\w$\u0080-\uFFFF]+|[^\s]/g

export function checkSchema(s: Schema) {
  if (reserved.test(s.name) || reserved.test(s.table)) invalid("Reserved schema name.")
  const words = Array.from(s.sql.matchAll(tokens), (m) => m[0]).filter(
    (t) => !t.startsWith("--") && !t.startsWith("/*"),
  )
  const upper = words.map((w) => w.toUpperCase())
  if (upper.includes("AUTOINCREMENT")) unsupported(s.name, "AUTOINCREMENT requires sqlite_sequence")
  if (upper[1] === "VIRTUAL") unsupported(s.name, "virtual tables are not portable")
  if (words.at(-1) === ";") {
    words.pop()
    upper.pop()
  }
  const kind = upper[1] === "UNIQUE" ? 2 : 1
  if (
    upper[0] !== "CREATE" ||
    !["TABLE", "INDEX", "VIEW", "TRIGGER"].includes(upper[kind]) ||
    s.kind !== upper[kind].toLowerCase()
  )
    invalid("Expected a single CREATE statement.")
  const name = words[kind + 1] ?? ""
  const close: Record<string, string> = { '"': '"', "'": "'", "`": "`", "[": "]" }
  const q = close[name[0]]
  if ((q ? name.slice(1, -1).replaceAll(q + q, q) : name) !== s.name || s.sql.includes("\0"))
    invalid("Schema name mismatch.")
  if (s.kind === "trigger") {
    if (
      !upper.includes("BEGIN") ||
      upper.at(-1) !== "END" ||
      upper.at(-2) !== ";" ||
      upper.some(
        (w, i) => w === ";" && (i < upper.indexOf("BEGIN") || (upper[i + 1] === "END" && i !== upper.length - 2)),
      )
    )
      unsupported(s.name, "unsupported trigger definition")
  } else if (upper.includes(";")) invalid("Multiple schema statements.")
}

export function schemaOf(sql: Sql): Schema[] {
  const schema: Schema[] = []
  for (const r of sql.exec(
    "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid",
  )) {
    const { type: kind, name, tbl_name: table, sql: ddl } = r
    if (typeof kind !== "string" || typeof name !== "string" || typeof table !== "string" || typeof ddl !== "string")
      invalid("Invalid SQLite catalog entry.")
    if (reserved.test(name) || reserved.test(table)) continue
    const s: Schema = { type: "schema", kind, name, table, sql: ddl }
    checkSchema(s)
    schema.push(s)
  }
  for (const s of schema.filter((s) => s.kind === "table")) {
    const firstIndexOrTrigger = schema.findIndex(
      (o) => (o.kind === "index" || o.kind === "trigger") && o.table === s.name,
    )
    const loadBefore = firstIndexOrTrigger === -1 ? schema.length : firstIndexOrTrigger
    const refs = [...sql.exec(`PRAGMA foreign_key_list(${ident(s.name)})`)]
    for (const ref of refs) {
      const parent = schema.find((o) => o.kind === "table" && o.name.toLowerCase() === String(ref.table).toLowerCase())
      if (!parent || schema.indexOf(parent) >= loadBefore)
        unsupported(s.name, `foreign key needs ${ref.table} before its creation`)
      for (const index of sql.exec(`PRAGMA index_list(${ident(parent.name)})`)) {
        if (index.unique === 1 && schema.findIndex((o) => o.kind === "index" && o.name === index.name) >= loadBefore)
          unsupported(s.name, `foreign key parent index ${index.name} is created after row loading`)
      }
    }
    if (refs.length && [...sql.exec(`PRAGMA foreign_key_check(${ident(s.name)})`)].length)
      unsupported(s.name, "foreign key check failed")
  }
  return schema
}

export function dropUserObjects(sql: Sql) {
  const objects = [...sql.exec("SELECT type,name FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid DESC")]
  for (const kind of ["trigger", "view", "index", "table"]) {
    for (const o of objects)
      if (o.type === kind && typeof o.name === "string" && !reserved.test(o.name))
        sql.exec(`DROP ${kind} IF EXISTS ${ident(o.name)}`)
  }
}

function layout(sql: Sql, name: string) {
  const info = [...sql.exec(`PRAGMA table_xinfo(${ident(name)})`)]
  const names = info.map((r) => {
    if (typeof r.name !== "string") invalid("Invalid column name.")
    if (r.hidden !== 0) unsupported(`${name}.${r.name}`, "generated or hidden column")
    return r.name
  })
  const table = [...sql.exec("PRAGMA table_list")].find((r) => r.name === name && r.schema === "main")
  if (!table || table.type !== "table") unsupported(name, "expected ordinary table")
  const keys = info.filter((r) => typeof r.pk === "number" && r.pk > 0)
  const prefix = keys.length > 0 && keys.every((r, i) => r === info[i] && r.notnull === 1)
  const keyLength = prefix ? keys.length : undefined
  if (table.wr === 1) return { names, keyLength }
  const rowid = ["_rowid_", "rowid", "oid"].find((n) => !names.some((c) => c.toLowerCase() === n))
  if (!rowid) unsupported(name, "all hidden rowid aliases are shadowed")
  names.push(rowid)
  return { names, keyLength }
}

export function columnsOf(sql: Sql, name: string): string[] {
  return layout(sql, name).names
}

function encode(type: unknown, value: unknown, label: string): Value {
  if (type === "null" && value === null) return null
  if (type === "integer" && typeof value === "string") return ["i", value]
  if (type === "real" && typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0))
    return ["r", value]
  if ((type === "text" || type === "blob") && value instanceof ArrayBuffer)
    return [type === "text" ? "t" : "b", Buffer.from(value).toString("base64")]
  throw new Problem(422, "unsupported_value", `${label}: cannot encode SQLite ${type}.`)
}

export function* rowsOf(sql: Sql, name: string): Generator<Row> {
  const { names, keyLength } = layout(sql, name)
  const cols = names.map(ident)
  const projection = cols.map(
    (c) =>
      `typeof(${c}), CASE typeof(${c}) WHEN 'integer' THEN CAST(${c} AS TEXT) WHEN 'text' THEN CAST(${c} AS BLOB) ELSE ${c} END`,
  )
  const order = cols.slice(0, keyLength).map((c) => `${c} COLLATE BINARY, typeof(${c})`)
  let cursor
  try {
    cursor = sql.exec(`SELECT ${projection.join(",")} FROM ${ident(name)} ORDER BY ${order.join(",")}`)
  } catch {
    unsupported(name, "host cannot project and order all typed columns")
  }
  for (const r of cursor.raw())
    yield { type: "row", table: name, values: names.map((col, i) => encode(r[i * 2], r[i * 2 + 1], `${name}.${col}`)) }
}

function bindReal(x: number, binds: Bind[]) {
  if (Number.isSafeInteger(x)) {
    binds.push(x)
    return "CAST(? AS REAL)"
  }
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, Math.abs(x))
  const bits = view.getBigUint64(0),
    biased = Number(bits >> 52n)
  const significand = Number(bits & ((1n << 52n) - 1n)) + (biased ? 2 ** 52 : 0)
  const exponent = Math.max(biased, 1) - 1075
  binds.push(x < 0 ? -significand : significand)
  const op = exponent < 0 ? " / " : " * "
  const shifts = Math.abs(exponent)
  return "CAST(? AS REAL)" + (op + "1073741824").repeat(Math.floor(shifts / 30)) + op + String(2 ** (shifts % 30))
}

export function insertRows(sql: Sql, name: string, lines: Iterable<string>) {
  const names = columnsOf(sql, name)
  const prefix = `INSERT INTO ${ident(name)} (${names.map(ident).join(",")}) VALUES (`
  for (const line of lines) {
    const { values } = JSON.parse(line)
    if (!Array.isArray(values) || values.length !== names.length) invalid("Row width does not match table.")
    const binds: Bind[] = []
    const placeholders = values.map((v: unknown) => {
      if (v === null) {
        binds.push(null)
        return "?"
      }
      if (!Array.isArray(v) || v.length !== 2) invalid("Invalid typed column.")
      const [t, x] = v
      if (
        t === "i" &&
        typeof x === "string" &&
        /^-?(?:0|[1-9][0-9]{0,18})$/.test(x) &&
        BigInt.asIntN(64, BigInt(x)).toString() === x
      ) {
        binds.push(x)
        return "CAST(? AS INTEGER)"
      }
      if (t === "r" && typeof x === "number" && Number.isFinite(x) && !Object.is(x, -0)) return bindReal(x, binds)
      if ((t === "t" || t === "b") && typeof x === "string") {
        const bytes = Buffer.from(x, "base64")
        if (bytes.toString("base64") !== x) invalid("Invalid base64 column.")
        binds.push(Uint8Array.from(bytes).buffer)
        return t === "t" ? "CAST(? AS TEXT)" : "?"
      }
      return invalid("Invalid typed column.")
    })
    try {
      sql.exec(prefix + placeholders.join(",") + ")", ...binds)
    } catch {
      throw new Problem(422, "invalid_archive", `${name}: SQLite rejected an imported row.`)
    }
  }
}
