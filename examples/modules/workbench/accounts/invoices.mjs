import { pack, write, fields, key, version, caption, id, z, current, check } from "../contracts.mjs"
const item = z.strictObject({
  id, label: caption, category: caption, cents: z.int().min(-100_000_000).max(100_000_000),
  page: z.int().min(1).max(500), row: z.int().min(1).max(5000),
})
const visible = (ctx, { key }) => current(ctx, "ledger", key).value.readers.includes(ctx.identity.actor)
const approved = { only: visible }
const total = lines => lines.reduce((sum, line) => sum + line.cents, 0)
function load(ctx, { key, revision }) {
  const invoice = current(ctx, "ledger", key)
  check(invoice.revision === revision, "new_document", "The source document has changed. Open the new version.", 409)
  return invoice.value.lines
}

export const invoices = pack("invoices", {
  import: write("Import a reconciled invoice", {
    ...version, customer: caption, readers: z.array(id).min(1).max(32), lines: z.array(item).min(1).max(500),
  }, (ctx, { key, revision, customer, readers, lines }) => {
    check(new Set(lines.map(row => row.id)).size === lines.length, "duplicate_line")
    check(new Set(lines.map(row => row.page + ":" + row.row)).size === lines.length, "duplicate_reference")
    ctx.put("ledger", key, revision, { customer, readers, lines })
    return { key, revision: revision + 1 }
  }, { visibility: "internal" }),
  open: fields("Open an invoice at its current revision", key, (ctx, { key }) => {
    const row = current(ctx, "ledger", key)
    const { customer, lines } = row.value
    return { key, revision: row.revision, customer, lines, cents: total(lines) }
  }, approved),
  explain: fields("Trace the amount to exact source rows", { ...version, excluded: z.array(id).max(500) }, (ctx, input) => {
    const lines = load(ctx, input)
    const omit = new Set(input.excluded)
    check(input.excluded.every(ref => lines.some(line => line.id === ref)), "unknown_line")
    const included = lines.filter(line => !omit.has(line.id))
    return { key: input.key, revision: input.revision, cents: total(included), original: total(lines),
      categories: Object.entries(Object.groupBy(included, line => line.category)).map(([label, items]) =>
        ({ label, cents: total(items), source: items.map(row => row.id) })) }
  }, approved),
  locate: fields("Find the page and row for one line", { ...version, line: id }, (ctx, input) => {
    const line = load(ctx, input).find(row => row.id === input.line)
    check(line, "unknown_line")
    return { key: input.key, revision: input.revision, line }
  }, approved),
})

export const sampleInvoice = {
  key: "INV-0148", revision: 0, readers: ["owner", "editor"], customer: "North Studio",
  lines: [
    { id: "A-01", label: "Prototype tooling", category: "Production", cents: 78400, page: 1, row: 1 },
    { id: "A-02", label: "Celadon glaze", category: "Materials", cents: 9250, page: 1, row: 2 },
    { id: "A-03", label: "Protective cartons", category: "Materials", cents: 9250, page: 2, row: 1 },
    { id: "A-04", label: "Ground shipping", category: "Delivery", cents: 4650, page: 2, row: 2 },
  ],
}
