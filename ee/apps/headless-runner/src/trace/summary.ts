import type { TraceData, TraceEvent, TraceEventType, TracePhase } from "./events.js"

export type TraceSummaryOptions = { now: number, stalledAfterMs?: number }
export type TurnState = "queued" | "running" | "stalled" | "abandoned" | "ended"
export type Classification = "live" | "stalled" | "failed" | "finished_undelivered" | "delivered" | "cancelled" | "abandoned" | "queued"
export type Delivery = {
  state: "not_applicable" | "pending" | "admitted" | "delivered" | "failed" | "skipped"
  reportMessageId: string | null
  at: number | null
  reason: string | null
}
export type Terminal = { status: NonNullable<TraceData["status"]> | null, errorCode: string | null, at: number, recorded: boolean }
export type LastBoundary = Pick<TraceEvent, "type" | "step" | "attempt" | "callId" | "at" | "seq">
export type OpenBoundary = Pick<TraceEvent, "step" | "attempt" | "modelAttempt" | "callId"> & {
  kind: "model_request" | "tool_call" | "cleanup" | "step_attempt"
  since: number
  tool: string | null
  responseOpened?: boolean
}

function newCounts() {
  return {
    modelRequests: { started: 0, ok: 0, error: 0, timeout: 0, cancelled: 0, open: 0 },
    toolCalls: { dispatched: 0, returnedOk: 0, returnedError: 0, threw: 0, recovered: 0, unanswered: 0, open: 0 },
    steps: { attempted: 0, committed: 0, failed: 0, attemptsAbandoned: 0 },
  }
}
export type TurnSummary = Pick<TraceEvent, "sessionId" | "messageId" | "kind" | "parentMessageId"> & {
  state: TurnState
  classification: Classification | null
  explanation: string | null
  terminal: Terminal | null
  lastBoundary: LastBoundary | null
  openBoundary: OpenBoundary | null
  counts: ReturnType<typeof newCounts>
  progress: {
    rawToolCalls: number
    verified: { stepsCommitted: number; toolResultsOk: number; lastCommittedAt: number | null }
    durableOutputs: { known: boolean; files: number | null; fileBytes: number | null }
  }
  delivery: Delivery
  noProgress: { phase: TracePhase | null; quietMs: number | null; at: number } | null
  truncated: boolean
  anomalies: string[]
}
export type TraceSummary = { turns: TurnSummary[] }

export const turnKey = (event: Pick<TraceEvent, "sessionId" | "messageId">) => `${event.sessionId}/${event.messageId}`
const seqKey = (sessionId: string, seq: number) => `${sessionId}/${seq}`

export function indexTrace(events: TraceEvent[]) {
  const unique = new Map<string, TraceEvent>()
  const anomalies = new Map<string, Set<string>>()
  const highest = new Map<string, number>()
  function note(event: TraceEvent, code: string) {
    const key = turnKey(event)
    const codes = anomalies.get(key) ?? new Set<string>()
    codes.add(code)
    anomalies.set(key, codes)
  }
  for (const e of events) {
    if (!supportedEvents.has(e.type)) continue
    const key = seqKey(e.sessionId, e.seq)
    const previous = unique.get(key)
    if (previous) {
      note(previous, "duplicate_seq")
      continue
    }
    unique.set(key, e)
    if (e.seq < (highest.get(e.sessionId) ?? 0)) note(e, "out_of_order_seq")
    else highest.set(e.sessionId, e.seq)
  }
  const ordered = [...unique.values()].sort((a, b) => a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : a.seq - b.seq)
  const turns = new Map<string, TraceEvent[]>()
  for (const e of ordered) {
    const key = turnKey(e)
    const group = turns.get(key) ?? []
    group.push(e)
    turns.set(key, group)
    if (e.causeSeq !== null && (!unique.has(seqKey(e.sessionId, e.causeSeq)) || e.causeSeq >= e.seq)) note(e, "unknown_cause_seq")
  }
  return { ordered, turns, anomalies }
}

const successfulClosures: ReadonlySet<TraceEventType> = new Set([
  "turn.ended", "step.answer_saved", "step.committed", "model.request_ended", "model.answer_received", "tool.returned",
  "tool.recovered", "tool.result_recorded", "transcript.prepared", "cleanup.ended", "delivery.report_admitted", "delivery.report_ended",
])
const supportedEvents: ReadonlySet<TraceEventType> = new Set([
  ...successfulClosures, "turn.admitted", "turn.started", "turn.end_unrecorded", "step.attempt_started", "step.attempt_abandoned",
  "step.failed", "model.request_started", "model.response_opened", "tool.dispatched", "tool.threw", "tool.unanswered", "cleanup.started",
  "delivery.report_skipped", "progress.none", "trace.truncated",
])
const boundaryLabel = { model_request: "model request", tool_call: "tool call", cleanup: "cleanup", step_attempt: "step attempt" }

function classify(turn: TurnSummary): [Classification, string] {
  if (turn.terminal && !turn.terminal.recorded) return ["abandoned", "The runner gave the turn up, but its ending could not be written; the stored status is unchanged."]
  if (turn.terminal?.status === "aborted") return ["cancelled", "The task was cancelled."]
  if (turn.terminal?.status === "failed") return ["failed", "The task ended with a failure."]
  if (turn.state === "ended") {
    if (turn.delivery.state === "delivered") return ["delivered", "The task ended and its report was delivered."]
    return ["finished_undelivered", "The task ended without a confirmed report delivery."]
  }
  if (turn.state === "queued") return ["queued", "The task is waiting to run."]
  if (turn.state === "abandoned") return ["abandoned", "The attempt was abandoned without a recorded retry."]
  if (turn.state === "stalled") {
    if (turn.openBoundary?.kind === "model_request") return ["stalled", turn.openBoundary.responseOpened
      ? "The model request received headers, but no stream end was observed."
      : "The model request started, but no response headers were observed."]
    return ["stalled", turn.openBoundary ? `No progress observed; waiting for the ${boundaryLabel[turn.openBoundary.kind]} to finish.` : "No progress observed; no open boundary is recorded."]
  }
  return ["live", "The task is running."]
}

function summarizeTurn(events: TraceEvent[], options: TraceSummaryOptions, initialAnomalies?: Set<string>): TurnSummary {
  const { sessionId, messageId, kind, parentMessageId } = events[0]
  const anomalies = new Set(initialAnomalies)
  const counts = newCounts()
  const { steps, modelRequests, toolCalls } = counts
  const delivery: Delivery = { state: kind === "task" ? "pending" : "not_applicable", reportMessageId: null, at: null, reason: null }
  const turn: TurnSummary = {
    sessionId, messageId, kind, parentMessageId, state: "running", classification: null, explanation: null,
    terminal: null, lastBoundary: null, openBoundary: null, counts,
    progress: { rawToolCalls: 0, verified: { stepsCommitted: 0, toolResultsOk: 0, lastCommittedAt: null }, durableOutputs: { known: false, files: null, fileBytes: null } },
    delivery, noProgress: null, truncated: false, anomalies: [],
  }
  const { verified } = turn.progress
  const open = new Map<number, OpenBoundary>()
  const attempts = new Map<number | null, number>()
  const returned = new Map<string, boolean>()
  const verifiedCalls = new Set<string>()
  let lastAt = 0
  let started = false
  let reportAdmitted = false
  let abandoned = false
  for (const e of events) {
    const { seq, type, at, step, attempt, modelAttempt, callId, outcome, data } = e
    const call = `${step}/${callId}`
    if (at < lastAt) anomalies.add("out_of_order_time")
    lastAt = Math.max(at, lastAt)
    if (turn.terminal?.recorded && turn.terminal.status !== "interrupted" && !type.startsWith("delivery.") && type !== "step.attempt_abandoned") anomalies.add("event_after_terminal")
    if (e === events[0] && type !== "turn.admitted") anomalies.add("missing_admission")
    if (successfulClosures.has(type) && (outcome === "ok" || (outcome === null && (type === "step.answer_saved" || type === "delivery.report_admitted")))) {
      turn.lastBoundary = { type, step, attempt, callId, at, seq }
    }
    function begin(kind: OpenBoundary["kind"]) {
      open.set(seq, { kind, since: at, step, attempt, modelAttempt, callId, tool: data.tool ?? null, ...(kind === "model_request" ? { responseOpened: false } : {}) })
    }
    function close(kind: OpenBoundary["kind"], expected = true) {
      for (const [start, b] of open) {
        if (b.kind !== kind || b.step !== step || b.attempt !== attempt) continue
        if (kind === "tool_call" && b.callId !== callId || kind === "model_request" && b.modelAttempt !== modelAttempt) continue
        if (e.causeSeq !== null && e.causeSeq !== start) continue
        open.delete(start)
        return
      }
      if (expected) anomalies.add("end_without_start")
    }
    if (type === "step.committed" || type === "delivery.report_admitted") {
      turn.progress.durableOutputs = { known: data.files !== undefined && data.fileBytes !== undefined, files: data.files ?? null, fileBytes: data.fileBytes ?? null }
    }
    switch (type) {
      case "turn.admitted":
        if (!turn.terminal) turn.state = "queued"
        break
      case "turn.started":
        started = true
        if (!turn.terminal || turn.terminal.status === "interrupted") turn.state = "running"
        if (turn.terminal?.status === "interrupted") turn.terminal = null
        break
      case "turn.ended":
      case "turn.end_unrecorded":
        if (!started) anomalies.add("end_without_start")
        if (type === "turn.end_unrecorded" ? !e.error : data.status === "failed" && !data.errorCode && !e.error && steps.failed === 0) anomalies.add("missing_terminal_cause")
        turn.terminal = { status: data.status ?? null, errorCode: data.errorCode ?? e.error?.code ?? null, at, recorded: type === "turn.ended" }
        verified.stepsCommitted = Math.max(verified.stepsCommitted, data.stepsCommitted ?? 0)
        turn.state = type === "turn.end_unrecorded" ? "abandoned" : data.status === "interrupted" ? "queued" : "ended"
        if (type === "turn.ended") open.clear()
        started = false
        break
      case "step.attempt_started":
        steps.attempted++
        abandoned = false
        if (turn.terminal?.status === "interrupted") turn.terminal = null
        if (attempt === null || attempt <= (attempts.get(step) ?? 0)) anomalies.add("attempt_not_increasing")
        if (attempt !== null) attempts.set(step, Math.max(attempt, attempts.get(step) ?? 0))
        begin("step_attempt")
        break
      case "step.attempt_abandoned":
        steps.attemptsAbandoned++
        close("step_attempt")
        abandoned = (attempts.get(step) ?? 0) <= (attempt ?? 0)
        for (const [start, b] of open) if (b.step === step && b.attempt === attempt) open.delete(start)
        break
      case "step.committed":
        close("step_attempt")
        steps.committed++
        verified.stepsCommitted = Math.max(verified.stepsCommitted, steps.committed, data.stepsCommitted ?? 0)
        verified.lastCommittedAt = at
        break
      case "step.failed":
        close("step_attempt", false)
        for (const [start, b] of open) if (b.step === step && b.attempt === attempt) open.delete(start)
        steps.failed++
        break
      case "model.request_started":
        begin("model_request")
        modelRequests.started++
        break
      case "model.response_opened": {
        const request = e.causeSeq === null ? undefined : open.get(e.causeSeq)
        if (request?.kind === "model_request" && request.step === step && request.attempt === attempt && request.modelAttempt === modelAttempt) request.responseOpened = true
        else anomalies.add("end_without_start")
        break
      }
      case "model.request_ended":
        close("model_request")
        if (outcome && outcome !== "abandoned") modelRequests[outcome]++
        break
      case "tool.dispatched":
        begin("tool_call")
        toolCalls.dispatched++
        break
      case "tool.returned":
        close("tool_call")
        returned.set(call, outcome === "ok" && data.isError !== true)
        if (returned.get(call)) toolCalls.returnedOk++
        else toolCalls.returnedError++
        break
      case "tool.threw":
        close("tool_call")
        returned.set(call, false)
        toolCalls.threw++
        break
      case "tool.recovered":
        if (callId !== null && data.isError === false && outcome === "ok") verifiedCalls.add(call)
        toolCalls.recovered++
        break
      case "tool.unanswered":
        returned.set(call, false)
        toolCalls.unanswered++
        break
      case "tool.result_recorded":
        if (callId !== null && outcome === "ok" && returned.get(call) === true) verifiedCalls.add(call)
        break
      case "cleanup.started":
        begin("cleanup")
        break
      case "cleanup.ended":
        close("cleanup")
        break
      case "progress.none":
        turn.noProgress = { phase: data.phase ?? null, quietMs: data.quietMs ?? null, at }
        break
      case "trace.truncated":
        turn.truncated = true
        break
      case "delivery.report_admitted":
      case "delivery.report_ended":
      case "delivery.report_skipped":
        if (kind !== "task") break
        if (type === "delivery.report_ended" && !reportAdmitted) anomalies.add("end_without_start")
        if (type === "delivery.report_admitted") reportAdmitted = true
        delivery.state = type === "delivery.report_skipped" ? "skipped" : type === "delivery.report_admitted" ? "admitted" : outcome === "ok" && data.status === "completed" ? "delivered" : "failed"
        delivery.reportMessageId = reportAdmitted || type === "delivery.report_ended" ? `${messageId}.r` : null
        delivery.at = at
        delivery.reason = data.reason ?? data.errorCode ?? null
        break
    }
    if (!turn.terminal && type !== "turn.admitted" && !type.startsWith("delivery.")) turn.state = "running"
  }
  const remaining = [...open.values()]
  modelRequests.open = remaining.filter(b => b.kind === "model_request").length
  toolCalls.open = remaining.filter(b => b.kind === "tool_call").length
  const nested = new Set(remaining.filter(b => b.kind !== "step_attempt").map(b => `${b.step}/${b.attempt}`))
  turn.openBoundary = remaining.find(b => b.kind !== "step_attempt" || !nested.has(`${b.step}/${b.attempt}`)) ?? null
  if (turn.state === "ended" && turn.openBoundary) anomalies.add("open_at_terminal")
  if (turn.state === "running") {
    if (abandoned) turn.state = "abandoned"
    else if (turn.noProgress || options.now - lastAt > (options.stalledAfterMs ?? 600_000)) turn.state = "stalled"
  }
  turn.progress.rawToolCalls = toolCalls.dispatched
  verified.toolResultsOk = verifiedCalls.size
  if (kind === "task") [turn.classification, turn.explanation] = classify(turn)
  turn.anomalies = [...anomalies].sort()
  return turn
}

export function summarizeIndex(index: ReturnType<typeof indexTrace>, options: TraceSummaryOptions): TraceSummary {
  return { turns: [...index.turns].map(([key, events]) => summarizeTurn(events, options, index.anomalies.get(key))) }
}

export function summarizeTrace(events: TraceEvent[], options: TraceSummaryOptions): TraceSummary {
  return summarizeIndex(indexTrace(events), options)
}

export function renderSummary(summary: TraceSummary): string {
  return summary.turns.map(t => {
    const { verified, rawToolCalls, durableOutputs } = t.progress
    const last = t.lastBoundary ? `${t.lastBoundary.type} (#${t.lastBoundary.seq})` : "none observed"
    const open = t.openBoundary ? `${boundaryLabel[t.openBoundary.kind]} since ${t.openBoundary.since}` : "none observed"
    return [
      `${t.kind} ${t.sessionId}/${t.messageId}: ${t.classification ?? t.state}${t.explanation ? ` — ${t.explanation}` : ""}`,
      `  Last success: ${last}. Open: ${open}.`,
      `  Activity: ${rawToolCalls} dispatches. Verified: ${verified.stepsCommitted} committed steps, ${verified.toolResultsOk} successful recorded results.`,
      `  Durable outputs: ${durableOutputs.known ? `${durableOutputs.files} files, ${durableOutputs.fileBytes} bytes` : "unknown"}. Delivery: ${t.delivery.state}.`,
      ...(t.terminal ? [`  Terminal: ${t.terminal.status ?? "unknown"}${t.terminal.recorded ? "" : " (unrecorded)"}${t.terminal.errorCode ? `, ${t.terminal.errorCode}` : ""}.`] : []),
      ...(t.noProgress ? [`  Quiet: ${t.noProgress.quietMs ?? "unknown"} ms in ${t.noProgress.phase ?? "unknown phase"}.`] : []),
      ...(t.truncated ? ["  Trace truncated."] : []),
      ...(t.anomalies.length ? [`  Anomalies: ${t.anomalies.join(", ")}.`] : []),
    ].join("\n")
  }).join("\n\n") || "No trace events."
}
