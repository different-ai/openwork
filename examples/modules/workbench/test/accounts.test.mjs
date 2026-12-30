import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { readFile } from "node:fs/promises"
import { digest } from "../../../../packages/module-host/index.mjs"
import { invoices, sampleInvoice } from "../accounts/invoices.mjs"
import { reports, serveOffice, sampleProjection } from "../accounts/export.mjs"
import { accountAssets } from "../accounts/assets.mjs"
import { fixture, rejected } from "./fixture.mjs"
import { browserFor, open, shot } from "./browser.mjs"

const key = sampleInvoice.key
async function setup(t) {
  const f = await fixture(t, [invoices, reports], { assets: accountAssets() })
  const operator = f.issue("timer", "worker", ["invoices.import@1"])
  await f.host.invoke(operator, "invoices.import@1", sampleInvoice)
  return { f, operator }
}
test("27 — equal amounts locate distinct source rows, what-if never updates the ledger and stale references fail", async t => {
  const { f, operator } = await setup(t)
  const owner = f.client()
  const original = await owner.call("invoices.open@1", { key })
  await assert.rejects(f.client("guest").call("invoices.open@1", { key }), rejected("access_denied"))
  await assert.rejects(owner.call("invoices.import@1", sampleInvoice), rejected("unavailable"))
  const browser = await browserFor(t)
  const page = await open(browser, f.origin + "/invoice", f.issue())
  await page.getByRole("button", { name: "Explain $1,015.50" }).click()
  await page.getByText("A-02", { exact: true }).click()
  await page.getByText(/A-02 · Page 1, row 2 · Celadon glaze/).waitFor()
  await page.getByRole("button", { name: "Locate Protective cartons for $92.50" }).click()
  await page.getByText(/A-03 · Page 2, row 1 · Protective cartons/).waitFor()
  await page.getByLabel("Include Celadon glaze").uncheck()
  await page.getByText("$923.00", { exact: true }).waitFor()
  await shot(page, "27-invoice")
  assert.deepEqual(await owner.call("invoices.open@1", { key }), original)
  await f.host.invoke(operator, "invoices.import@1", { ...sampleInvoice, revision: 1, lines: original.lines.toReversed() })
  await page.getByRole("button", { name: "Restore all" }).click()
  await page.getByText(/source document has changed/).waitFor()
  await assert.rejects(owner.call("invoices.locate@1", { key, revision: 1, line: "A-02" }), rejected("new_document"))
})

test("29 — an export-only client downloads an aging report, with no desktop, mutation, SQL or file-path access", async t => {
  const { f } = await setup(t)
  const filename = join(f.root, "accounts.sqlite")
  sampleProjection(filename)
  const db = new DatabaseSync(filename)
  db.prepare("INSERT INTO receivables VALUES(?,?,?,?,?,?)").run("=1+1", "2026-10-01", "2026-11-01", 10000, null, "sensitive")
  db.close()
  const office = await serveOffice(filename)
  t.after(() => office.close())
  f.host.bind("tenant", "reports", "export", input => office.client.call("office.aging@1", input))
  const scopes = ["reports.aging@1", "reports.file@1"]
  const client = f.client("owner", "desk", scopes)
  const asOf = "2026-12-28"
  const issued = await client.call("reports.aging@1", { asOf })
  const { body } = await client.call("reports.file@1", { key: issued.key })
  assert.equal(digest(body), issued.digest)
  assert.match(body, /"North Studio",2026-12-02,26,101550/)
  assert.match(body, /"'=1\+1"/)
  assert.doesNotMatch(body, /hidden|sensitive|Harbor Works/)
  assert.deepEqual((await office.client.discover()).operations.map(item => item.action), ["office.aging@1"])
  await assert.rejects(f.client("editor").call("reports.file@1", { key: issued.key }), rejected("not_owner"))
  for (const action of ["accounts.post@1", "computer.control@1", "invoices.open@1"]) {
    await assert.rejects(client.call(action, {}), rejected("missing_permission"))
    await assert.rejects(office.client.call(action, {}), rejected("missing_permission"))
  }
  await assert.rejects(office.client.call("office.aging@1", { asOf, statement: "other" }), rejected("invalid"))
  await assert.rejects(client.call("reports.aging@1", { asOf, path: "/other.csv" }), rejected("invalid"))
  const page = await open(await browserFor(t), f.origin + "/invoice", f.issue("owner", "desk", scopes))
  await page.getByText("Create CSV").click()
  const downloading = page.waitForEvent("download")
  await page.getByRole("link", { name: "Download aging-2026-12-28.csv" }).click()
  const download = await downloading
  assert.equal(await readFile(await download.path(), "utf8"), body)
})
