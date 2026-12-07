import type { TraceEvent } from "./events.js"
import { indexTrace, summarizeIndex, turnKey, type TraceSummaryOptions } from "./summary.js"
import { toolResult, type TrajectoryToolResult } from "./trajectory.js"

export function replayTrace(events: TraceEvent[], options: Partial<TraceSummaryOptions> = {}) {
  const index = indexTrace(events)
  const now = options.now ?? index.ordered.reduce((latest, e) => Math.max(latest, e.ingestedAt), 0)
  const summary = summarizeIndex(index, { now, stalledAfterMs: options.stalledAfterMs })
  const anomalies = new Set(summary.turns.flatMap(t => t.anomalies))
  const steps = new Set(index.ordered.filter(e => e.type === "step.attempt_started").map(e => `${turnKey(e)}/${e.step}`))
  return {
    summary, stepsReplayed: steps.size,
    checks: [
      { code: "ends_have_starts", ok: !anomalies.has("end_without_start") },
      { code: "attempts_increase", ok: !anomalies.has("attempt_not_increasing") },
      { code: "terminal_order", ok: !anomalies.has("event_after_terminal") },
      { code: "causes_resolve", ok: !anomalies.has("unknown_cause_seq") },
    ],
  }
}

export class ReplayExternalEffectError extends Error {
  readonly code = "external_effect_refused"
  constructor() {
    super("Replay requires an unambiguous recorded tool result.")
    this.name = "ReplayExternalEffectError"
  }
}

export function recordedTools(events: TraceEvent[]) {
  const owners = new Map<string, string>()
  const ambiguous = new Set<string>()
  const dispatches = new Map<string, TraceEvent>()
  const observed = new Map<string, TrajectoryToolResult>()
  const recorded = new Map<string, TrajectoryToolResult>()
  for (const e of indexTrace(events).ordered) {
    if (e.callId === null || e.step === null || !e.type.startsWith("tool.")) continue
    const owner = `${turnKey(e)}/${e.step}`
    if (owners.has(e.callId) && owners.get(e.callId) !== owner) ambiguous.add(e.callId)
    owners.set(e.callId, owner)
    const attemptKey = `${owner}/${e.callId}/${e.attempt}`
    if (e.type === "tool.dispatched") dispatches.set(attemptKey, e)
    const result = toolResult(e, dispatches.get(attemptKey))
    if (result) {
      observed.set(attemptKey, result)
      if (e.type === "tool.recovered" || e.type === "tool.unanswered") recorded.set(e.callId, result)
    }
    if (e.type === "tool.result_recorded" && e.outcome === "ok") {
      const saved = observed.get(attemptKey)
      if (saved) recorded.set(e.callId, saved)
    }
  }
  return {
    call(callId: string) {
      const result = recorded.get(callId)
      if (!result || ambiguous.has(callId)) throw new ReplayExternalEffectError()
      return { outcome: result.outcome, sizes: { ...result.sizes }, contentRef: { ...result.contentRef } }
    },
  }
}
