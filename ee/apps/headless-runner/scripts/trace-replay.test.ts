import assert from "node:assert/strict"
import { test } from "node:test"
import { recordedTools, ReplayExternalEffectError, replayTrace } from "../src/trace/replay.js"
import { summarizeTrace } from "../src/trace/summary.js"
import { buildFixture, fixtureNow, scenarioNames } from "./trace-fixtures.js"

for (const name of scenarioNames) {
  test(`${name}: replay is deterministic and agrees with summary`, () => {
    const rows = buildFixture(name)
    const options = { now: fixtureNow }
    const result = replayTrace(rows, options)
    assert.deepEqual(result.summary, summarizeTrace(rows, options))
    assert.deepEqual(replayTrace(rows, options), result)
    assert.equal(result.stepsReplayed, 1)
    assert.ok(result.checks.every(c => c.ok))
  })
}

test("a persisted result is a reference, never its contents or a live call", () => {
  const stub = recordedTools(buildFixture("oversized-image-result"))
  const result = stub.call("call_0001")
  assert.deepEqual(Object.keys(result).sort(), ["contentRef", "outcome", "sizes"])
  assert.equal(result.sizes.imageBytes, 8_388_608)
  assert.equal(result.contentRef.callId, "call_0001")
  assert.equal(result.contentRef.access, "restricted")
  result.contentRef.callId = null
  assert.equal(stub.call("call_0001").contentRef.callId, "call_0001")
  assert.throws(() => stub.call("call_0002"), ReplayExternalEffectError)
  for (const name of ["stalled-tool-call", "tool-malformed-result"] as const) {
    assert.throws(() => recordedTools(buildFixture(name)).call("call_0001"), ReplayExternalEffectError)
  }
  assert.equal(recordedTools(buildFixture("stale-lease-abandoned")).call("call_0001").outcome, "abandoned")
})

test("a call ID used by two sessions is ambiguous", () => {
  const rows = buildFixture("completed-delivered")
  const other = rows.map(e => ({ ...e, sessionId: `hs_wb_${"c3".repeat(20)}` }))
  assert.throws(() => recordedTools([...rows, ...other]).call("call_0001"), ReplayExternalEffectError)
})

test("missing starts and causes, repeated attempts and late work fail named checks", () => {
  const rows = buildFixture("completed-delivered")
  const start = rows.find(e => e.type === "step.attempt_started")
  assert.ok(start)
  const broken = rows.filter(e => e.type !== "tool.dispatched")
  const late = { ...start, seq: 999, causeSeq: 998 }
  const result = replayTrace([...broken, late])
  assert.deepEqual(result.checks.filter(c => !c.ok).map(c => c.code), ["ends_have_starts", "attempts_increase", "terminal_order", "causes_resolve"])
})

test("replay tolerates an empty or parentless export", () => {
  assert.equal(replayTrace([]).stepsReplayed, 0)
  const lone = buildFixture("completed-delivered").filter(e => e.type === "tool.returned")
  assert.equal(replayTrace(lone).summary.turns.length, 1)
  assert.throws(() => recordedTools([]).call("call_0001"), ReplayExternalEffectError)
})
