import assert from "node:assert/strict"
import { test } from "node:test"
import {
  automationRunCardModel,
  type AutomationRunCardEvent,
  type AutomationRunCardRun,
  type AutomationRunCardStatus,
} from "@openwork/types/automation-run-card"

const baseRun: AutomationRunCardRun = {
  id: "run-example",
  automationId: "automation-example",
  status: "succeeded",
  error: null,
  resultSummary: null,
  attemptCount: 1,
  startedAt: 20,
  finishedAt: 30,
  scheduledFor: 10,
  createdAt: 5,
}

function card(run: Partial<AutomationRunCardRun> = {}, events: readonly AutomationRunCardEvent[] = []) {
  return automationRunCardModel({ name: "Weekly recap", run: { ...baseRun, ...run }, events })
}

function step(sequence: number, payload: AutomationRunCardEvent["payload"], attempt = 1): AutomationRunCardEvent {
  return { type: "capability_execution", attempt, sequence, payload }
}

function warning(sequence: number, payload: AutomationRunCardEvent["payload"], attempt = 1): AutomationRunCardEvent {
  return { type: "warning", attempt, sequence, payload: { code: "connection_action_required", ...payload } }
}

const defaultStatuses: [AutomationRunCardRun["status"], AutomationRunCardStatus][] = [
  ["queued", "working"],
  ["claimed", "working"],
  ["running", "working"],
  ["succeeded", "done"],
  ["failed", "failed"],
  ["cancelled", "cancelled"],
  ["skipped", "failed"],
]

for (const [status, expected] of defaultStatuses) {
  test(`${status} is shown as ${expected} with no issues`, () => {
    assert.equal(card({ status }).status, expected)
  })
}

const unavailable: NonNullable<AutomationRunCardRun["error"]> = {
  code: "runner_unavailable", message: "Computer was offline.", retryable: false,
}

test("only an unstarted, unattempted runner-unavailable skip is missed", () => {
  const skipped: Partial<AutomationRunCardRun> = {
    status: "skipped", error: unavailable, attemptCount: 0, startedAt: null,
  }
  assert.equal(card(skipped).status, "missed")
  assert.equal(card({ ...skipped, attemptCount: 1 }).status, "failed")
  assert.equal(card({ ...skipped, startedAt: 0 }).status, "failed")
  assert.equal(card({ ...skipped, error: null }).status, "failed")
})

test("connection errors and live approvals need the person, while a finished run states what it achieved", () => {
  const error: NonNullable<AutomationRunCardRun["error"]> = {
    code: "connection_action_required", message: "Sign-in expired.", retryable: false,
  }
  assert.equal(card({ status: "failed", error }).status, "needs_you")
  const asked = step(1, { tool: "publish_draft", outcome: "asked", status: "error" })
  for (const [status, expected] of [["running", "needs_you"], ["succeeded", "partly_done"], ["failed", "failed"]] satisfies [AutomationRunCardRun["status"], string][]) {
    const model = card({ status }, [asked])
    assert.equal(model.status, expected)
    assert.equal(model.issues[0]?.kind, "approval")
  }
  const approved = step(2, { tool: "publish_draft", outcome: "done" })
  assert.equal(card({}, [asked, approved]).status, "done")
})

test("unresolved failures and blocks make a successful run partly done", () => {
  for (const payload of [{ status: "error" }, { outcome: "blocked" }]) {
    const events = [step(1, { tool: "save_draft", ...payload })]
    assert.equal(card({}, events).status, "partly_done")
    assert.equal(card({ status: "failed" }, events).status, "failed")
  }
})

test("only a later success for the same tool and connection clears an issue", () => {
  const failed = step(1, { tool: "save_draft", connectionName: "Drafts", outcome: "failed" })
  const recovered = step(4, { tool: "save_draft", connectionName: "Drafts", status: "completed" })
  const unrelated = step(3, { tool: "save_draft", connectionName: "Archive", outcome: "done" })
  const pending = step(2, { tool: "save_draft", connectionName: "Drafts", status: "running" })
  assert.equal(card({}, [unrelated, pending, failed]).status, "partly_done")
  const events = Object.freeze([recovered, unrelated, failed, pending])
  assert.deepEqual(card({}, events).issues, [])
  assert.equal(card({}, events).status, "done")
  assert.equal(card({}, [failed, { ...recovered, sequence: 0 }]).status, "partly_done")
})

test("issues from earlier attempts do not carry into a retry", () => {
  const oldApproval = step(50, { tool: "publish_draft", outcome: "asked" })
  const oldWarning = warning(51, { connectionName: "Drafts", state: "needs_connection" })
  const current = step(2, { name: "read_receipt", outcome: "failed" }, 2)
  const run = { attemptCount: 2 }
  const model = card(run, [oldWarning, current, oldApproval])
  assert.equal(model.status, "partly_done")
  assert.deepEqual(model.issues.map(({ tool }) => tool), ["read_receipt"])
  assert.deepEqual(card(run, [oldWarning, oldApproval]).issues, [])
})

test("issues are deduplicated by tool and connection, and sorted by what needs action first", () => {
  const initial = step(1, { tool: "save_draft", connectionId: "drafts-a", connectionName: "Drafts", outcome: "failed" })
  const events = [
    initial,
    step(2, { tool: "save_draft", connectionId: "drafts-b", connectionName: "Drafts", status: "error" }),
    step(3, { tool: "save_draft", connectionId: "drafts-a", connectionName: "Current drafts", outcome: "blocked" }),
    step(4, { tool: "publish_draft", outcome: "asked" }),
    warning(5, { connectionId: "archive", connectionName: "Old archive", state: "reauth_required" }),
    warning(6, { connectionId: "archive", connectionName: "Archive", state: "needs_connection" }),
    warning(7, { connectionId: "notes", connectionName: "Notes", state: "reauth_required" }),
  ]
  const { issues } = card({}, events)
  assert.deepEqual(issues.map(({ key: _key, ...issue }) => issue), [
    { kind: "connection", tool: null, connectionId: "archive", connectionName: "Archive", needsConnection: true },
    { kind: "connection", tool: null, connectionId: "notes", connectionName: "Notes", needsConnection: false },
    { kind: "approval", tool: "publish_draft", connectionId: null, connectionName: null, needsConnection: false },
    { kind: "blocked", tool: "save_draft", connectionId: "drafts-a", connectionName: "Current drafts", needsConnection: false },
    { kind: "failed", tool: "save_draft", connectionId: "drafts-b", connectionName: "Drafts", needsConnection: false },
  ])
  assert.equal(new Set(issues.map(({ key }) => key)).size, issues.length)
  assert.deepEqual(card({}, [...events].reverse()).issues, issues)
  assert.equal(issues[3]?.key, card({}, [initial]).issues[0]?.key)
})

test("catalog lookups and malformed payload fields do not create spurious issues", () => {
  const events = [
    step(1, { name: "openwork_search_capabilities", outcome: "failed" }),
    step(2, { tool: "listTools", outcome: "asked" }),
    { ...step(3, { tool: "other", status: "error" }), type: "capability_search" } satisfies AutomationRunCardEvent,
    step(4, { tool: {}, name: {}, outcome: true, status: ["error"] }),
    warning(5, { code: ["connection_action_required"], connectionId: "archive" }),
  ]
  assert.deepEqual(card({}, events).issues, [])
  const { issues } = card({}, [step(6, { tool: {}, name: "save_note", connectionId: 18, connectionName: false, outcome: "failed" })])
  assert.equal(issues[0]?.tool, "save_note")
  assert.equal(issues[0]?.connectionId, null)
  assert.equal(issues[0]?.connectionName, null)
})

test("the card shows a plain outcome only when there is one to read", () => {
  assert.deepEqual(card({ resultSummary: "  Saved the draft.  " }), {
    runId: "run-example", automationId: "automation-example", name: "Weekly recap",
    status: "done", at: 30, outcome: "Saved the draft.", issues: [],
  })
  assert.equal(card({ status: "running", resultSummary: "Not finished yet." }).outcome, null)
  assert.equal(card({ status: "failed", error: unavailable }).outcome, "Computer was offline.")
  for (const resultSummary of ['{"drafts":1}', '["draft"]']) {
    assert.equal(card({ status: "failed", resultSummary, error: unavailable }).outcome, null)
  }
  assert.equal(card({ finishedAt: null, startedAt: null }).at, 10)
  assert.equal(card({ finishedAt: null, startedAt: null, scheduledFor: null }).at, 5)
})
