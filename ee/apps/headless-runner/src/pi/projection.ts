import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import { AssistantEntry, ROOT_CONVERSATION_ID, type CommitPublication, type Cursor, type EntryId, type EntryRecord, type Storage, type SubmissionRecord, type TaskId } from "@earendil-works/pi-durable"
import { telemetryFailureCode } from "@openwork-ee/headless-protocol"
import { z } from "zod"
import type { Store } from "../store.js"
import type { TurnStatus } from "../types.js"
import type { PiCredentials, PiModelFailure } from "./contract.js"
import { toolMessageFromPiEntry } from "./tools.js"

const context = BACKGROUND_CONTEXT
const bookkeeping = z.object({ code: z.string(), detail: z.string().nullable() })
const projectionHead = z.object({ entry_id: z.number(), message_id: z.string().nullable() })
const SESSION = ROOT_CONVERSATION_ID

export async function readSubmissions(storage: Storage) {
  const records: SubmissionRecord[] = []
  let cursor: Cursor | undefined
  do {
    const page = await storage.scanSubmissions({ conversationId: SESSION, order: "ascending" }, 128, cursor, context)
    records.push(...page.items.filter(record => record.type === "input" && record.requestId !== undefined))
    cursor = page.next
  } while (cursor !== undefined)
  return records
}

export function isPending(record: SubmissionRecord) {
  return record.status === "placed" || record.status === "queued"
}

export class PiProjection {
  private cursor = 0
  private owner: string | null = null
  private stoppedAtLimit = new Set<EntryId>()

  constructor(private readonly store: Store, private readonly sessionId: string) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS pi_projection_heads (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        entry_id INTEGER NOT NULL,
        message_id TEXT
      );
      CREATE TABLE IF NOT EXISTS pi_projection_outcomes (
        session_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        code TEXT NOT NULL,
        detail TEXT,
        PRIMARY KEY (session_id, message_id),
        FOREIGN KEY (session_id, message_id) REFERENCES turns(session_id, message_id) ON DELETE CASCADE
      );
    `)
    const head = projectionHead.parse(store.db.prepare("SELECT entry_id, message_id FROM pi_projection_heads WHERE session_id = ?").get(sessionId) ?? { entry_id: 0, message_id: null })
    this.cursor = head.entry_id
    this.owner = head.message_id
  }

  noteFailure(messageId: string, failure: PiModelFailure, credentials?: PiCredentials) {
    const scoped = this.store.modelAccessRequired(this.sessionId, messageId)
    const code = /^[a-z][a-z0-9_]{0,79}$/.test(failure.code) ? failure.code : "runner_error"
    let detail = scoped ? null : failure.detail ?? null
    for (const secret of [credentials?.agentChatToken, credentials?.modelApiKey, credentials?.modelAccess?.apiKey, credentials?.resumeGrant]) {
      if (secret && detail) detail = detail.replaceAll(secret, "[redacted]")
    }
    this.noteOutcome(messageId, scoped ? telemetryFailureCode(code) : code, detail)
  }

  noteOutcome(messageId: string, code: string, detail: string | null = null) {
    this.store.db.prepare(`INSERT INTO pi_projection_outcomes (session_id, message_id, code, detail) VALUES (?, ?, ?, ?)
      ON CONFLICT (session_id, message_id) DO UPDATE SET code = excluded.code, detail = excluded.detail
      WHERE pi_projection_outcomes.code <> 'superseded'`).run(this.sessionId, messageId, code, detail)
  }

  private outcome(messageId: string) {
    const value = this.store.db.prepare("SELECT code, detail FROM pi_projection_outcomes WHERE session_id = ? AND message_id = ?").get(this.sessionId, messageId)
    return value === undefined ? null : bookkeeping.parse(value)
  }

  async reconcile(storage: Storage, records: SubmissionRecord[], canRun: (messageId: string) => boolean) {
    if (records.length === 0) return
    const byEntry = new Map(records.flatMap(record => record.entry === undefined ? [] : [[record.entry, record]]))
    const byRequest = new Map(records.flatMap(record => record.requestId === undefined ? [] : [[record.requestId, record]]))
    let cursor: Cursor | undefined
    do {
      const page = await storage.scanEntries({ conversationId: SESSION, order: "ascending" }, 128, cursor, context)
      const entries = page.items.filter(entry => entry.id > this.cursor)
      let owner = this.owner
      const abortedTasks = new Set<TaskId>()
      for (const entry of entries) {
        owner = byEntry.get(entry.id)?.requestId ?? owner
        const record = owner ? byRequest.get(owner) : undefined
        if (record?.reason !== "aborted" || !entry.byTaskId || entry.model?.[0]?.role !== "assistant" || entry.model[0].stopReason !== "aborted") continue
        const task = await storage.task(entry.byTaskId, context)
        if (task?.state.status === "terminal" && task.state.outcome.status === "aborted") abortedTasks.add(entry.byTaskId)
      }
      this.applyEntries(entries, byEntry, abortedTasks)
      cursor = page.next
    } while (cursor !== undefined)
    for (const record of records) {
      if (record.requestId === undefined) continue
      const turn = this.store.getTurn(this.sessionId, record.requestId)
      if (!turn || turn.status === "completed" || turn.status === "failed" || turn.status === "aborted") continue
      const response = record.answer === undefined ? undefined : await storage.entry(SESSION, record.answer, context)
      if (response?.entry.model?.[0]?.role === "assistant" && response.entry.model[0].stopReason === "length") this.stoppedAtLimit.add(response.entry.id)
      this.projectStatus(record, canRun(record.requestId))
    }
  }

  apply(publication: CommitPublication, canRun: (messageId: string) => boolean) {
    const entries: EntryRecord[] = []
    const records: SubmissionRecord[] = []
    const abortedTasks = new Set<TaskId>()
    for (const change of publication.changes) {
      if (change.type === "entry" && change.value.conversationId === SESSION) entries.push(change.value)
      if (change.type === "submission" && change.value.type === "input" && change.value.conversationId === SESSION) records.push(change.value)
      if (change.type === "task" && change.value.state.status === "terminal" && change.value.state.outcome.status === "aborted") abortedTasks.add(change.value.id)
    }
    const byEntry = new Map(records.flatMap(record => record.entry === undefined ? [] : [[record.entry, record]]))
    this.applyEntries(entries.sort((a, b) => a.id - b.id), byEntry, abortedTasks)
    for (const record of records.sort((a, b) => Number(isPending(a)) - Number(isPending(b)))) {
      if (record.requestId !== undefined) this.projectStatus(record, canRun(record.requestId))
    }
  }

  private applyEntries(entries: EntryRecord[], byEntry: Map<EntryId, SubmissionRecord>, abortedTasks: Set<TaskId>) {
    const last = entries.at(-1)
    if (!last || last.id <= this.cursor) return
    let owner = this.owner
    const notify = new Set<string>()
    const changed = this.store.onChange
    this.store.onChange = null
    try {
      this.store.transaction(() => {
        for (const entry of entries) {
          if (entry.id <= this.cursor) continue
          const user = entry.model?.[0]?.role === "user" ? byEntry.get(entry.id)?.requestId : undefined
          if (user !== undefined) owner = user
          if (!owner || !this.store.getTurn(this.sessionId, owner)) continue
          if (user !== undefined) {
            this.store.startTranscript(this.sessionId, owner)
            notify.add(owner)
          } else if (this.projectEntry(owner, entry, abortedTasks)) {
            notify.add(owner)
          }
        }
        this.store.db.prepare(`INSERT INTO pi_projection_heads (session_id, entry_id, message_id) VALUES (?, ?, ?)
          ON CONFLICT (session_id) DO UPDATE SET entry_id = excluded.entry_id, message_id = excluded.message_id`).run(this.sessionId, last.id, owner)
      })
    } finally {
      this.store.onChange = changed
    }
    this.cursor = last.id
    this.owner = owner
    for (const messageId of notify) changed?.(this.sessionId, messageId)
  }

  private projectEntry(messageId: string, entry: EntryRecord, abortedTasks: Set<TaskId>) {
    const { store, sessionId } = this
    const response = entry.model?.[0]
    if (AssistantEntry.is(entry) && response?.role === "assistant") {
      const { input, cacheRead, cacheWrite, output } = response.usage
      store.addUsage(sessionId, messageId, { inputTokens: input + cacheRead + cacheWrite, cachedInputTokens: cacheRead, outputTokens: output })
      const text = response.content.flatMap(part => part.type === "text" ? [part.text] : []).join("")
      if (response.stopReason === "length") this.stoppedAtLimit.add(entry.id)
      if (response.stopReason === "error" || response.stopReason === "length") return true
      if (response.stopReason === "aborted" && (!text.trim() || !entry.byTaskId || !abortedTasks.has(entry.byTaskId))) return true
      const toolCalls = response.stopReason === "aborted" ? [] : response.content.flatMap(part => part.type === "toolCall"
        ? [{ id: part.id, name: part.name, input: part.arguments, ...(part.argumentsError ? { inputError: part.argumentsError } : {}) }] : [])
      store.appendMessage(sessionId, messageId, { role: "assistant", text, toolCalls })
      return true
    }
    const tool = toolMessageFromPiEntry(entry)
    if (!tool) return false
    store.appendMessage(sessionId, messageId, tool)
    return true
  }

  projectStatus(record: SubmissionRecord, canRun: boolean) {
    const { store, sessionId } = this
    const messageId = record.requestId
    if (messageId === undefined) return
    const current = store.getTurn(sessionId, messageId)
    if (!current) return
    let status: TurnStatus
    let error: string | null = null
    let detail: string | null = null
    if (record.status === "queued") status = "queued"
    else if (record.status === "placed") {
      status = canRun ? "running" : "interrupted"
      error = canRun ? null : current.error ?? "runner_restarted"
    } else if (record.status === "done") {
      const capped = record.answer !== undefined && this.stoppedAtLimit.delete(record.answer)
      status = capped ? "failed" : "completed"
      error = capped ? "output_limit" : null
    } else {
      const outcome = this.outcome(messageId)
      status = record.reason === "aborted" ? "aborted" : "failed"
      if (status === "aborted") error = outcome?.code === "superseded" ? outcome.code : null
      else if (record.reason === "model_error") {
        error = outcome && outcome.code !== "superseded" ? outcome.code : "runner_error"
        detail = outcome?.detail ?? null
      } else if (record.reason === "turn_limit") error = "max_steps_exceeded"
      else if (record.reason === "no_model") error = "model_credentials_missing"
      else if (record.reason === "interrupted" || record.reason === "restart_limit") error = "runner_restarted"
      else error = "runner_error"
    }
    if (current.status !== status || current.error !== error || (current.errorDetail ?? null) !== detail) store.setTurnStatus(sessionId, messageId, status, error, detail)
  }
}
