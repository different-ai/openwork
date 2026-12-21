import assert from "node:assert/strict"
import { test } from "node:test"
import { domainDraft, saveDomainDraft, discardDomainDraft } from "./organization-drafts"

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
