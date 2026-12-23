import assert from "node:assert/strict"

const journalFields = ["version", "commands", "requests"]
const commandFields = ["command", "creation", "sendReplay", "intendedSessionId", "lastObservedAt", "phase", "receipt",
  "promptMessageId", "turn", "lastMessageId", "completion", "completionAcknowledged", "progress", "reportedProgress"]
const requestFields = ["request", "sendReplay", "messageId", "turn", "completion", "completionAcknowledged"]

function record(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === "object" && !Array.isArray(value), "Expected a journal object")
  return Object.fromEntries(Object.entries(value))
}

function closedFields(value: Record<string, unknown>, fields: string[]) {
  const unknown = Object.keys(value).filter(key => !fields.includes(key))
  assert.equal(unknown.length, 0, `Unknown journal fields: ${unknown.join(", ")}`)
}

function checkJournalShape(bytes: string, reader: "v0.18.79" | "v0.18.80") {
  const journal = record(JSON.parse(bytes))
  closedFields(journal, journalFields)
  assert.equal(journal.version, 1, "Update the journal compatibility contract before changing its version")
  assert.ok(Array.isArray(journal.commands))
  assert.ok(Array.isArray(journal.requests))
  const receipts = new Set<string>()
  for (const value of journal.commands) {
    const entry = record(value)
    closedFields(entry, reader === "v0.18.79" ? commandFields : [...commandFields, "reportRetirement"])
    const retired = entry.reportRetirement !== undefined && entry.reportRetirement !== null
    if (retired) {
      assert.ok(entry.reportRetirement === "command_not_found" || entry.reportRetirement === "command_session_retired")
      assert.equal(entry.phase, "delivered")
      assert.equal(entry.progress, null)
    }
    if (entry.receipt === null) continue
    const receipt = record(entry.receipt)
    closedFields(receipt, ["workspaceId", "sessionId"])
    assert.equal(typeof receipt.workspaceId, "string")
    assert.equal(typeof receipt.sessionId, "string")
    if (entry.phase === "failed" || retired) continue
    const key = `${receipt.workspaceId}\0${receipt.sessionId}`
    assert.ok(!receipts.has(key), "Duplicate live journal receipt")
    receipts.add(key)
  }
  for (const entry of journal.requests) closedFields(record(entry), requestFields)
}

export function assertV01879JournalShape(bytes: string) {
  checkJournalShape(bytes, "v0.18.79")
}

export function assertV01880JournalShape(bytes: string) {
  checkJournalShape(bytes, "v0.18.80")
}

export function withoutReportRetirement(bytes: string) {
  const journal = record(JSON.parse(bytes))
  assert.ok(Array.isArray(journal.commands))
  return JSON.stringify({ ...journal, commands: journal.commands.map(value => {
    const entry = record(value)
    delete entry.reportRetirement
    return entry
  }) })
}
