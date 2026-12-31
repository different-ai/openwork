import { createHash } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import { decode, fail, object } from "./error.js"
import { partUpdate, settleInterrupted, updatedColumn } from "./interrupted.js"

type Fields = Record<string, unknown>

function text(value: unknown) {
  if (typeof value !== "string") fail("invalid_record")
  return value
}

function attachment(part: Fields) {
  const url = text(part.url)
  const comma = url.indexOf(",")
  if (!url.startsWith("data:") || comma < 5) fail("missing_attachment")
  const body = url.slice(comma + 1)
  const data = url.slice(0, comma).endsWith(";base64") ? body : Buffer.from(decodeURIComponent(body)).toString("base64")
  return { name: part.filename, mime: text(part.mime), data, source: { type: "inline" } }
}

function assistantPart(part: Fields) {
  if (part.type === "text" || part.type === "reasoning") {
    const timing = part.type === "reasoning" && part.time ? object(part.time) : undefined
    return { type: part.type, text: text(part.text), native: part.metadata,
      time: timing ? { created: timing.start, completed: timing.end } : undefined }
  }
  if (part.type !== "tool") fail("unsupported_part")
  const state = object(part.state)
  const time = object(state.time ?? {})
  const tool = {
    type: "tool", id: text(part.callID), name: text(part.tool), native: part.metadata,
    time: { created: time.start, completed: time.end },
  }
  if (state.status === "running" || state.status === "pending" || state.status === "streaming") return { ...tool, state }
  const result = { input: object(state.input), metadata: state.metadata }
  if (state.status === "error") {
    return { ...tool, state: { ...result, status: "error", error: { type: "tool.execution", message: text(state.error) } } }
  }
  if (state.status !== "completed") fail("busy")
  if (time.compacted !== undefined) {
    const content = [{ type: "text", text: "[Old tool result content cleared]" }]
    return { ...tool, state: { status: "completed", input: result.input, content } }
  }
  const content: Fields[] = [{ type: "text", text: text(state.output) }]
  for (const raw of Array.isArray(state.attachments) ? state.attachments : []) {
    const file = attachment(object(raw))
    content.push({ type: "file", name: file.name, mime: file.mime, uri: `data:${file.mime};base64,${file.data}` })
  }
  return { ...tool, state: { ...result, status: "completed", content } }
}

function assistant(data: Fields, parts: Fields[]) {
  const tokens = data.tokens ? object(data.tokens) : undefined
  const error = data.error ? object(data.error) : undefined
  const diagnostic = error ? object(error.data) : undefined
  const finish = ["stop", "length", "tool-calls", "content-filter", "error", "unknown"].find(f => f === data.finish)
  const framing = new Set(["step-start", "step-finish", "snapshot", "patch", "retry"])
  return {
    type: "assistant", agent: text(data.agent), model: { id: text(data.modelID), providerID: text(data.providerID), variant: data.variant },
    finish: data.finish ? finish ?? "unknown" : undefined,
    content: parts.filter(p => !framing.has(text(p.type))).map(assistantPart),
    error: diagnostic ? { type: "unknown", message: text(diagnostic.message ?? object(error).name) } : undefined,
    cost: data.cost, tokens: tokens ? { input: tokens.input, output: tokens.output, reasoning: tokens.reasoning, cache: tokens.cache } : undefined,
  }
}

export function syntheticId(id: string) {
  return "msg_" + createHash("sha256").update(`web-synthetic:${id}`).digest("hex")
}

function user(id: string, created: number, parts: Fields[]) {
  const messages: Fields[] = []
  const ordinary: string[] = []
  const synthetic: string[] = []
  const files = []
  const agents = []
  for (const part of parts) {
    if (part.type === "text") {
      if (part.ignored !== true) (part.synthetic ? synthetic : ordinary).push(text(part.text))
    } else if (part.type === "file") files.push(attachment(part))
    else if (part.type === "agent") agents.push({ name: text(part.name) })
    else if (part.type === "subtask") synthetic.push(text(part.prompt))
    else fail("unsupported_part")
  }
  if (ordinary.length || files.length || agents.length || !synthetic.length) {
    messages.push({ id, type: "user", time: { created }, text: ordinary.join("\n\n"),
      files: files.length ? files : undefined, agents: agents.length ? agents : undefined })
  }
  if (synthetic.length) {
    messages.push({ id: messages.length ? syntheticId(id) : id, type: "synthetic", time: { created }, text: synthetic.join("\n\n") })
  }
  return messages
}

export function legacyMessages(db: DatabaseSync, session: string, stoppedAtMs?: number) {
  const updated = new Map<string, number>()
  const parts = new Map<string, Fields[]>()
  for (const row of db.prepare(`SELECT message_id, data, ${updatedColumn(db, "part")} FROM part WHERE session_id=? ORDER BY id`).iterate(session)) {
    const id = text(row.message_id)
    partUpdate(updated, id, row.time_updated)
    const entries = parts.get(id) ?? []
    entries.push(decode(row.data))
    parts.set(id, entries)
  }
  const messages: Fields[] = []
  const compactions = new Map<string, Fields>()
  let interrupted: number | undefined
  for (const row of db.prepare("SELECT id, time_created, time_updated, data FROM message WHERE session_id=? ORDER BY time_created, id").iterate(session)) {
    interrupted = undefined
    const id = text(row.id)
    if (typeof row.time_created !== "number") fail("invalid_record")
    const created = row.time_created
    const data = decode(row.data)
    const blocks = parts.get(id) ?? []
    parts.delete(id)
    if (data.role === "user") {
      const compact = blocks.find(part => part.type === "compaction")
      if (compact) {
        if (blocks.length !== 1) fail("unsupported_part")
        const summary = { id, type: "compaction", status: "completed", reason: compact.auto ? "auto" : "manual", time: { created } }
        messages.push(summary)
        compactions.set(id, summary)
      } else messages.push(...user(id, created, blocks))
    } else if (data.role === "assistant") {
      const timing = object(data.time)
      const reply = { ...assistant(data, blocks), id, time: { created, completed: timing.completed } }
      interrupted = settleInterrupted(reply, row.time_updated, updated.get(id), stoppedAtMs)
      const summary = data.summary && typeof data.parentID === "string" ? compactions.get(data.parentID) : undefined
      if (summary) {
        if (reply.error || blocks.some(part => !["text", "reasoning", "step-start", "step-finish"].includes(text(part.type)))) fail("unsupported_part")
        summary.summary = blocks.filter(p => p.type === "text").map(p => text(p.text)).filter(Boolean).join("\n\n")
        summary.metadata = { openworkHistorySummary: reply }
        summary.model = reply.model
        summary.cost = reply.cost
        summary.tokens = reply.tokens
        compactions.delete(text(data.parentID))
      } else {
        messages.push(reply)
      }
    } else fail("unsupported_message")
  }
  if (parts.size) fail("orphan_part")
  if (compactions.size) fail("busy")
  return { messages, interrupted }
}

export function legacyUsage(messages: Fields[]) {
  const totals = { cost: 0, input: 0, output: 0, reasoning: 0, read: 0, write: 0 }
  for (const message of messages) {
    if (message.type !== "assistant" && message.type !== "compaction") continue
    const tokens = object(message.tokens ?? {})
    const cache = object(tokens.cache ?? {})
    totals.cost += Number(message.cost ?? 0)
    totals.input += Number(tokens.input ?? 0)
    totals.output += Number(tokens.output ?? 0)
    totals.reasoning += Number(tokens.reasoning ?? 0)
    totals.read += Number(cache.read ?? 0)
    totals.write += Number(cache.write ?? 0)
  }
  return totals
}
