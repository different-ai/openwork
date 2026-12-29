import assert from "node:assert/strict"
import { test } from "node:test"

import { automationOutcomeLine, hideRawIds } from "../src/automation-run-text.ts"

const uuid = "1234abcd-0000-4000-8000-123456abcdef"
const threadId = "12ab34cd56ef78ab"
const driveId = "1DemoAbCdEfGhIjKlMnOpQrStUvWxYz"

test("hides standalone identifiers, internal URIs, and the labels and brackets they leave behind", () => {
  assert.equal(
    hideRawIds([
      `Updated the database (id: ${uuid}).`,
      `Synced records [${uuid.replaceAll("-", "")}] from Notion <collection://${uuid}>.`,
      "Connection `emc_demo123` is active; run (atr_fake123) is done.",
      "Checked the provider (ipr_demo123), session [ses_demo321], and organization {org_demo456}.",
      `Opened Gmail [ID: ${threadId}] and the Drive folder (${driveId}).`,
      "Saved the notes (mcp://example/resource).",
      "ID: atr_fake123 Finished.",
    ].join("\r\n")),
    [
      "Updated the database.",
      "Synced records from Notion.",
      "Connection is active; run is done.",
      "Checked the provider, session, and organization.",
      "Opened Gmail and the Drive folder.",
      "Saved the notes.",
      "Finished.",
    ].join("\r\n"),
  )
})

test("softens connector tools without breaking ordinary words, markdown, links, and file names", () => {
  const url = `https://example.test/path(${uuid})/[${driveId}]?thread=${threadId}&run=atr_fake123`
  const ordinary = [
    "## Follow-up at 09:30 on 2026-12-23",
    "- End-to-end and one-to-one; Notion-style notes cost $19.95.",
    `- Send to slack_send_as_bot+demo@example.test; attach notion-update-page.md and ${driveId}.csv.`,
    `- Keep [the link](${url}) and ${url}.`,
    "- Keep 1234567890123456 and SomeLongOrdinaryCapitalizedWords.csv.",
  ].join("\n")
  assert.equal(hideRawIds(ordinary), ordinary)
  assert.equal(hideRawIds(`* \`notion-update-page\` and __slack_send_as_bot__ (id: ${uuid})\n  - [Open](${url})`),
    `* \`Notion update page\` and __Slack send as bot__\n  - [Open](${url})`)
  assert.equal(hideRawIds(`See ${url} (id: atr_fake123).`), `See ${url}.`)
})

test("keeps the first two meaningful sentences and strips markdown", () => {
  assert.equal(automationOutcomeLine([
    "# Daily sync",
    "**Run summary**",
    "```json",
    '{"hidden": true}',
    "```",
    "| Where | Count |",
    "| --- | --- |",
    "| Notion | 2 |",
    `- **Updated** [two pages](https://example.test/pages(note)) (id: ${uuid}).`,
    "- Sent a recap via `slack_send_as_bot`.",
    "- You can review the logs later.",
  ].join("\n")), "Updated two pages. Sent a recap via Slack send as bot.")
  assert.equal(automationOutcomeLine("# Synced to Notion"), "Synced to Notion")
  assert.equal(automationOutcomeLine("Daily sync\n===\nSent the recap."), "Sent the recap.")
})

test("does not split on decimals, abbreviations, email addresses, or file names", () => {
  assert.equal(
    automationOutcomeLine("Sent report.v2.csv to sample@example.test, e.g. for Dr. Birch, and recorded $23.45. Nothing else changed. Extra notes follow."),
    "Sent report.v2.csv to sample@example.test, e.g. for Dr. Birch, and recorded $23.45. Nothing else changed.",
  )
  assert.equal(automationOutcomeLine("保存しました。同期完了です。続きは不要です。"), "保存しました。同期完了です。")
})

test("suppresses empty and structured results without mistaking prose for JSON", () => {
  for (const text of [null, undefined, "  ", "{}", "[]", '[1, {"done":true}]', '```json\n{"done":true}\n```', `[ID: ${uuid}]`]) {
    assert.equal(automationOutcomeLine(text), null)
  }
  assert.equal(automationOutcomeLine("[Draft] is ready for review."), "[Draft] is ready for review.")
})

test("truncates very long results at a word boundary and never splits surrogate pairs", () => {
  const outcome = automationOutcomeLine("Updated records " + "with notes ".repeat(10_000) + ".")
  assert.equal(outcome, "Updated records " + "with notes ".repeat(18) + "with…")
  const unbroken = "🙂".repeat(50_000)
  assert.equal(automationOutcomeLine(unbroken), "🙂".repeat(109) + "…")
  assert.equal(hideRawIds(`Processed ${" ".repeat(100_000)}(id: ${uuid}) today.`), "Processed today.")
  assert.equal(hideRawIds("collection://example" + "!".repeat(100_000)), "!".repeat(100_000))
})

test("everyday snake case words that share an id prefix are kept", () => {
  for (const text of ["Ran run_tests and team_updates.", "Read org_chart and con_notes."]) assert.equal(hideRawIds(text), text)
})
