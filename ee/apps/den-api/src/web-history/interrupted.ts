import type { DatabaseSync } from "node:sqlite"
import { fail, object } from "./error.js"

type Fields = Record<string, unknown>
const quietHour = 60 * 60 * 1000

export function updatedColumn(db: DatabaseSync, table: "part" | "session_part" | "session_message") {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all()
  return columns.some(column => column.name === "time_updated") ? "time_updated" : "NULL AS time_updated"
}

export function partUpdate(latest: Map<string, number>, id: string, updated: unknown) {
  if (typeof updated === "number") latest.set(id, Math.max(updated, latest.get(id) ?? 0))
}

export function settleInterrupted(message: Fields, written: unknown, partUpdated: number | undefined, stoppedAtMs?: number) {
  const time = object(message.time)
  if (!Array.isArray(message.content)) fail("invalid_record")
  const parts = message.content.map(object)
  const pending = parts.filter(part => part.type === "tool" &&
    ["pending", "running", "streaming"].includes(String(object(part.state).status)))
  if (time.completed != null && !pending.length) return
  if (!stoppedAtMs || typeof written !== "number" || written <= 0 || !Number.isSafeInteger(written)) fail("busy")
  let completed = Math.max(written, partUpdated ?? 0)
  for (const timestamp of [time, ...parts.map(part => object(part.time ?? {}))]) {
    for (const field of ["created", "firstToken", "streamed", "ran", "completed"]) {
      const value = timestamp[field]
      if (typeof value === "number") completed = Math.max(completed, value)
    }
  }
  if (completed > stoppedAtMs - quietHour) fail("busy")
  for (const tool of pending) {
    const state = object(tool.state)
    const partial = typeof state.input === "string" ? state.input : state.raw
    const metadata = object(state.metadata ?? {})
    if (typeof partial === "string" && partial) metadata.interruptedInput = partial
    tool.state = {
      status: "error", input: typeof state.input === "string" ? {} : object(state.input ?? {}),
      metadata: Object.keys(metadata).length ? metadata : undefined,
      error: { type: "tool.interrupted", message: "This tool was interrupted on the original computer." },
    }
    const timing = object(tool.time ?? {})
    tool.time = { ...timing, created: timing.created ?? time.created, completed }
  }
  time.completed = completed
  message.finish = "error"
  const prior = message.error ? object(message.error).message : undefined
  message.error = { type: "aborted", message: typeof prior === "string" ? prior : "This reply was interrupted on the original computer." }
}

export function interruptionTime(messages: Fields[]) {
  const last = messages.at(-1)
  if (last?.type !== "assistant" || !last.error || object(last.error).type !== "aborted") return
  const completed = object(last.time).completed
  if (typeof completed === "number") return completed
}
