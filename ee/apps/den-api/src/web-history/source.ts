import { createHash } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import { cloudChatSessionIdSchema } from "@openwork/types/den/remote-sessions"
import { readSessionLink, SESSION_LINK_METADATA_KEY } from "@openwork/types/session-link"
import { webHistoryChatSchema } from "@openwork/types/den/web-history"
import { decode, fail, object } from "./error.js"
import { legacyMessages, legacyUsage } from "./legacy.js"
import { materialize } from "./media.js"
import { partUpdate, settleInterrupted, updatedColumn } from "./interrupted.js"

type Fields = Record<string, unknown>

function sessionId(value: unknown) {
  if (typeof value !== "string" || !/^ses_[A-Za-z0-9_-]{1,236}$/.test(value)) fail("invalid_session_id")
  if (cloudChatSessionIdSchema.safeParse(value).success) return value
  return "ses_owmigrated" + createHash("sha256").update(value).digest("hex")
}

function upgradePart(raw: unknown) {
  const part = object(raw)
  const key = part.type === "tool" ? "providerState" : "state"
  if (key in part) {
    part.native ??= part[key]
    delete part[key]
  }
  if (part.providerResultState) {
    part.native = { ...object(part.native ?? {}), ...object(part.providerResultState) }
    delete part.providerResultState
  }
  return part
}

function messagesV2(db: DatabaseSync, session: string, split: boolean, stoppedAtMs?: number) {
  const updated = new Map<string, number>()
  const parts = new Map<string, Fields[]>()
  if (split) {
    const query = db.prepare(`SELECT message_id, type, ordinal, data, ${updatedColumn(db, "session_part")} FROM session_part WHERE session_id=? ORDER BY ordinal`)
    for (const row of query.iterate(session)) {
      if (typeof row.message_id !== "string") fail("invalid_record")
      partUpdate(updated, row.message_id, row.time_updated)
      const blocks = parts.get(row.message_id) ?? []
      const part = decode(row.data)
      if (part.type !== row.type) fail("invalid_part")
      blocks.push(part)
      parts.set(row.message_id, blocks)
    }
  }
  const messages: Fields[] = []
  const query = db.prepare(`SELECT id, type, seq, data, ${updatedColumn(db, "session_message")} FROM session_message WHERE session_id=? ORDER BY seq`)
  let previous = -1
  let interrupted: number | undefined
  for (const row of query.iterate(session)) {
    interrupted = undefined
    if (typeof row.id !== "string" || typeof row.seq !== "number" || row.seq <= previous) fail("invalid_record")
    previous = row.seq
    const data = decode(row.data)
    if (row.type === "assistant") {
      if (data.content === undefined && parts.has(row.id)) data.content = []
      if (!Array.isArray(data.content)) fail("invalid_record")
      data.content = [...parts.get(row.id) ?? [], ...data.content].map(upgradePart)
      interrupted = settleInterrupted(data, row.time_updated, updated.get(row.id), stoppedAtMs)
      parts.delete(row.id)
    }
    if ((row.type === "compaction" || row.type === "shell") && data.status === "running") fail("busy")
    if (row.type === "assistant" || row.type === "compaction") {
      if (data.providerState) data.native ??= data.providerState
      delete data.providerState
    }
    if (row.type === "compaction") {
      if (data.recent) data.metadata = { recent: data.recent, ...object(data.metadata ?? {}) }
      if (data.providerContext) data.native = { messages: object(data.providerContext).messages }
      delete data.providerContext
      delete data.recent
    }
    messages.push({ ...data, id: row.id, type: row.type })
  }
  if (parts.size) fail("orphan_part")
  return { messages, interrupted }
}

function read(db: DatabaseSync, row: Fields, v2: boolean, split: boolean, stoppedAtMs?: number, supplemental = false) {
  if (typeof row.id !== "string") fail("invalid_record")
  if (row.time_suspended || row.time_compacting) fail("busy")
  const { messages, interrupted } = v2 ? messagesV2(db, row.id, split, stoppedAtMs) : legacyMessages(db, row.id, stoppedAtMs)
  const idle = interrupted ?? row.time_idle ?? undefined
  if (typeof row.time_busy === "number" && (typeof idle !== "number" || row.time_busy > idle)) fail("busy")
  const attachments = materialize(db, messages)
  const usage = v2 ? undefined : legacyUsage(messages)
  const revert = row.revert && !supplemental ? decode(row.revert) : undefined
  if (revert && (revert.partID || !messages.some(message => message.id === revert.messageID))) fail("unsupported_revert")
  const viewed = typeof row.time_viewed === "number" && typeof idle === "number" ? Math.min(idle, row.time_viewed) : undefined
  // Native forks and delegated tasks inherit the source session's metadata.
  // Only a root chat can carry its own side link across the move.
  const link = row.parent_id == null && row.fork_session_id == null && row.metadata
    ? readSessionLink(decode(row.metadata)[SESSION_LINK_METADATA_KEY]) : null
  const chat = webHistoryChatSchema.parse({
    metadata: link?.kind === "side" ? { [SESSION_LINK_METADATA_KEY]: link } : undefined,
    id: sessionId(row.id),
    parentID: row.parent_id == null ? undefined : sessionId(row.parent_id),
    title: row.title ?? undefined,
    cost: row.cost ?? usage?.cost ?? 0,
    tokens: {
      input: row.tokens_input ?? usage?.input ?? 0,
      output: row.tokens_output ?? usage?.output ?? 0,
      reasoning: row.tokens_reasoning ?? usage?.reasoning ?? 0,
      cache: { read: row.tokens_cache_read ?? usage?.read ?? 0, write: row.tokens_cache_write ?? usage?.write ?? 0 },
    },
    outcome: interrupted !== undefined ? "interrupted" : idle === undefined ? undefined : row.idle_outcome ?? undefined,
    revert: revert ? { messageID: revert.messageID } : undefined,
    time: {
      created: row.time_created, updated: row.time_updated, archived: row.time_archived ?? undefined,
      busy: row.time_busy ?? undefined, idle, viewed,
    },
    messages,
  })
  return { chat, attachments, v2, supplemental }
}

export type ReadChat = () => ReturnType<typeof read>

function sessions(db: DatabaseSync, table: "session" | "session_v2") {
  const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name))
  const required = ["id", "title", "parent_id", "time_created", "time_updated"]
  if (!required.every(name => columns.has(name))) fail("unsupported_database")
  const allowed = [
    ...required, "metadata", "fork_session_id", "cost", "tokens_input", "tokens_output", "tokens_reasoning", "tokens_cache_read", "tokens_cache_write",
    "time_archived", "time_idle", "time_viewed", "time_busy", "time_suspended", "time_compacting", "idle_outcome", "revert",
  ]
  const fields = allowed.filter(name => columns.has(name))
  return db.prepare(`SELECT ${fields.join(",")} FROM ${table}`).iterate()
}

export function* sourceChats(db: DatabaseSync, stoppedAtMs?: number): Generator<ReadChat> {
  db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN")
  if (db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") fail("corrupt_database")
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name))
  const v2 = tables.has("session_v2") || (tables.has("session_message") && tables.has("session"))
  const v1 = tables.has("session") && (!v2 || tables.has("message") || tables.has("part"))
  if (!v2 && !v1) fail("unsupported_database")
  if (tables.has("session_inbox") && db.prepare("SELECT 1 FROM session_inbox LIMIT 1").get()) fail("busy")
  const migration = tables.has("kv") && db.prepare("SELECT value FROM kv WHERE key='migration.v1-v2'").get()
  if (migration && (decode(migration.value).phase !== "completed" || !v2)) fail("incomplete_migration")

  if (v1 && !migration) {
    if (!tables.has("message") || !tables.has("part")) fail("unsupported_database")
    if (db.prepare("SELECT 1 FROM message m LEFT JOIN session s ON s.id=m.session_id WHERE s.id IS NULL LIMIT 1").get()
      || db.prepare("SELECT 1 FROM part p LEFT JOIN message m ON m.id=p.message_id AND m.session_id=p.session_id WHERE m.id IS NULL LIMIT 1").get()) fail("orphan_message")
    for (const row of sessions(db, "session")) yield () => read(db, row, false, false, stoppedAtMs)
  }
  if (v2) {
    if (!tables.has("session_message")) fail("unsupported_database")
    const table = tables.has("session_v2") ? "session_v2" : "session"
    if (db.prepare(`SELECT 1 FROM session_message m LEFT JOIN ${table} s ON s.id=m.session_id WHERE s.id IS NULL LIMIT 1`).get()
      || (tables.has("session_part") && db.prepare("SELECT 1 FROM session_part p LEFT JOIN session_message m ON m.id=p.message_id AND m.session_id=p.session_id WHERE m.id IS NULL LIMIT 1").get())) fail("orphan_message")
    const sharedTable = v1 && !migration && table === "session"
    const hasMessages = sharedTable && db.prepare("SELECT 1 FROM session_message WHERE session_id=? LIMIT 1")
    for (const row of sessions(db, table)) {
      if (hasMessages && !hasMessages.get(row.id)) continue
      yield () => read(db, row, true, tables.has("session_part"), stoppedAtMs, sharedTable)
    }
  }
}
