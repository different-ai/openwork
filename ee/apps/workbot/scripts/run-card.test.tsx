import assert from "node:assert/strict"
import { test } from "node:test"
import type { AutomationRunCardModel, AutomationRunIssue } from "@openwork/types/automation-run-card"
import { renderToStaticMarkup } from "react-dom/server"
import { WorkbotRunCard, type WorkbotRunCardProps } from "../../../packages/workbot-ui/src/run-card.js"

const model: AutomationRunCardModel = {
  runId: "run_example",
  automationId: "aut_example",
  name: "Morning digest",
  status: "done",
  at: Date.UTC(2026, 11, 21, 17, 30),
  outcome: "Collected the updates.",
  issues: [],
}

function render(props: Partial<WorkbotRunCardProps> = {}) {
  return renderToStaticMarkup(<WorkbotRunCard model={model} timeZone="America/Los_Angeles" {...props} />)
}

const emptyIssue: AutomationRunIssue = {
  key: "Example",
  kind: "failed",
  tool: null,
  connectionId: null,
  connectionName: null,
  needsConnection: false,
}

test("shows status, local time and a plain-text outcome without repeating the routine name", () => {
  const html = render({ model: { ...model, outcome: "Collected <b>updates</b> for emc_example." } })
  assert.match(html, /data-workbot-run-card="run_example" data-automation-run-status="done"/)
  assert.match(html, />Done<.*>9:30\sAM<.*Collected &lt;b&gt;updates&lt;\/b&gt; for\./)
  assert.doesNotMatch(html, /Morning digest|emc_example|<b>/)
})

test("each status has a readable fallback and only Failed uses the danger color", () => {
  const statuses: Array<[AutomationRunCardModel["status"], string, string]> = [
    ["working", "Working", "Working on it"],
    ["done", "Done", "Finished with nothing to report."],
    ["partly_done", "Partly done", "Some steps did not finish."],
    ["failed", "Failed", "This run did not finish."],
    ["needs_you", "Needs you", "This run needs your attention."],
    ["missed", "Missed", "This run never started."],
    ["cancelled", "Cancelled", "This run was stopped."],
  ]
  for (const [status, label, fallback] of statuses) {
    const html = render({ model: { ...model, status, outcome: null } })
    assert.ok(html.includes(`>${label}<`))
    assert.ok(html.includes(`>${fallback}<`))
    assert.equal(html.includes("--wb-danger"), status === "failed")
  }
})

test("shows at most three issues, with one action only where available", () => {
  const issues: AutomationRunIssue[] = [
    { ...emptyIssue, key: "connection", kind: "connection", tool: "notion-update-page", connectionName: "Linear" },
    { ...emptyIssue, key: "approval", kind: "approval", tool: "slack-send-message" },
    { ...emptyIssue, key: "blocked", kind: "blocked", tool: "emc_example" },
    { ...emptyIssue, key: "later", connectionName: "Calendar" },
  ]
  const html = render({
    model: { ...model, issues, status: "needs_you" },
    issueAction: (issue) => issue.kind === "connection" ? { label: "Reconnect", run: () => undefined } : null,
  })
  assert.match(html, /Linear needs a fresh sign-in/)
  assert.match(html, /Slack send message asked for your approval/)
  assert.match(html, /A step is blocked by your organization/)
  assert.doesNotMatch(html, /notion-update-page|slack-send-message|emc_example|Calendar didn't work/)
  assert.deepEqual([...html.matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map((match) => match[1]), ["Reconnect"])
  assert.match(render({ model: { ...model, issues: issues.slice(3) } }), /Calendar didn&#x27;t work/)
})

test("instructions start collapsed and are absent when there is nothing to show", () => {
  const html = render({ instructions: "Read the garden notes for emc_example." })
  const disclosure = /<button[^>]*type="button"[^>]*aria-expanded="false"[^>]*aria-controls="([^"]+)"[^>]*>.*Show instructions<\/button>/.exec(html)
  assert.ok(disclosure?.[1])
  assert.ok(html.includes(`id="${disclosure[1]}" hidden=""`))
  assert.doesNotMatch(html, /garden notes|emc_example/)
  assert.doesNotMatch(render({ instructions: "emc_example" }), /Show instructions/)
})
