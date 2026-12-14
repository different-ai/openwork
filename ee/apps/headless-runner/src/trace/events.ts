import { z } from "zod"

export const TRACE_SCHEMA_VERSION = 1

export const TRACE_EVENT_TYPES = [
  "turn.admitted",
  "turn.started",
  "turn.ended",
  "turn.end_unrecorded",
  "step.attempt_started",
  "step.attempt_abandoned",
  "step.answer_saved",
  "step.committed",
  "step.failed",
  "model.request_started",
  "model.response_opened",
  "model.request_ended",
  "model.answer_received",
  "tool.dispatched",
  "tool.returned",
  "tool.threw",
  "tool.recovered",
  "tool.unanswered",
  "tool.result_recorded",
  "transcript.prepared",
  "cleanup.started",
  "cleanup.ended",
  "delivery.report_admitted",
  "delivery.report_skipped",
  "delivery.report_ended",
  "progress.none",
  "trace.truncated",
] as const
export const traceEventTypeSchema = z.enum(TRACE_EVENT_TYPES)
export type TraceEventType = z.infer<typeof traceEventTypeSchema>

export const TRACE_OUTCOMES = ["ok", "error", "cancelled", "timeout", "abandoned"] as const
export const traceOutcomeSchema = z.enum(TRACE_OUTCOMES)
export type TraceOutcome = z.infer<typeof traceOutcomeSchema>

export const TRACE_PHASES = [
  "setup",
  "model_request",
  "answer_save",
  "tool_call",
  "result_record",
  "transcript_prepare",
  "commit",
  "cleanup",
] as const
export const tracePhaseSchema = z.enum(TRACE_PHASES)
export type TracePhase = z.infer<typeof tracePhaseSchema>

const CODE = /^[A-Za-z0-9_.:-]{1,120}$/
const NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/
const TOOL = /^[A-Za-z0-9_.:/-]{1,128}$/
const IDENT = /^[A-Za-z0-9_.:-]{1,160}$/
const MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:/@+-]{0,127}$/
const MAX_FRAMES = 12
const MAX_CAUSES = 2

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const code = z.string().regex(CODE)

export const traceDataSchema = z
  .object({
    execution: z.enum(["steps", "turn"]),
    status: z.enum(["queued", "running", "completed", "failed", "interrupted", "aborted"]),
    errorCode: code,
    reason: code,
    phase: tracePhaseSchema,
    tool: z.string().regex(TOOL),
    toolSource: z.enum(["builtin", "computer", "desktop", "mcp", "task", "unknown"]),
    readOnly: z.boolean(),
    isError: z.boolean(),
    inputBytes: count,
    outputChars: count,
    imageCount: count,
    imageBytes: count,
    documentCount: count,
    documentBytes: count,
    largeBodies: count,
    messages: count,
    toolCalls: count,
    textChars: count,
    cutOff: z.boolean(),
    inputTokens: count,
    cachedInputTokens: count,
    outputTokens: count,
    model: z.string().regex(MODEL),
    httpStatus: z.number().int().min(100).max(599),
    requestId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
    retryable: z.boolean(),
    stepsCommitted: count,
    toolCallsTotal: count,
    dueInMs: count,
    waitMs: count,
    quietMs: count,
    files: count,
    fileBytes: count,
    reportChars: count,
    dropped: count,
    held: z.boolean(),
    runnerVersion: z.string().regex(CODE),
  })
  .partial()
  .strict()
export type TraceData = z.infer<typeof traceDataSchema>

export function traceData(input: Record<string, unknown> | undefined): TraceData {
  if (!input) return {}
  const kept: Record<string, unknown> = {}
  for (const [key, schema] of Object.entries(traceDataSchema.shape)) {
    const value = input[key]
    if (value === undefined || value === null) continue
    if (schema.safeParse(value).success) kept[key] = value
  }
  const parsed = traceDataSchema.safeParse(kept)
  return parsed.success ? parsed.data : {}
}

export type TraceCause = {
  kind: "error" | "non_error"
  name: string | null
  code: string | null
  message: string | null
  messageChars: number
  valueType: string
  frames: string[]
  cause: TraceCause | null
}

export const traceCauseSchema: z.ZodType<TraceCause> = z.lazy(() =>
  z
    .object({
      kind: z.enum(["error", "non_error"]),
      name: z.string().regex(NAME).nullable(),
      code: code.nullable(),
      message: code.nullable(),
      messageChars: count,
      valueType: z.string().regex(NAME),
      frames: z.array(z.string().max(200)).max(MAX_FRAMES),
      cause: traceCauseSchema.nullable(),
    })
    .strict(),
)

const safeName = (value: unknown) => (typeof value === "string" && NAME.test(value) ? value : null)
const safeCode = (value: unknown) => (typeof value === "string" && CODE.test(value) ? value : null)

function frameOf(line: string): string | null {
  const text = line.trim().replace(/^at\s+/, "")
  const location = /\(?([^()\s]+?):(\d+)(?::\d+)?\)?$/.exec(text)
  if (!location) return null
  const file = (location[1] ?? "").split(/[\\/]/).at(-1) ?? ""
  if (!/^[A-Za-z0-9_.@-]{1,80}$/.test(file)) return null
  const fn = text.slice(0, location.index).trim().replace(/^async\s+/, "")
  const named = /^[A-Za-z0-9_$.<># ]{1,80}$/.test(fn) ? `${fn} ` : ""
  return `${named}${file}:${location[2]}`
}

function typeOf(value: unknown): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  return typeof value
}

export function describeThrowable(value: unknown, options: { scoped?: boolean } = {}, depth = 0): TraceCause {
  try {
    if (value instanceof Error) {
      const message = typeof value.message === "string" ? value.message : ""
      if (options.scoped) {
        return { kind: "error", name: null, code: null, message: null, messageChars: message.length, valueType: "object", frames: [], cause: null }
      }
      const frames = (typeof value.stack === "string" ? value.stack : "")
        .split("\n")
        .filter((line) => /^\s+at /.test(line))
        .map(frameOf)
        .filter((frame): frame is string => frame !== null)
        .slice(0, MAX_FRAMES)
      const nested = "cause" in value && value.cause !== undefined && depth < MAX_CAUSES ? describeThrowable(value.cause, options, depth + 1) : null
      return {
        kind: "error",
        name: safeName(value.name) ?? "Error",
        code: safeCode("code" in value ? value.code : undefined),
        message: safeCode(message),
        messageChars: message.length,
        valueType: "object",
        frames,
        cause: nested,
      }
    }
    const valueType = typeOf(value)
    if (options.scoped) return { kind: "non_error", name: null, code: null, message: null, messageChars: 0, valueType, frames: [], cause: null }
    if (typeof value === "string") {
      return { kind: "non_error", name: null, code: null, message: safeCode(value), messageChars: value.length, valueType, frames: [], cause: null }
    }
    if (typeof value === "object" && value !== null) {
      const message = "message" in value && typeof value.message === "string" ? value.message : ""
      return {
        kind: "non_error",
        name: safeName(Object.getPrototypeOf(value)?.constructor?.name),
        code: safeCode("code" in value ? value.code : undefined),
        message: safeCode(message),
        messageChars: message.length,
        valueType,
        frames: [],
        cause: null,
      }
    }
    return { kind: "non_error", name: null, code: null, message: null, messageChars: 0, valueType, frames: [], cause: null }
  } catch {
    return { kind: "non_error", name: null, code: "undescribable", message: null, messageChars: 0, valueType: "unknown", frames: [], cause: null }
  }
}

export const traceEventSchema = z
  .object({
    v: z.literal(TRACE_SCHEMA_VERSION),
    seq: z.number().int().positive(),
    sessionId: z.string().regex(IDENT),
    messageId: z.string().regex(IDENT),
    kind: z.enum(["message", "task", "report"]),
    parentMessageId: z.string().regex(IDENT).nullable(),
    type: traceEventTypeSchema,
    outcome: traceOutcomeSchema.nullable(),
    step: count.nullable(),
    attempt: count.nullable(),
    modelAttempt: count.nullable(),
    callId: z.string().regex(IDENT).nullable(),
    causeSeq: z.number().int().positive().nullable(),
    at: count,
    ingestedAt: count,
    durationMs: count.nullable(),
    data: traceDataSchema,
    error: traceCauseSchema.nullable(),
  })
  .strict()
export type TraceEvent = z.infer<typeof traceEventSchema>

export type TraceEventInput = {
  sessionId: string
  messageId: string
  kind: TraceEvent["kind"]
  parentMessageId?: string | null
  type: TraceEventType
  outcome?: TraceOutcome | null
  step?: number | null
  attempt?: number | null
  modelAttempt?: number | null
  callId?: string | null
  causeSeq?: number | null
  at?: number
  durationMs?: number | null
  data?: Record<string, unknown>
  error?: TraceCause | null
}

const identOrNull = (value: string | null | undefined) => (typeof value === "string" && IDENT.test(value) ? value : null)
const countOrNull = (value: number | null | undefined) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null)

export function normalizeTraceInput(input: TraceEventInput, now: number) {
  return {
    sessionId: input.sessionId,
    messageId: input.messageId,
    kind: input.kind,
    parentMessageId: identOrNull(input.parentMessageId),
    type: input.type,
    outcome: input.outcome ?? null,
    step: countOrNull(input.step),
    attempt: countOrNull(input.attempt),
    modelAttempt: countOrNull(input.modelAttempt),
    callId: identOrNull(input.callId),
    causeSeq: typeof input.causeSeq === "number" && Number.isInteger(input.causeSeq) && input.causeSeq > 0 ? input.causeSeq : null,
    at: countOrNull(Math.round(input.at ?? now)) ?? now,
    ingestedAt: now,
    durationMs: countOrNull(input.durationMs === null || input.durationMs === undefined ? null : Math.max(0, Math.round(input.durationMs))),
    data: traceData(input.data),
    error: input.error ?? null,
  }
}
