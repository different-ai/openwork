import { z } from "zod"
import { TRACE_SCHEMA_VERSION, traceDataSchema, traceEventSchema, traceOutcomeSchema, type TraceEvent } from "./events.js"
import { indexTrace, summarizeIndex, turnKey, type TurnSummary } from "./summary.js"

const count = z.number().int().nonnegative()
const id = traceEventSchema.shape.messageId
const code = z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/)
const episodeIdSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}\/[A-Za-z0-9_.:-]{1,160}$/)
const data = traceDataSchema.shape
export const contentRefSchema = z.strictObject({
  store: z.literal("session_transcript"), sessionId: id, messageId: id,
  step: count, callId: id.nullable(), access: z.literal("restricted"),
})
export type ContentRef = z.infer<typeof contentRefSchema>

export const feedbackEntrySchema = z.strictObject({
  source: code, sourceVersion: code, kind: code, value: z.union([z.number(), z.boolean(), code]),
  at: count, appliesTo: episodeIdSchema,
})
export type FeedbackEntry = z.infer<typeof feedbackEntrySchema>
const sizesSchema = z.strictObject({
  inputBytes: count.nullable(), outputChars: count.nullable(), imageCount: count.nullable(), imageBytes: count.nullable(),
  documentCount: count.nullable(), documentBytes: count.nullable(),
})
const resultSchema = z.strictObject({
  callId: id, tool: data.tool.unwrap().nullable(), toolSource: data.toolSource.unwrap().nullable(),
  outcome: traceOutcomeSchema.nullable(), isError: z.boolean().nullable(), sizes: sizesSchema,
  durationMs: count.nullable(), contentRef: contentRefSchema,
})
export type TrajectoryToolResult = z.infer<typeof resultSchema>
const actionSchema = z.strictObject({
  kind: z.literal("model_answer"), toolCalls: count.nullable(), textChars: count.nullable(), model: data.model.unwrap().nullable(),
  usage: z.strictObject({ inputTokens: count.nullable(), cachedInputTokens: count.nullable(), outputTokens: count.nullable() }),
  contentRef: contentRefSchema,
})
const attemptSchema = z.strictObject({
  attempt: count, observation: z.strictObject({ ref: contentRefSchema }), action: actionSchema.nullable(),
  toolResults: z.array(resultSchema), outcome: traceOutcomeSchema.nullable(),
})
const turnSchema = z.strictObject({
  messageId: id, parentMessageId: id.nullable(), kind: traceEventSchema.shape.kind,
  steps: z.array(z.strictObject({ step: count, attempts: z.array(attemptSchema) })),
  terminal: z.strictObject({ status: data.status.unwrap().nullable(), errorCode: code.nullable(), outcome: traceOutcomeSchema.nullable() }).nullable(),
  delivery: z.strictObject({
    state: z.enum(["not_applicable", "pending", "admitted", "delivered", "failed", "skipped"]),
    reportMessageId: z.string().max(162).nullable(), at: count.nullable(), reason: code.nullable(),
  }),
})
export const trajectorySchema = z.strictObject({
  schema: z.literal("openwork.headless.trajectory"), version: z.literal(1),
  provenance: z.strictObject({
    traceSchemaVersion: z.literal(TRACE_SCHEMA_VERSION), builtFrom: z.literal("trace_events"), runnerVersion: code.nullable(),
    generatedBy: z.literal("headless-runner.trajectory.v1"), eventCount: count, firstSeq: count, lastSeq: count,
    truncated: z.boolean(), anomalies: z.array(code),
  }),
  episode: z.strictObject({ episodeId: episodeIdSchema, sessionId: id, rootMessageId: id }),
  turns: z.array(turnSchema),
  policy: z.strictObject({
    model: data.model.unwrap().nullable(), modelSource: z.enum(["answered", "unknown"]), runnerVersion: code.nullable(),
    config: z.strictObject({ execution: data.execution }),
  }),
  feedback: z.array(feedbackEntrySchema), reward: z.number().nullable(),
})
export type Trajectory = z.infer<typeof trajectorySchema>
type Attempt = z.infer<typeof attemptSchema>

function contentRef(e: TraceEvent, step: number, callId: string | null): ContentRef {
  return { store: "session_transcript", sessionId: e.sessionId, messageId: e.messageId, step, callId, access: "restricted" }
}

export function toolResult(e: TraceEvent, dispatch?: TraceEvent): TrajectoryToolResult | null {
  if (e.callId === null || e.step === null) return null
  if (e.type !== "tool.returned" && e.type !== "tool.threw" && e.type !== "tool.recovered" && e.type !== "tool.unanswered") return null
  const d = e.data
  return {
    callId: e.callId, tool: d.tool ?? dispatch?.data.tool ?? null, toolSource: d.toolSource ?? dispatch?.data.toolSource ?? null,
    outcome: e.outcome, isError: d.isError ?? (e.type === "tool.threw" || e.type === "tool.unanswered" ? true : null),
    sizes: {
      inputBytes: dispatch?.data.inputBytes ?? null, outputChars: d.outputChars ?? null,
      imageCount: d.imageCount ?? null, imageBytes: d.imageBytes ?? null,
      documentCount: d.documentCount ?? null, documentBytes: d.documentBytes ?? null,
    },
    durationMs: e.durationMs, contentRef: contentRef(e, e.step, e.callId),
  }
}

function trajectoryTurn(events: TraceEvent[], summary: TurnSummary): z.infer<typeof turnSchema> {
  const steps = new Map<number, Map<number, Attempt>>()
  const dispatches = new Map<string, TraceEvent>()
  let terminalOutcome: TraceEvent["outcome"] = null
  for (const e of events) {
    if (e.type === "turn.ended" || e.type === "turn.end_unrecorded") terminalOutcome = e.outcome
    if (e.step === null || e.attempt === null) continue
    const attempts = steps.get(e.step) ?? new Map<number, Attempt>()
    steps.set(e.step, attempts)
    let a = attempts.get(e.attempt)
    if (!a) {
      a = { attempt: e.attempt, observation: { ref: contentRef(e, e.step, null) }, action: null, toolResults: [], outcome: null }
      attempts.set(e.attempt, a)
    }
    const { inputTokens, cachedInputTokens, outputTokens, toolCalls, textChars, model } = e.data
    if (e.type === "model.answer_received") {
      a.action = {
        kind: "model_answer", toolCalls: toolCalls ?? null, textChars: textChars ?? null, model: model ?? null,
        usage: { inputTokens: inputTokens ?? null, cachedInputTokens: cachedInputTokens ?? null, outputTokens: outputTokens ?? null },
        contentRef: contentRef(e, e.step, null),
      }
    }
    if (e.callId !== null) {
      const key = `${e.step}/${e.callId}`
      if (e.type === "tool.dispatched") dispatches.set(key, e)
      const result = toolResult(e, dispatches.get(key))
      if (result) a.toolResults.push(result)
    }
    if (e.type === "step.committed" || e.type === "step.failed" || e.type === "step.attempt_abandoned") a.outcome = e.outcome
  }
  return {
    messageId: summary.messageId, kind: summary.kind, parentMessageId: summary.parentMessageId,
    steps: [...steps].sort(([a], [b]) => a - b).map(([step, attempts]) => ({ step, attempts: [...attempts.values()].sort((a, b) => a.attempt - b.attempt) })),
    terminal: summary.terminal ? { status: summary.terminal.status, errorCode: summary.terminal.errorCode, outcome: terminalOutcome } : null,
    delivery: summary.delivery,
  }
}

function rootOf(e: TraceEvent, groups: Map<string, TraceEvent[]>) {
  let current = e.messageId
  const seen = new Set<string>()
  while (!seen.has(current)) {
    seen.add(current)
    const row = groups.get(`${e.sessionId}/${current}`)?.[0]
    if (row?.kind === "message") return { root: current, anomaly: null }
    const parent = row?.parentMessageId ?? current.replace(/(?:\.r|\.t\d+)$/, "")
    if (!parent || parent === current) return { root: current, anomaly: row?.parentMessageId === current ? "parent_cycle" : row ? null : "missing_parent" }
    current = parent
  }
  return { root: [...seen].slice([...seen].indexOf(current)).sort()[0], anomaly: "parent_cycle" }
}

export function buildTrajectories(events: TraceEvent[], options: { feedback?: FeedbackEntry[] } = {}): Trajectory[] {
  const index = indexTrace(events)
  const summaries = summarizeIndex(index, { now: 0 }).turns
  const episodes = new Map<string, { root: string; groups: TraceEvent[][]; turns: Trajectory["turns"]; anomalies: Set<string>; truncated: boolean }>()
  for (const summary of summaries) {
    const group = index.turns.get(turnKey(summary))
    if (!group) continue
    const { root, anomaly } = rootOf(group[0], index.turns)
    const key = `${summary.sessionId}/${root}`
    const ep = episodes.get(key) ?? { root, groups: [], turns: [], anomalies: new Set<string>(), truncated: false }
    ep.groups.push(group)
    ep.turns.push(trajectoryTurn(group, summary))
    ep.truncated ||= summary.truncated
    if (anomaly) ep.anomalies.add(anomaly)
    for (const code of summary.anomalies) ep.anomalies.add(code)
    episodes.set(key, ep)
  }
  const entries = z.array(feedbackEntrySchema).parse(options.feedback ?? [])
  return [...episodes].map(([episodeId, ep]) => {
    const rows = ep.groups.flat().sort((a, b) => a.seq - b.seq)
    const runnerVersion = rows.findLast(e => e.data.runnerVersion)?.data.runnerVersion ?? null
    const model = rows.findLast(e => e.type === "model.answer_received")?.data.model ?? null
    const execution = rows.find(e => e.type === "turn.admitted" && e.messageId === ep.root)?.data.execution
    const feedback = entries.filter(entry => entry.appliesTo === episodeId).sort((a, b) => a.at - b.at)
    const reward = feedback.findLast(entry => entry.kind === "reward" && typeof entry.value === "number")?.value
    return {
      schema: "openwork.headless.trajectory", version: 1,
      provenance: {
        traceSchemaVersion: TRACE_SCHEMA_VERSION, builtFrom: "trace_events", runnerVersion, generatedBy: "headless-runner.trajectory.v1",
        eventCount: rows.length, firstSeq: rows[0].seq, lastSeq: rows[rows.length - 1].seq, truncated: ep.truncated, anomalies: [...ep.anomalies].sort(),
      },
      episode: { episodeId, sessionId: rows[0].sessionId, rootMessageId: ep.root }, turns: ep.turns,
      policy: { model, modelSource: model === null ? "unknown" : "answered", runnerVersion, config: execution ? { execution } : {} },
      feedback, reward: typeof reward === "number" ? reward : null,
    }
  })
}
