import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { traceEventSchema, type TraceEvent } from "../src/trace/events.js"
import { renderSummary, summarizeTrace, type Classification, type Delivery, type OpenBoundary } from "../src/trace/summary.js"
import { buildFixture, buildFixtureFiles, fixtureDir, fixtureNow, scenarioNames, type ScenarioName } from "./trace-fixtures.js"
import { inspectTrace } from "./trace-inspect.js"

const expectations: Record<ScenarioName, [Classification, OpenBoundary["kind"] | null, Delivery["state"]]> = {
  "completed-delivered": ["delivered", null, "delivered"],
  "stalled-model-request": ["stalled", "model_request", "pending"],
  "stalled-tool-call": ["stalled", "tool_call", "pending"],
  "provider-timeout-then-recovery": ["delivered", null, "delivered"],
  "tool-malformed-result": ["failed", null, "pending"],
  "oversized-image-result": ["delivered", null, "delivered"],
  "persistence-fault": ["delivered", null, "delivered"],
  "cleanup-fault": ["failed", null, "delivered"],
  "stale-lease-abandoned": ["delivered", null, "delivered"],
  "cancelled": ["cancelled", null, "skipped"],
  "finished-undelivered": ["finished_undelivered", null, "failed"],
  "duplicate-out-of-order": ["delivered", null, "delivered"],
  truncated: ["finished_undelivered", null, "pending"],
}
const summarize = (rows: TraceEvent[], now = fixtureNow) => summarizeTrace(rows, { now })
function task(rows: TraceEvent[], now = fixtureNow) {
  const found = summarize(rows, now).turns.find(t => t.kind === "task")
  assert.ok(found)
  return found
}

test("two independent generations match every checked-in byte", () => {
  const first = buildFixtureFiles()
  const second = buildFixtureFiles()
  assert.deepEqual([...first.keys()].sort(), readdirSync(fixtureDir).sort())
  for (const [name, bytes] of first) {
    assert.equal(bytes, second.get(name), name)
    assert.equal(bytes, readFileSync(join(fixtureDir, name), "utf8"), name)
  }
})

for (const name of scenarioNames) {
  test(`${name}: strict event schema, summary golden and task diagnosis`, () => {
    const rows = readFileSync(join(fixtureDir, `${name}.jsonl`), "utf8").trimEnd().split("\n").map(line => traceEventSchema.parse(JSON.parse(line)))
    const summary = summarize(rows)
    assert.deepEqual(summary, JSON.parse(readFileSync(join(fixtureDir, `${name}.summary.json`), "utf8")))
    const t = task(rows)
    assert.deepEqual([t.classification, t.openBoundary?.kind ?? null, t.delivery.state], expectations[name])
    assert.ok(t.explanation)
  })
}

test("diagnose a missing stream end separately from missing headers", () => {
  const rows = buildFixture("stalled-model-request")
  const t = task(rows)
  assert.deepEqual(t.counts.modelRequests, { started: 3, ok: 0, error: 1, timeout: 1, cancelled: 0, open: 1 })
  assert.equal(t.openBoundary?.responseOpened, true)
  assert.equal(t.openBoundary?.modelAttempt, 3)
  assert.equal(task(rows.filter(e => e.type !== "model.response_opened")).openBoundary?.responseOpened, false)
  assert.equal(t.noProgress?.quietMs, 2000)
  assert.equal(t.terminal, null)
  assert.match(t.explanation ?? "", /model request/)
  assert.match(renderSummary(summarize(rows)), /model request/)
})

test("a dispatch, a return, a recorded result and a durable output are different evidence", () => {
  const stalled = task(buildFixture("stalled-tool-call"))
  assert.equal(stalled.openBoundary?.callId, "call_0001")
  assert.equal(stalled.progress.rawToolCalls, 1)
  assert.equal(stalled.progress.verified.toolResultsOk, 0)
  assert.equal(stalled.progress.verified.stepsCommitted, 0)
  assert.equal(stalled.progress.durableOutputs.known, false)
  const malformed = task(buildFixture("tool-malformed-result"))
  assert.equal(malformed.counts.toolCalls.returnedOk, 1)
  assert.equal(malformed.progress.verified.toolResultsOk, 0)
  const oversized = task(buildFixture("oversized-image-result"))
  assert.equal(oversized.progress.verified.toolResultsOk, 1)
  assert.deepEqual(oversized.progress.durableOutputs, { known: true, files: 1, fileBytes: 1024 })
})

test("queued, live, stale by age and abandoned observations are distinct", () => {
  const rows = buildFixture("stale-lease-abandoned")
  const abandon = rows.find(e => e.type === "step.attempt_abandoned")
  assert.ok(abandon)
  assert.equal(task(rows.filter(e => e.type === "turn.admitted")).classification, "queued")
  const running = rows.filter(e => e.seq < abandon.seq)
  assert.equal(task(running).classification, "live")
  assert.equal(task(running, fixtureNow + 600_000).classification, "stalled")
  assert.equal(task(rows.filter(e => e.seq <= abandon.seq)).classification, "abandoned")
  assert.equal(task(rows).counts.steps.attemptsAbandoned, 1)
  assert.equal(task(rows).counts.toolCalls.unanswered, 1)
})

test("shuffled and duplicated export lines change only anomaly codes", () => {
  const clean = summarize(buildFixture("completed-delivered"))
  const shuffled = summarize(buildFixture("duplicate-out-of-order"))
  const codes = shuffled.turns.flatMap(t => t.anomalies)
  assert.ok(codes.includes("duplicate_seq"))
  assert.ok(codes.includes("out_of_order_seq"))
  assert.deepEqual(shuffled.turns.map(t => ({ ...t, anomalies: [] })), clean.turns)
})

test("incomplete and unrecorded terminal writes are described, not repaired", () => {
  assert.deepEqual(summarize([]), { turns: [] })
  const end = buildFixture("tool-malformed-result").find(e => e.kind === "task" && e.type === "turn.ended")
  assert.ok(end)
  const lone = task([{ ...end, causeSeq: 999 }])
  assert.ok(lone.anomalies.includes("end_without_start"))
  assert.ok(lone.anomalies.includes("unknown_cause_seq"))
  assert.ok(lone.anomalies.includes("missing_admission"))
  const fault = task([{ ...end, type: "turn.end_unrecorded", causeSeq: null, error: null }])
  assert.equal(fault.terminal?.recorded, false)
  assert.ok(fault.anomalies.includes("missing_terminal_cause"))
})

test("inspector skips invalid lines, emits parseable JSON and diagnoses a missing file", () => {
  const row = buildFixture("stalled-tool-call").at(-1)
  const input = () => `${JSON.stringify(row)}\n{\n{}\n`
  assert.match(inspectTrace(["-"], input).text, /Skipped invalid lines: 2/)
  assert.equal(JSON.parse(inspectTrace(["-", "--json", "--now", String(fixtureNow)], input).text).invalidLines, 2)
  assert.equal(JSON.parse(inspectTrace(["-", "--trajectory"], input).text).trajectories.length, 1)
  const missing = inspectTrace(["synthetic-missing.jsonl"], file => readFileSync(join(fixtureDir, file), "utf8"))
  assert.equal(missing.code, 2)
  assert.match(missing.text, /does not exist/)
})
