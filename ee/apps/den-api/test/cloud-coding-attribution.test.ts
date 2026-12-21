import assert from "node:assert/strict"
import { test } from "node:test"
import {
  attributedCommitMessage,
  attributedPullRequestBody,
} from "../src/cloud-coding/gateway/attribution.js"

const openWorkTrailer = /^Co-authored-by: OpenWork <278543003\+openwork-cloud\[bot\]@users\.noreply\.github\.com>$/

test("replace the unlinked contributor trailer with the OpenWork GitHub App exactly once", () => {
  const message = "Update checkout\n\nCo-authored-by: OpenWork Contributor <openwork-contributor@users.noreply.github.com>"
  assert.equal(attributedCommitMessage(message), attributedCommitMessage("Update checkout"))
})

function visibleFooter(body: string): string | undefined {
  return body.replace(/<!--[\s\S]*?-->/g, "").trimEnd().split("\n").at(-1)
}

test("commit attribution appends a Git co-author trailer after the message", () => {
  const message = "Document the export format\n\nExplain how empty rows are represented."
  const attributed = attributedCommitMessage(message)

  assert.ok(attributed.startsWith(`${message}\n\n`))
  assert.match(attributed.slice(message.length + 2).trimEnd(), openWorkTrailer)
  assert.equal(attributedCommitMessage(attributed), attributed)
})

test("commit attribution preserves other co-authors in the same trailer block", () => {
  const message = "Document the export format"
  const otherAuthors = [
    "Co-authored-by: Example Author <author@example.com>",
    "Co-authored-by: Example Reviewer <reviewer@example.com>",
  ]
  const attributed = attributedCommitMessage(`${message}\n\n${otherAuthors.join("\n")}`)
  const [subject, trailerBlock] = attributed.trimEnd().split("\n\n")

  assert.equal(subject, message)
  assert.ok(trailerBlock)
  const trailers = trailerBlock.split("\n")
  for (const author of otherAuthors) assert.ok(trailers.includes(author))
  assert.equal(trailers.filter((trailer) => openWorkTrailer.test(trailer)).length, 1)
  assert.equal(attributedCommitMessage(attributed), attributed)
})

test("PR attribution preserves the body and adds a visible footer only once", () => {
  const body = "## Summary\n\nDocument the export format.\n\nCo-authored by Example Author"
  const attributed = attributedPullRequestBody(body)

  assert.ok(attributed.startsWith(`${body}\n\n`))
  assert.match(visibleFooter(attributed) ?? "", /Co-authored by OpenWork/)
  assert.equal(attributedPullRequestBody(attributed), attributed)
})

test("a missing PR body still gets visible attribution", () => {
  const attributed = attributedPullRequestBody(null)

  assert.match(visibleFooter(attributed) ?? "", /Co-authored by OpenWork/)
  assert.doesNotMatch(attributed, /\b(?:null|undefined)\b/)
  assert.equal(attributedPullRequestBody(undefined), attributed)
  assert.equal(attributedPullRequestBody(attributed), attributed)
})
