import { DatabaseSync } from "node:sqlite"
import { fingerprint, digest, createHost, connect, listen } from "../../../../packages/module-host/index.mjs"
import { pack, fields, provide, publicNames, key, z, current, check } from "../contracts.mjs"

const date = z.iso.date()
const aging = z.strictObject({ asOf: date })
const receipt = z.strictObject({ asOf: date, body: z.string().min(1).max(700_000) })
const invoice = z.strictObject({
  customer: z.string().trim().min(1).max(100), due: date, cents: z.int().min(1).max(1_000_000_000),
})

function exportAging(db, asOf) {
  const lines = db.prepare("SELECT customer, due, cents FROM receivables WHERE issued <= ? AND (settled IS NULL OR settled > ?) ORDER BY due, customer LIMIT 2001").all(asOf, asOf)
  check(lines.length <= 2000, "too_many_rows", "Narrow the report in the accounting application.")
  const report = ["Customer,Due,Days overdue,Balance in cents"]
  for (const raw of lines) {
    const { customer, due, cents } = invoice.parse(raw)
    const safe = (/^[=+@-]/.test(customer) ? "'" : "") + customer.replace(/[\r\n\t]/g, " ").replaceAll('"', '""')
    const days = Math.max(0, (Date.parse(asOf) - Date.parse(due)) / 86_400_000)
    report.push('"' + safe + '",' + due + "," + days + "," + cents)
  }
  return receipt.parse({ asOf, body: report.join("\r\n") + "\r\n" })
}

// This side runs next to the accounting application's approved, read-only projection.
export async function serveOffice(path) {
  const db = new DatabaseSync(path, { readOnly: true })
  const report = pack("office", {
    aging: fields("Export the outstanding balances report", aging.shape, (_, { asOf }) => exportAging(db, asOf)),
  })
  const host = createHost()
  host.register(report)
  const allowed = publicNames([report])
  const org = "office", actor = "exporter", app = "reports"
  host.configure(org, { permitted: allowed })
  host.account(org, actor, { kind: "person", member: actor, allowed })
  host.install(org, app, { allowed })
  const server = await listen(host)
  const client = connect(server.origin, host.issue({ org, actor, app, actions: allowed, ttl: 86_400_000 }))
  return { client, async close() { client.close(); await server.close(); host.close(); db.close() } }
}

export const reports = pack("reports", {
  aging: provide("Create a CSV aging report", aging.shape, async (ctx, input) => {
    const { body, asOf } = receipt.parse(await ctx.invoke("export", input))
    check(asOf === input.asOf, "wrong_date")
    const file = { name: "aging-" + asOf + ".csv", type: "text/csv", digest: digest(body) }
    const key = fingerprint([ctx.identity.actor, asOf, file.digest])
    return ctx.atomic(tx => {
      if (!tx.get("reports", key)) tx.put("reports", key, 0, { owner: ctx.identity.actor, file, body })
      return { key, ...file }
    })
  }),
  file: fields("Read my exported CSV", key, (ctx, { key }) => {
    const row = current(ctx, "reports", key).value
    check(row.owner === ctx.identity.actor, "not_owner")
    return { ...row.file, body: row.body }
  }),
})

export function sampleProjection(path) {
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE IF NOT EXISTS receivables(customer TEXT, issued TEXT, due TEXT, cents INTEGER, settled TEXT, private_note TEXT);
    INSERT INTO receivables SELECT 'North Studio','2026-11-14','2026-12-02',101550,NULL,'hidden' WHERE NOT EXISTS(SELECT 1 FROM receivables);
    INSERT INTO receivables SELECT 'Harbor Works','2026-11-28','2026-12-15',204500,'2026-12-21','hidden' WHERE NOT EXISTS(SELECT 1 FROM receivables WHERE customer='Harbor Works');`)
  db.close()
}
