import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { traceEventSchema, type TraceCause, type TraceEvent, type TraceEventType } from "../src/trace/events.js"
import { summarizeTrace } from "../src/trace/summary.js"
import { buildTrajectories } from "../src/trace/trajectory.js"

export const fixtureDir = fileURLToPath(new URL("../test-fixtures/trace/", import.meta.url))
export const base = 1_800_000_000_000
export const fixtureNow = base + 60_000
export const scenarioNames = [
  "completed-delivered", "stalled-model-request", "stalled-tool-call", "provider-timeout-then-recovery", "tool-malformed-result",
  "oversized-image-result", "persistence-fault", "cleanup-fault", "stale-lease-abandoned", "cancelled", "finished-undelivered",
  "duplicate-out-of-order", "truncated",
] as const
export type ScenarioName = typeof scenarioNames[number]
const sessionId = `hs_wb_${"a1".repeat(20)}`
const root = "wb_synthetic0001"
const task = `${root}.t1`
const report = `${task}.r`
const callId = "call_0001"
const cause = (code: string): TraceCause => ({ kind: "error", name: "SyntheticError", code, message: null, messageChars: 0, valueType: "object", frames: [], cause: null })
type Fields = Partial<Pick<TraceEvent, "step" | "attempt" | "modelAttempt" | "outcome" | "callId" | "at" | "causeSeq" | "durationMs" | "data" | "error">>

export function buildFixture(name: ScenarioName): TraceEvent[] {
  if (name === "duplicate-out-of-order") {
    const clean = buildFixture("completed-delivered")
    return [clean[2], clean[0], clean[1], ...clean.slice(3), clean[2], clean[7]]
  }
  const events: TraceEvent[] = []
  function emit(messageId: string, type: TraceEventType, fields: Fields = {}) {
    const seq = events.length + 1
    const at = base + seq * 1000
    events.push(traceEventSchema.parse({
      v: 1, seq, sessionId, messageId, type, kind: messageId === root ? "message" : messageId === task ? "task" : "report",
      parentMessageId: messageId === root ? null : messageId === task ? root : task, outcome: null,
      step: null, attempt: null, modelAttempt: null, callId: null, causeSeq: null, at, ingestedAt: at, durationMs: null, data: {}, error: null, ...fields,
    }))
    return seq
  }
  function start(id: string) {
    emit(id, "turn.admitted", { data: { execution: "steps", runnerVersion: "synthetic.1" } })
    return emit(id, "turn.started")
  }
  const rootStart = start(root)
  emit(root, "turn.ended", { causeSeq: rootStart, outcome: "ok", data: { status: "completed", stepsCommitted: 0, toolCallsTotal: 0 } })
  const taskStart = start(task)
  let attempt = 1
  const stepEvent = (type: TraceEventType, fields: Fields = {}) => emit(task, type, { step: 0, attempt, ...fields })
  let stepStart = stepEvent("step.attempt_started")
  let dispatches = 0
  let commits = 0
  const files = name === "oversized-image-result" ? 1 : 0
  const fileBytes = files * 1024
  function request(modelAttempt: number, outcome: "ok" | "error" | "timeout" | null) {
    const requestId = `synthetic_${modelAttempt}`
    const causeSeq = stepEvent("model.request_started", { modelAttempt })
    stepEvent("model.response_opened", { causeSeq, modelAttempt, outcome: "ok", durationMs: 1000, data: { httpStatus: 200, requestId } })
    if (!outcome) return
    const errorCode = outcome === "timeout" ? "stream_timeout" : "stream_error"
    stepEvent("model.request_ended", {
      causeSeq, modelAttempt, outcome, durationMs: 2000, data: { httpStatus: 200, requestId, ...(outcome !== "ok" ? { errorCode, retryable: true } : {}) },
      error: outcome !== "ok" ? cause(errorCode) : null,
    })
  }
  function quiet(phase: "model_request" | "tool_call") {
    stepEvent("progress.none", { data: { phase, held: true, quietMs: 1000 } })
    stepEvent("progress.none", { data: { phase, held: true, quietMs: 2000 } })
  }
  if (name === "stalled-model-request") {
    request(1, "timeout")
    request(2, "error")
    request(3, null)
    quiet("model_request")
    return events
  }
  function endTask(status: "completed" | "aborted" | "failed", failure = "invalid_result") {
    const errorCode = status === "failed" ? failure : null
    emit(task, "turn.ended", {
      causeSeq: taskStart, outcome: status === "completed" ? "ok" : status === "aborted" ? "cancelled" : "error",
      data: { status, stepsCommitted: commits, toolCallsTotal: dispatches, ...(errorCode ? { errorCode } : {}) }, error: errorCode ? cause(errorCode) : null,
    })
  }
  if (name === "cancelled") {
    stepEvent("step.failed", { causeSeq: stepStart, outcome: "cancelled", data: { phase: "setup" }, error: cause("cancelled") })
    endTask("aborted")
    emit(task, "delivery.report_skipped", { data: { reason: "aborted" } })
    return events
  }
  if (name === "truncated") {
    stepEvent("trace.truncated")
    commits = 1
    endTask("completed")
    return events
  }
  if (name === "provider-timeout-then-recovery") request(1, "timeout")
  request(name === "provider-timeout-then-recovery" ? 2 : 1, "ok")
  stepEvent("model.answer_received", { outcome: "ok", data: { model: "synthetic-model", textChars: 5, toolCalls: 1, inputTokens: 12, cachedInputTokens: 2, outputTokens: 8, cutOff: false } })
  stepEvent("step.answer_saved", { outcome: "ok", data: { toolCalls: 1 } })
  const dispatch = stepEvent("tool.dispatched", { callId, data: { tool: "synthetic_inspect", toolSource: "computer", inputBytes: 16, readOnly: true } })
  dispatches++
  if (name === "stalled-tool-call") {
    quiet("tool_call")
    return events
  }
  if (name === "stale-lease-abandoned") {
    stepEvent("step.attempt_abandoned", { causeSeq: stepStart, outcome: "abandoned" })
    attempt++
    stepStart = stepEvent("step.attempt_started")
    stepEvent("tool.unanswered", { callId, outcome: "abandoned" })
  } else {
    const large = name === "oversized-image-result"
    const result = stepEvent("tool.returned", { callId, causeSeq: dispatch, outcome: "ok", durationMs: 1000, data: {
      isError: false, outputChars: 32, imageCount: large ? 1 : 0, imageBytes: large ? 8_388_608 : 0, documentCount: 0, documentBytes: 0,
    } })
    const malformed = name === "tool-malformed-result"
    stepEvent("tool.result_recorded", { callId, causeSeq: result, outcome: malformed ? "error" : "ok", error: malformed ? cause("invalid_result") : null })
    if (malformed) {
      stepEvent("step.failed", { causeSeq: stepStart, outcome: "error", data: { phase: "result_record" }, error: cause("invalid_result") })
      endTask("failed")
      return events
    }
  }
  const prepare = () => stepEvent("transcript.prepared", { outcome: "ok", data: { messages: 2, largeBodies: name === "oversized-image-result" ? 1 : 0 } })
  prepare()
  if (name === "persistence-fault") {
    stepEvent("step.failed", { causeSeq: stepStart, outcome: "error", data: { phase: "commit" }, error: cause("commit_fault") })
    attempt++
    stepStart = stepEvent("step.attempt_started")
    stepEvent("tool.recovered", { callId, outcome: "ok", data: { isError: false } })
    prepare()
  }
  commits++
  stepEvent("step.committed", { causeSeq: stepStart, outcome: "ok", data: { messages: 2, waitMs: 0, stepsCommitted: commits, toolCallsTotal: dispatches, files, fileBytes } })
  const cleanup = stepEvent("cleanup.started")
  const fault = name === "cleanup-fault"
  stepEvent("cleanup.ended", { causeSeq: cleanup, outcome: fault ? "error" : "ok", error: fault ? cause("cleanup_fault") : null })
  if (fault) {
    stepEvent("step.failed", { causeSeq: stepStart, outcome: "error", data: { phase: "cleanup", errorCode: "runner_error" }, error: cause("cleanup_fault") })
    endTask("failed", "runner_error")
  } else {
    endTask("completed")
  }
  const admitted = emit(task, "delivery.report_admitted", { outcome: "ok", data: { reportChars: 12, files, fileBytes } })
  const reportStart = start(report)
  const failed = name === "finished-undelivered"
  const status = failed ? "failed" : "completed"
  const outcome = failed ? "error" : "ok"
  emit(report, "turn.ended", { causeSeq: reportStart, outcome, data: { status, stepsCommitted: 0, toolCallsTotal: 0, ...(failed ? { errorCode: "report_fault" } : {}) }, error: failed ? cause("report_fault") : null })
  emit(task, "delivery.report_ended", { causeSeq: admitted, outcome, data: { status } })
  return events
}

export function buildFixtureFiles(): Map<string, string> {
  const files = new Map<string, string>()
  for (const name of scenarioNames) {
    const rows = buildFixture(name)
    files.set(`${name}.jsonl`, rows.map(row => JSON.stringify(row)).join("\n") + "\n")
    files.set(`${name}.summary.json`, JSON.stringify(summarizeTrace(rows, { now: fixtureNow }), null, 2) + "\n")
    files.set(`${name}.trajectory.json`, JSON.stringify(buildTrajectories(rows), null, 2) + "\n")
  }
  return files
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const files = buildFixtureFiles()
  mkdirSync(fixtureDir, { recursive: true })
  for (const [name, content] of files) writeFileSync(join(fixtureDir, name), content)
}
