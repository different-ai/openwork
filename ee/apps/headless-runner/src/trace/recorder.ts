import type { ToolCall, ToolResult } from "../types.js"
import { describeThrowable, type TraceEventInput, type TraceEventType, type TraceOutcome, type TracePhase } from "./events.js"
import type { TraceJournal } from "./journal.js"
import type { ModelAttemptEvent, ModelAttemptObserver } from "./model-observer.js"

export type TurnRef = {
  sessionId: string
  messageId: string
  kind: "message" | "task" | "report"
  parentMessageId: string | null
}

export type ToolSource = "builtin" | "computer" | "desktop" | "mcp" | "task" | "unknown"

type Fields = Omit<TraceEventInput, "sessionId" | "messageId" | "kind" | "parentMessageId" | "type">

export const QUIET_AFTER_MS = 10 * 60_000
export const MAX_QUIET_REPORTS = 6

function unref<T>(timer: T): T {
  if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") timer.unref()
  return timer
}

const base64Bytes = (data: string) => Math.floor((data.length * 3) / 4)
const sumBytes = (parts: ReadonlyArray<{ data: string }> | undefined) => (parts ?? []).reduce((total, part) => total + base64Bytes(part.data), 0)

export function resultSizes(result: ToolResult) {
  return {
    isError: result.isError,
    outputChars: result.output.length,
    imageCount: result.images?.length ?? 0,
    imageBytes: sumBytes(result.images),
    documentCount: result.documents?.length ?? 0,
    documentBytes: sumBytes(result.documents),
  }
}

export class TurnTrace {
  phase: TracePhase = "setup"
  lastAt: number
  private step: number | null = null
  private attempt: number | null = null
  private attemptSeq: number | null = null
  private modelAttempts = 0
  private readonly openModel = new Map<object, { n: number; seq: number | null }>()
  private readonly openCalls = new Map<string, { seq: number | null; at: number }>()
  private quietReports = 0
  private watch: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly journal: TraceJournal,
    readonly ref: TurnRef,
    private readonly now: () => number,
    private readonly scoped: () => boolean,
    private readonly quietAfterMs: number = QUIET_AFTER_MS,
  ) {
    this.lastAt = now()
  }

  write(type: TraceEventType, fields: Fields = {}): number | null {
    try {
      const seq = this.journal.append({ ...this.ref, step: this.step, attempt: this.attempt, ...fields, type })
      this.lastAt = this.now()
      this.quietReports = 0
      return seq
    } catch {
      return null
    }
  }

  enter(phase: TracePhase) {
    this.phase = phase
  }

  cause(error: unknown) {
    let scoped = true
    try {
      scoped = this.scoped()
    } catch {
      scoped = true
    }
    return describeThrowable(error, { scoped })
  }

  attemptStarted(step: number, attempt: number, dueInMs: number, runnerVersion?: string) {
    this.step = step
    this.attempt = attempt
    this.modelAttempts = 0
    this.openModel.clear()
    this.openCalls.clear()
    this.phase = "setup"
    this.attemptSeq = this.write("step.attempt_started", { data: { dueInMs: Math.max(0, dueInMs), ...(runnerVersion ? { runnerVersion } : {}) } })
    this.startWatch()
  }

  modelObserver(): ModelAttemptObserver {
    return (event: ModelAttemptEvent) => {
      if (event.phase === "started") {
        this.modelAttempts += 1
        this.phase = "model_request"
        const seq = this.write("model.request_started", { modelAttempt: this.modelAttempts, at: event.at })
        this.openModel.set(event.key, { n: this.modelAttempts, seq })
        return
      }
      const open = this.openModel.get(event.key)
      const common = { modelAttempt: open?.n ?? null, causeSeq: open?.seq ?? null, at: event.at, durationMs: event.ms }
      if (event.phase === "opened") {
        this.write("model.response_opened", { ...common, outcome: "ok", data: { httpStatus: event.httpStatus, requestId: event.requestId } })
        return
      }
      this.openModel.delete(event.key)
      this.write("model.request_ended", {
        ...common,
        outcome: event.outcome,
        data: { httpStatus: event.httpStatus, requestId: event.requestId },
        error: event.outcome === "ok" || event.error === null || event.error === undefined ? null : this.cause(event.error),
      })
    }
  }

  toolDispatched(call: ToolCall, source: ToolSource, readOnly: boolean) {
    this.phase = "tool_call"
    let inputBytes = 0
    try {
      inputBytes = JSON.stringify(call.input).length
    } catch {
      inputBytes = 0
    }
    const at = this.now()
    const seq = this.write("tool.dispatched", { callId: call.id, at, data: { tool: call.name, toolSource: source, readOnly, inputBytes } })
    this.openCalls.set(call.id, { seq, at })
  }

  toolReturned(call: ToolCall, result: ToolResult, rejection?: { error: unknown }) {
    const open = this.openCalls.get(call.id)
    this.openCalls.delete(call.id)
    this.write("tool.returned", {
      callId: call.id,
      causeSeq: open?.seq ?? null,
      durationMs: open ? this.now() - open.at : null,
      outcome: result.isError ? "error" : "ok",
      data: { tool: call.name, ...resultSizes(result) },
      error: rejection ? this.cause(rejection.error) : null,
    })
  }

  toolThrew(call: ToolCall, error: unknown, outcome: TraceOutcome) {
    const open = this.openCalls.get(call.id)
    this.openCalls.delete(call.id)
    this.write("tool.threw", {
      callId: call.id,
      causeSeq: open?.seq ?? null,
      durationMs: open ? this.now() - open.at : null,
      outcome,
      data: { tool: call.name },
      error: this.cause(error),
    })
  }

  attemptSeqOf() {
    return this.attemptSeq
  }

  reportQuiet(held: boolean): boolean {
    if (this.quietReports >= MAX_QUIET_REPORTS) return false
    const now = this.now()
    const quietMs = now - this.lastAt
    if (quietMs < this.quietAfterMs * 2 ** this.quietReports) return false
    const reports = this.quietReports
    try {
      this.journal.append({ ...this.ref, step: this.step, attempt: this.attempt, type: "progress.none", causeSeq: this.attemptSeq, data: { phase: this.phase, quietMs, held } })
    } catch {
      return false
    }
    this.quietReports = reports + 1
    return true
  }

  private startWatch() {
    this.stopWatch()
    const tick = () => {
      this.reportQuiet(true)
      if (this.quietReports >= MAX_QUIET_REPORTS) return
      const dueIn = this.lastAt + this.quietAfterMs * 2 ** this.quietReports - this.now()
      this.watch = unref(setTimeout(tick, Math.max(Math.min(1_000, this.quietAfterMs), dueIn)))
    }
    this.watch = unref(setTimeout(tick, this.quietAfterMs))
  }

  stopWatch() {
    clearTimeout(this.watch)
    this.watch = undefined
  }
}
