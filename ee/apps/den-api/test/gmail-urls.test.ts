import assert from "node:assert/strict"
import { test } from "node:test"
import { gmailDraftUrl, gmailThreadUrl } from "../src/capability-sources/gmail.js"

test("gmailDraftUrl uses u/0/ with authuser so Gmail preserves the #drafts fragment across redirects", () => {
  assert.equal(
    gmailDraftUrl("18f0000000000001", "alex@example.test"),
    "https://mail.google.com/mail/u/0/?authuser=alex%40example.test#drafts?compose=18f0000000000001",
  )
  assert.equal(
    gmailDraftUrl("18f0000000000001"),
    "https://mail.google.com/mail/u/0/#drafts?compose=18f0000000000001",
  )
  assert.equal(
    gmailDraftUrl("18f0000000000001", "   "),
    "https://mail.google.com/mail/u/0/#drafts?compose=18f0000000000001",
  )
  assert.equal(gmailDraftUrl(null, "alex@example.test"), null)
})

test("gmailThreadUrl uses u/0/ with authuser so Gmail preserves the #all fragment across redirects", () => {
  assert.equal(
    gmailThreadUrl("18f0000000000002", "alex@example.test"),
    "https://mail.google.com/mail/u/0/?authuser=alex%40example.test#all/18f0000000000002",
  )
  assert.equal(
    gmailThreadUrl("18f0000000000002"),
    "https://mail.google.com/mail/u/0/#all/18f0000000000002",
  )
  assert.equal(gmailThreadUrl(undefined, "alex@example.test"), null)
})
