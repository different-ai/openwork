import { z } from "zod"
import type { SqlDriver } from "../sql.js"
import { TRACE_SCHEMA_VERSION, normalizeTraceInput, traceEventSchema, type TraceEvent, type TraceEventInput, type TraceEventType } from "./events.js"

export function traceSchema(db: SqlDriver) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trace_events (
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      message_id TEXT NOT NULL,
      type TEXT NOT NULL,
      at INTEGER NOT NULL,
      ingested_at INTEGER NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (session_id, seq)
    );
    CREATE INDEX IF NOT EXISTS trace_events_by_turn ON trace_events (session_id, message_id, seq);
    CREATE INDEX IF NOT EXISTS trace_events_by_age ON trace_events (ingested_at);
    CREATE TABLE IF NOT EXISTS trace_cursors (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      next_seq INTEGER NOT NULL
    );
  `)
}

export type TraceLimits = {
  maxEventsPerTurn: number
  maxEventsPerSession: number
  retentionMs: number
}

export const DEFAULT_TRACE_LIMITS: TraceLimits = {
  maxEventsPerTurn: 1_000,
  maxEventsPerSession: 5_000,
  retentionMs: 30 * 24 * 3_600_000,
}

const ALWAYS_KEPT: ReadonlySet<TraceEventType> = new Set([
  "turn.ended",
  "turn.end_unrecorded",
  "step.attempt_abandoned",
  "delivery.report_admitted",
  "delivery.report_skipped",
  "delivery.report_ended",
])
const KEPT_HEADROOM = 16
const MAX_TRUNCATED_REMEMBERED = 512
const PRUNE_EVERY_MS = 6 * 3_600_000
const MAX_PAGE = 1_000

const countRow = z.object({ n: z.number() })
const bodyRow = z.object({ seq: z.number(), body: z.string() })

export type TraceJournalOptions = {
  enabled: boolean
  now?: () => number
  limits?: Partial<TraceLimits>
  transaction?: <T>(fn: () => T) => T
  onError?: (operation: "append" | "prune", error: unknown) => void
}

export type TracePage = { events: TraceEvent[]; nextAfterSeq: number | null; unreadable: number }

export class TraceJournal {
  readonly enabled: boolean
  readonly limits: TraceLimits
  failures = 0
  private readonly now: () => number
  private readonly transaction: <T>(fn: () => T) => T
  private readonly truncated = new Set<string>()
  private prunedAt = 0

  constructor(private readonly db: SqlDriver, private readonly options: TraceJournalOptions) {
    this.enabled = options.enabled
    this.limits = { ...DEFAULT_TRACE_LIMITS, ...options.limits }
    this.now = options.now ?? Date.now
    this.transaction = options.transaction ?? ((fn) => db.transaction(fn))
  }

  append(input: TraceEventInput): number | null {
    if (!this.enabled) return null
    try {
      const now = this.now()
      const seq = this.transaction(() => this.write(input, now))
      if (now - this.prunedAt >= PRUNE_EVERY_MS) this.prune(now)
      return seq
    } catch (error) {
      this.failed("append", error)
      return null
    }
  }

  private write(input: TraceEventInput, now: number): number | null {
    const turn = `${input.sessionId}\n${input.messageId}`
    const kept = ALWAYS_KEPT.has(input.type)
    if (this.truncated.has(turn) && !kept) return null
    const inTurn = countRow.parse(
      this.db.prepare("SELECT COUNT(*) AS n FROM trace_events WHERE session_id = ? AND message_id = ?").get(input.sessionId, input.messageId),
    ).n
    if (kept) return inTurn < this.limits.maxEventsPerTurn + KEPT_HEADROOM ? this.insert(input, now) : null
    if (inTurn < this.limits.maxEventsPerTurn - 1) return this.insert(input, now)
    if (this.truncated.size >= MAX_TRUNCATED_REMEMBERED) this.truncated.clear()
    this.truncated.add(turn)
    if (inTurn >= this.limits.maxEventsPerTurn) return null
    this.insert({ ...input, type: "trace.truncated", outcome: null, callId: null, causeSeq: null, durationMs: null, error: null, data: {} }, now)
    return null
  }

  private insert(input: TraceEventInput, now: number): number {
    const cursor = this.db.prepare("SELECT next_seq AS n FROM trace_cursors WHERE session_id = ?").get(input.sessionId)
    const seq = cursor ? countRow.parse(cursor).n : 1
    const event = traceEventSchema.parse({ v: TRACE_SCHEMA_VERSION, seq, ...normalizeTraceInput(input, now) })
    this.db
      .prepare("INSERT INTO trace_cursors (session_id, next_seq) VALUES (?, ?) ON CONFLICT (session_id) DO UPDATE SET next_seq = excluded.next_seq")
      .run(input.sessionId, seq + 1)
    this.db
      .prepare("INSERT INTO trace_events (session_id, seq, message_id, type, at, ingested_at, body) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(event.sessionId, seq, event.messageId, event.type, event.at, event.ingestedAt, JSON.stringify(event))
    const floor = seq - this.limits.maxEventsPerSession
    if (floor > 0) this.db.prepare("DELETE FROM trace_events WHERE session_id = ? AND seq <= ?").run(input.sessionId, floor)
    return seq
  }

  list(sessionId: string, options: { messageId?: string; afterSeq?: number; limit?: number } = {}): TracePage {
    const limit = Math.min(Math.max(1, Math.trunc(options.limit ?? 200)), MAX_PAGE)
    const after = Math.max(0, Math.trunc(options.afterSeq ?? 0))
    const rows = options.messageId
      ? this.db
          .prepare("SELECT seq, body FROM trace_events WHERE session_id = ? AND message_id = ? AND seq > ? ORDER BY seq LIMIT ?")
          .all(sessionId, options.messageId, after, limit + 1)
      : this.db.prepare("SELECT seq, body FROM trace_events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?").all(sessionId, after, limit + 1)
    const events: TraceEvent[] = []
    let unreadable = 0
    let lastSeq: number | null = null
    for (const row of rows.slice(0, limit)) {
      const parsed = bodyRow.safeParse(row)
      if (parsed.success) lastSeq = parsed.data.seq
      let event: z.ZodSafeParseResult<TraceEvent> | null = null
      try {
        event = parsed.success ? traceEventSchema.safeParse(JSON.parse(parsed.data.body)) : null
      } catch {
        event = null
      }
      if (event?.success) events.push(event.data)
      else unreadable += 1
    }
    return { events, nextAfterSeq: rows.length > limit ? lastSeq : null, unreadable }
  }

  prune(now: number = this.now()): number {
    this.prunedAt = now
    try {
      return Number(this.db.prepare("DELETE FROM trace_events WHERE ingested_at < ?").run(now - this.limits.retentionMs).changes)
    } catch (error) {
      this.failed("prune", error)
      return 0
    }
  }

  private failed(operation: "append" | "prune", error: unknown) {
    this.failures += 1
    try {
      this.options.onError?.(operation, error)
    } catch {
      this.failures += 1
    }
  }
}

export function deleteTurnTrace(db: SqlDriver, sessionId: string, messageId: string) {
  db.prepare("DELETE FROM trace_events WHERE session_id = ? AND message_id = ?").run(sessionId, messageId)
}
