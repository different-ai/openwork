import assert from "node:assert/strict"
import { test } from "node:test"
import { domainDraft, saveDomainDraft, discardDomainDraft } from "./organization-drafts"
import { memberPage } from "./member-page"

test("history can restore the domain editor only in the same visit and against the same saved value", () => {
  const visit = {}
  const draft = { text: "example.test", enabled: true }
  saveDomainDraft(visit, "", draft)
  assert.deepEqual(domainDraft(visit, ""), draft)
  assert.equal(domainDraft({}, ""), undefined)
  assert.equal(domainDraft(visit, "changed.test"), undefined)
  discardDomainDraft(visit)
  assert.equal(domainDraft(visit, ""), undefined)
})

test("Members bounds cached renders, searches every page and clamps after removal", () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ user: { name: "Person " + i, email: i + "@example.test" } }))
  assert.equal(memberPage(rows, "", 0, false).rows.length, 1000)
  assert.equal(memberPage(rows, "", 0).rows.length, 50)
  assert.equal(memberPage(rows, "999@", 0).rows[0], rows[999])
  assert.equal(memberPage(rows, "", 19).rows.at(-1), rows[999])
  assert.equal(memberPage(rows.slice(0, 950), "", 19).page, 18)
  assert.deepEqual(memberPage(rows, "missing", 0).rows, [])
})
