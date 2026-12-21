import assert from "node:assert/strict"
import test from "node:test"
import { emitScheduledOutcome } from "./outcome.js"

test("scheduled terminal outcomes emit only bounded dimensions for both placements", () => {
  const published: unknown[] = []
  const write = (value: unknown) => published.push(value)
  emitScheduledOutcome({ trigger: "scheduled", executionTarget: "desktop", result: "skipped", reason: "runner_unavailable" }, write)
  emitScheduledOutcome({ trigger: "scheduled", executionTarget: "desktop", result: "failed", reason: "lease_lost" }, write)
  emitScheduledOutcome({ trigger: "scheduled", executionTarget: "cloud", result: "succeeded" }, write)
  emitScheduledOutcome({ trigger: "scheduled", executionTarget: "cloud", result: "failed", reason: "discard arbitrary failure text" }, write)
  emitScheduledOutcome({ trigger: "manual", result: "succeeded" }, write)
  emitScheduledOutcome({ trigger: "scheduled", result: "queued" }, write)
  assert.deepEqual(published, [
    { placement: "desktop", result: "skipped", reason: "runner_unavailable", responsible: "user_action" },
    { placement: "desktop", result: "failed", reason: "lease_lost", responsible: "openwork" },
    { placement: "cloud", result: "succeeded", reason: "none", responsible: "unknown" },
    { placement: "cloud", result: "failed", reason: "unknown", responsible: "unknown" },
  ])
})
