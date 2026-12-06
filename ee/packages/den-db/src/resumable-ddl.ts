export type ColumnDefinition = {
  name: string
  dataType: string
  columnType: string
  nullable: boolean
  defaultValue: string | null
  defaultGenerated: boolean
  autoIncrement: boolean
  onUpdate: string | null
}

export type IndexDefinition = { name: string; unique: boolean; columns: string[] }
export type AdditiveDdl =
  | { kind: "create-table"; table: string; ifNotExists: boolean; columns: ColumnDefinition[]; indexes: IndexDefinition[] }
  | { kind: "create-index"; table: string; index: IndexDefinition }
  | { kind: "add-unique-constraint"; table: string; index: IndexDefinition }
  | { kind: "add-columns"; table: string; adds: { column: ColumnDefinition; sql: string }[] }

type Token = { text: string; start: number; end: number }
const unsupported = Symbol("unsupported DDL")

function tokenize(sql: string) {
  const lex = /[ \t\r\n]+|`(?:[A-Za-z0-9_$]|``)+`|'(?:[^'\\\x00-\x1f]|'')*'|[A-Za-z_0-9]+|[(),;=-]/y
  const tokens: Token[] = []
  let start = 0
  while (start < sql.length) {
    lex.lastIndex = start
    const match = lex.exec(sql)
    if (!match) throw unsupported
    if (!/^[ \t\r\n]/.test(match[0])) tokens.push({ text: match[0], start, end: lex.lastIndex })
    start = lex.lastIndex
  }
  return tokens
}

class Parser {
  pos = 0
  constructor(readonly tokens: Token[]) {}
  peek() { return this.tokens[this.pos]?.text ?? "" }
  take(text: string) {
    if (this.peek().toUpperCase() !== text) return false
    this.pos++
    return true
  }
  need(text: string) { if (!this.take(text)) throw unsupported }
  matching(pattern: RegExp) {
    const token = this.peek()
    if (!pattern.test(token)) throw unsupported
    this.pos++
    return token
  }
  identifier() { return this.matching(/^`/).slice(1, -1).replace(/``/g, "`") }
  string() { return this.matching(/^'/).slice(1, -1).replace(/''/g, "'") }
  number() {
    const token = this.matching(/^\d+$/)
    if (!/^(?:0|[1-9]\d*)$/.test(token)) throw unsupported
    return token
  }
  list<T>(item: () => T) {
    this.need("(")
    const items = [item()]
    while (this.take(",")) items.push(item())
    this.need(")")
    return items
  }
  timestampFunction() {
    if (!this.take("CURRENT_TIMESTAMP") && !this.take("NOW")) throw unsupported
    if (!this.take("(")) return "current_timestamp"
    const precision = this.peek() === ")" ? "0" : this.number()
    if (!/^[0-6]$/.test(precision)) throw unsupported
    this.need(")")
    return precision === "0" ? "current_timestamp" : `current_timestamp(${precision})`
  }
}

const integers = /^(?:tinyint|smallint|mediumint|int|bigint)$/
function columnType(p: Parser) {
  let dataType = p.matching(/^[a-z]+$/i).toLowerCase()
  let suffix = ""
  if (dataType === "boolean" || dataType === "bool") {
    return { dataType: "tinyint", columnType: "tinyint(1)" }
  }
  if (dataType === "integer") dataType = "int"
  if (dataType === "enum" || dataType === "set") {
    suffix = `(${p.list(() => `'${p.string().replace(/'/g, "''")}'`).join(",")})`
  } else if (/^(?:varchar|char|varbinary|binary)$/.test(dataType)) {
    p.need("(")
    const size = p.number()
    p.need(")")
    suffix = `(${size})`
  } else if (/^(?:timestamp|datetime|time)$/.test(dataType)) {
    if (p.take("(")) {
      const precision = p.number()
      if (!/^[0-6]$/.test(precision)) throw unsupported
      p.need(")")
      if (precision !== "0") suffix = `(${precision})`
    }
  } else if (integers.test(dataType)) {
    if (p.take("(")) {
      const width = p.number()
      p.need(")")
      if (dataType === "tinyint" && width === "1") suffix = "(1)"
    }
    if (p.take("UNSIGNED")) suffix += " unsigned"
  } else if (!/^(?:date|json|(?:tiny|medium|long)?(?:text|blob))$/.test(dataType)) {
    throw unsupported
  }
  return { dataType, columnType: dataType + suffix }
}

function column(p: Parser, inlinePrimary: boolean) {
  const name = p.identifier()
  const type = columnType(p)
  let nullable: boolean | undefined
  let defaultValue: string | null = null
  let defaultGenerated = false
  let hasDefault = false
  let autoIncrement = false
  let onUpdate: string | null = null
  let primary = false
  for (;;) {
    if (nullable === undefined && p.take("NOT")) { p.need("NULL"); nullable = false }
    else if (nullable === undefined && p.take("NULL")) nullable = true
    else if (!hasDefault && p.take("DEFAULT")) {
      hasDefault = true
      if (p.take("NULL")) defaultValue = null
      else if (/^(?:TRUE|FALSE)$/i.test(p.peek())) {
        if (!integers.test(type.dataType)) throw unsupported
        defaultValue = p.matching(/^(?:TRUE|FALSE)$/i).toUpperCase() === "TRUE" ? "1" : "0"
      } else if (p.peek().startsWith("'")) defaultValue = p.string()
      else if (p.take("(")) {
        p.need("NOW"); p.need("("); p.need(")"); p.need(")")
        defaultValue = "now()"
        defaultGenerated = true
      } else if (/^(?:NOW|CURRENT_TIMESTAMP)$/i.test(p.peek())) {
        defaultValue = p.timestampFunction()
        defaultGenerated = true
      } else {
        const negative = p.take("-")
        const value = p.number()
        if (!integers.test(type.dataType)) throw unsupported
        defaultValue = negative ? `-${value}` : value
      }
    } else if (!autoIncrement && p.take("AUTO_INCREMENT")) autoIncrement = true
    else if (!onUpdate && p.take("ON")) { p.need("UPDATE"); onUpdate = p.timestampFunction() }
    else if (inlinePrimary && !primary && p.take("PRIMARY")) { p.need("KEY"); primary = true }
    else break
  }
  if ((!inlinePrimary && autoIncrement) || (primary && nullable === true) || (nullable === false && hasDefault && defaultValue === null)) throw unsupported
  return { definition: { name, ...type, nullable: nullable ?? true, defaultValue, defaultGenerated, autoIncrement, onUpdate }, primary, explicitlyNullable: nullable === true || (hasDefault && defaultValue === null) }
}

function inlineIndex(p: Parser): IndexDefinition {
  const constraint = p.take("CONSTRAINT") ? p.identifier() : undefined
  if (p.take("PRIMARY")) {
    p.need("KEY")
    return { name: "PRIMARY", unique: true, columns: p.list(() => p.identifier()) }
  }
  const unique = p.take("UNIQUE")
  const namedIndex = p.take("INDEX") || p.take("KEY")
  if (!unique && (!namedIndex || constraint)) throw unsupported
  const name = p.peek() === "(" ? constraint : p.identifier()
  if (!name || name.toUpperCase() === "PRIMARY" || (constraint && constraint !== name)) throw unsupported
  return { name, unique, columns: p.list(() => p.identifier()) }
}

function allDistinct(names: string[]) { return new Set(names.map((name) => name.toLowerCase())).size === names.length }

export function classifyAdditiveDdl(sql: string): AdditiveDdl | undefined {
  if (!/^\s*(?:CREATE|ALTER)\b/i.test(sql)) return undefined
  try {
    const p = new Parser(tokenize(sql))
    let result: AdditiveDdl
    if (p.take("CREATE")) {
      if (p.take("TABLE")) {
        const ifNotExists = p.take("IF")
        if (ifNotExists) { p.need("NOT"); p.need("EXISTS") }
        const table = p.identifier()
        const columns: ColumnDefinition[] = []
        const explicitlyNullable = new Set<string>()
        const indexes: IndexDefinition[] = []
        p.list(() => {
          if (!p.peek().startsWith("`")) { indexes.push(inlineIndex(p)); return }
          const parsed = column(p, true)
          columns.push(parsed.definition)
          if (parsed.explicitlyNullable) explicitlyNullable.add(parsed.definition.name)
          if (parsed.primary) indexes.push({ name: "PRIMARY", unique: true, columns: [parsed.definition.name] })
        })
        if (p.take("ENGINE")) { p.need("="); p.need("INNODB") }
        const names = columns.map((c) => c.name)
        if (!columns.length || !allDistinct(names) || !allDistinct(indexes.map((i) => i.name))) throw unsupported
        for (const index of indexes) {
          if (!allDistinct(index.columns) || index.columns.some((name) => !names.includes(name))) throw unsupported
          if (index.name === "PRIMARY") {
            for (const c of columns.filter((c) => index.columns.includes(c.name))) {
              if (explicitlyNullable.has(c.name)) throw unsupported
              c.nullable = false
            }
          }
        }
        result = { kind: "create-table", table, ifNotExists, columns, indexes }
      } else {
        const unique = p.take("UNIQUE")
        p.need("INDEX")
        const name = p.identifier()
        p.need("ON")
        const table = p.identifier()
        const columns = p.list(() => p.identifier())
        if (!allDistinct(columns)) throw unsupported
        result = { kind: "create-index", table, index: { name, unique, columns } }
      }
    } else {
      p.need("ALTER"); p.need("TABLE")
      const table = p.identifier()
      const firstAdd = p.pos
      p.need("ADD")
      if (p.take("CONSTRAINT")) {
        const name = p.identifier()
        p.need("UNIQUE")
        const columns = p.list(() => p.identifier())
        if (name.toUpperCase() === "PRIMARY" || !allDistinct(columns)) throw unsupported
        result = { kind: "add-unique-constraint", table, index: { name, unique: true, columns } }
      } else {
        p.pos = firstAdd
        const adds = []
        do {
          const start = p.tokens[p.pos]?.start
          p.need("ADD"); p.take("COLUMN")
          const parsed = column(p, false)
          adds.push({ column: parsed.definition, sql: sql.slice(start, p.tokens[p.pos - 1].end) })
        } while (p.take(","))
        if (!allDistinct(adds.map((add) => add.column.name))) throw unsupported
        result = { kind: "add-columns", table, adds }
      }
    }
    p.take(";")
    if (p.peek()) throw unsupported
    return result
  } catch (error) {
    if (error === unsupported) return undefined
    throw error
  }
}

function normalizeMetadataType(text: string) {
  try {
    const p = new Parser(tokenize(text))
    const type = columnType(p)
    return p.peek() ? undefined : type.columnType
  } catch (error) {
    if (error === unsupported) return undefined
    throw error
  }
}

const collatedTypes = /^(?:varchar|char|(?:tiny|medium|long)?text|enum|set)$/

export function columnMismatch(expected: ColumnDefinition, row: Record<string, unknown>, tableCollation?: unknown) {
  if (row.name !== expected.name) return "name"
  if (row.data_type !== expected.dataType || typeof row.column_type !== "string" || normalizeMetadataType(row.column_type) !== expected.columnType) return "type"
  if (row.nullable !== (expected.nullable ? "YES" : "NO")) return "nullability"
  if (collatedTypes.test(expected.dataType) && (typeof tableCollation !== "string" || !tableCollation || row.collation !== tableCollation)) return "collation differs from table default"
  const defaultValue = expected.defaultGenerated && typeof row.default_value === "string" ? row.default_value.toLowerCase() : row.default_value
  if (defaultValue !== expected.defaultValue) return "default"
  const extra = [expected.defaultGenerated ? "default_generated" : "", expected.autoIncrement ? "auto_increment" : "", expected.onUpdate ? `on update ${expected.onUpdate}` : ""].filter(Boolean).join(" ")
  if (typeof row.extra !== "string" || row.extra.trim().toLowerCase() !== extra || row.generated !== "") return "column attributes (generated, auto_increment or on update)"
  return undefined
}

export function indexMatches(expected: IndexDefinition, rows: Record<string, unknown>[]) {
  return rows.length === expected.columns.length && rows.every((row, index) => (
    row.name === expected.name && row.column_name === expected.columns[index]
    && (row.position === index + 1 || row.position === String(index + 1))
    && (row.non_unique === (expected.unique ? 0 : 1) || row.non_unique === (expected.unique ? "0" : "1"))
    && row.prefix_length === null && row.direction === "A" && row.index_type === "BTREE" && row.visible === "YES"
  ))
}

export function quoteIdentifier(name: string) { return `\`${name.replace(/`/g, "``")}\`` }
