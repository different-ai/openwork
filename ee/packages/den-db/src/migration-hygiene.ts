const drizzleBreakpoint = "--> statement-breakpoint"

type Token = { text: string; start: number; end: number }
type CreateTable = { table: string; guarded: boolean; keyword: Token; close?: number }
type CreateIndex = { table: string; inline?: { leading: string; definition: string } }
type AddColumns = { table: string; columns: string[]; start: number; end: number }
type Packet = {
  sql: string
  tokens: Token[]
  create?: CreateTable
  index?: CreateIndex
  add?: AddColumns
  removed?: boolean
}

function tokenizeWithOffsets(sql: string): Token[] {
  const token = /\s+|--(?=[\s\x00-\x1f]).*|#[^\r\n]*|\/\*[\s\S]*?\*\/|`(?:``|[^`])*`|'(?:''|\\[\s\S]|[^'\\])*'|"(?:""|\\[\s\S]|[^"\\])*"|[a-zA-Z_0-9$]+|[\s\S]/g
  const result: Token[] = []
  for (const match of sql.matchAll(token)) {
    const text = match[0]
    if (/^(?:\s|--|#|\/\*(?![!+]))/.test(text)) continue
    result.push({ text, start: match.index, end: match.index + text.length })
  }
  if (result.at(-1)?.text === ";") result.pop()
  return result
}

function word(token?: Token) {
  return token?.text.toUpperCase()
}

function identifier(token?: Token) {
  if (!token) return undefined
  if (/^`(?:``|[^`])+`$/.test(token.text)) return token.text.slice(1, -1).replaceAll("``", "`")
  if (/^[a-zA-Z_$][\w$]*$/.test(token.text)) return token.text
}

function closingParen(tokens: Token[], start: number) {
  if (tokens[start]?.text !== "(") return undefined
  let depth = 0
  for (let i = start; i < tokens.length; i++) {
    if (tokens[i].text === "(") depth++
    if (tokens[i].text === ")" && --depth === 0) return i
  }
}

function parseTable(tokens: Token[]): CreateTable | undefined {
  if (word(tokens[0]) !== "CREATE" || word(tokens[1]) !== "TABLE") return
  const guarded = word(tokens[2]) === "IF" && word(tokens[3]) === "NOT" && word(tokens[4]) === "EXISTS"
  const name = guarded ? 5 : 2
  const table = identifier(tokens[name])
  if (table === undefined || tokens[name + 1]?.text !== "(") return
  const close = closingParen(tokens, name + 1)
  return { table, guarded, keyword: tokens[1], close: close === tokens.length - 1 ? close : undefined }
}

function parseIndex(sql: string, tokens: Token[]): CreateIndex | undefined {
  if (word(tokens[0]) !== "CREATE") return
  const modifier = word(tokens[1])
  const index = ["UNIQUE", "FULLTEXT", "SPATIAL"].includes(modifier ?? "") ? 2 : 1
  if (word(tokens[index]) !== "INDEX" || identifier(tokens[index + 1]) === undefined) return
  const on = tokens.findIndex((token, i) => i > index + 1 && word(token) === "ON")
  if (on < 0) return
  const table = identifier(tokens[on + 1])
  const open = on + 2
  if (table === undefined || tokens[open]?.text !== "(") return
  const close = closingParen(tokens, open)
  if (on !== index + 2 || close !== tokens.length - 1 || index === 2 && modifier !== "UNIQUE" ||
      sql.slice(tokens[0].end, tokens[1].start).trim() ||
      sql.slice(tokens[on - 1].end, tokens[on].start).trim() ||
      sql.slice(tokens[on].end, tokens[on + 1].start).trim() ||
      !/^\s*;?\s*$/.test(sql.slice(tokens[close].end))) return { table }
  const leading = sql.slice(0, tokens[0].start).trim()
  const definition = sql.slice(tokens[1].start, tokens[on - 1].end) + sql.slice(tokens[on + 1].end, tokens[close].end)
  return { table, inline: { leading, definition } }
}

const columnTypes = new Set(("BIGINT BINARY BIT BLOB BOOLEAN CHAR DATE DATETIME DECIMAL DOUBLE ENUM FLOAT INT INTEGER JSON " +
  "LONGBLOB LONGTEXT MEDIUMBLOB MEDIUMINT MEDIUMTEXT NUMERIC REAL SET SMALLINT TEXT TIME TIMESTAMP TINYBLOB TINYINT TINYTEXT VARBINARY VARCHAR YEAR").split(" "))
const columnWords = new Set("NOT NULL DEFAULT TRUE FALSE UNSIGNED ZEROFILL CURRENT_TIMESTAMP ON UPDATE COMMENT COLLATE CHARACTER SET PRECISION".split(" "))
const constraintWords = new Set("INDEX KEY UNIQUE PRIMARY CONSTRAINT FOREIGN FULLTEXT SPATIAL CHECK".split(" "))

function parseAdd(sql: string, tokens: Token[]): AddColumns | undefined {
  if (word(tokens[0]) !== "ALTER" || word(tokens[1]) !== "TABLE") return
  const table = identifier(tokens[2])
  if (table === undefined || !tokens[3]) return
  const columns: string[] = []
  let i = 3
  while (i < tokens.length) {
    if (word(tokens[i++]) !== "ADD") return
    if (word(tokens[i]) === "COLUMN") i++
    const name = tokens[i++]
    if (constraintWords.has(word(name) ?? "")) return
    const column = identifier(name)?.toLowerCase()
    if (!column || columns.includes(column) || !columnTypes.has(word(tokens[i++]) ?? "")) return
    columns.push(column)
    while (i < tokens.length && tokens[i].text !== ",") {
      const text = tokens[i].text
      if (text === "(") {
        const close = closingParen(tokens, i)
        if (close === undefined || tokens.slice(i + 1, close).some(({ text }) => !/^(?:\d+|,|'[\s\S]*'|"[\s\S]*")$/.test(text))) return
        i = close + 1
      } else {
        if (!columnWords.has(word(tokens[i]) ?? "") && !/^(?:\d+|[+.-]|'[\s\S]*'|"[\s\S]*")$/.test(text)) return
        i++
      }
    }
    if (i < tokens.length && ++i === tokens.length) return
  }
  const start = tokens[3].start
  const end = tokens[tokens.length - 1].end
  if (sql.slice(tokens[0].end, tokens[1].start).trim() || sql.slice(tokens[1].end, tokens[2].start).trim() ||
      sql.slice(tokens[2].end, start).trim() || !/^\s*;?\s*$/.test(sql.slice(end))) return
  return { table, columns, start, end }
}

function canHoistAcross(packet: Packet, table: string) {
  if (packet.index?.inline !== undefined || packet.create?.close !== undefined || !packet.sql.trim()) return true
  const { tokens } = packet
  const target = identifier(tokens[2])
  if (word(tokens[0]) !== "ALTER" || word(tokens[1]) !== "TABLE" || !target || !tokens[3] || tokens[3].text === ".") return false
  return !tokens.slice(2).some((token) => {
    const name = identifier(token) ?? (/^".*"$/s.test(token.text) ? token.text.slice(1, -1).replaceAll('""', '"') : undefined)
    return name?.toLowerCase() === table || token.text === ";" || token.text.startsWith("/*!")
  })
}

export function inspectMigration(source: string): { sql: string; issues: string[] } {
  const issues: string[] = []
  const eol = source.includes("\r\n") ? "\r\n" : "\n"
  const packets: Packet[] = source.split(drizzleBreakpoint).map((sql) => {
    const tokens = tokenizeWithOffsets(sql)
    return { sql, tokens, create: parseTable(tokens), index: parseIndex(sql, tokens), add: parseAdd(sql, tokens) }
  })
  const tables = new Map<string, { packet: Packet; create: CreateTable; position: number; indexes: NonNullable<CreateIndex["inline"]>[] }[]>()
  for (const [position, packet] of packets.entries()) {
    const create = packet.create
    if (!create) continue
    if (!create.guarded) issues.push(`CREATE TABLE for ${create.table} needs IF NOT EXISTS.`)
    const instances = tables.get(create.table) ?? []
    instances.push({ packet, create, position, indexes: [] })
    tables.set(create.table, instances)
  }
  for (const [position, packet] of packets.entries()) {
    const index = packet.index
    if (!index) continue
    const targets = tables.get(index.table)
    if (!targets) continue
    const message = `Move standalone CREATE INDEX on new table ${index.table} into its CREATE TABLE.`
    const target = targets[0]
    if (targets.length !== 1 || target.create.close === undefined || target.position >= position || index.inline === undefined) {
      issues.push(`${message} Its CREATE TABLE or index syntax cannot be rewritten safely by the normalizer.`)
      continue
    }
    const table = index.table.toLowerCase()
    const blockers = packets.slice(target.position + 1, position)
    const offset = blockers.findIndex((between) => !canHoistAcross(between, table))
    if (offset !== -1) {
      const statement = blockers[offset].tokens.map((token) => token.text).join(" ").slice(0, 160)
      issues.push(`${message} Cannot hoist across statement ${target.position + offset + 2}: ${statement || blockers[offset].sql.trim().slice(0, 160)}`)
      continue
    }
    issues.push(message)
    target.indexes.push(index.inline)
    packet.removed = true
  }
  for (const targets of tables.values()) {
    for (const { packet, create, indexes } of targets) {
      if (indexes.length && create.close !== undefined) {
        const last = packet.tokens[create.close - 1]
        const close = packet.tokens[create.close]
        const gap = packet.sql.slice(last.end, close.start)
        const indent = /\n([\t ]+)\S/.exec(packet.sql.slice(create.keyword.end, close.start))?.[1] ?? "\t"
        const closeIndent = /\n([\t ]*)$/.exec(gap)?.[1] ?? ""
        const definitions = indexes.map(({ leading, definition }) => leading ? `${leading}${eol}${indent}${definition}` : definition)
        packet.sql = packet.sql.slice(0, last.end) + "," + gap.trimEnd() + eol + indent +
          definitions.join(`,${eol}${indent}`) + eol + closeIndent + packet.sql.slice(close.start)
      }
      if (!create.guarded) {
        const end = create.keyword.end
        packet.sql = packet.sql.slice(0, end) + " IF NOT EXISTS" + packet.sql.slice(end)
      }
    }
  }

  for (let i = 0; i < packets.length; i++) {
    const first = packets[i]
    if (!first.add) continue
    const columns = new Set(first.add.columns)
    const clauses: string[] = []
    while (i + 1 < packets.length) {
      const next = packets[i + 1]
      const add = next.add
      if (!add || add.table !== first.add.table || add.columns.some((column) => columns.has(column))) break
      for (const column of add.columns) columns.add(column)
      const leading = next.sql.slice(0, next.tokens[0].start).trim()
      const clause = next.sql.slice(add.start, add.end)
      clauses.push(leading ? `${leading}${eol}\t${clause}` : clause)
      next.removed = true
      i++
    }
    if (clauses.length) {
      issues.push(`Combine consecutive ALTER TABLE ${first.add.table} ADD COLUMN statements into one atomic ALTER TABLE.`)
      const end = first.add.end
      first.sql = first.sql.slice(0, end) + `,${eol}\t` + clauses.join(`,${eol}\t`) + first.sql.slice(end)
    }
  }
  const sql = packets.filter((packet) => !packet.removed).map((packet) => packet.sql).join(drizzleBreakpoint)
  return { sql: packets.at(-1)?.removed ? sql.trimEnd() + (source.match(/\s*$/)?.[0] ?? "") : sql, issues }
}
