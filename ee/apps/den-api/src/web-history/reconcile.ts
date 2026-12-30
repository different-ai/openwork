import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import type { WebHistoryChat } from "@openwork/types/den/web-history"
import { decode, fail, object } from "./error.js"
import { syntheticId } from "./legacy.js"
import type { ReadChat } from "./source.js"

type Message = WebHistoryChat["messages"][number]
type Snapshot = { read: ReadChat; parent?: string; hasDetails: boolean }
type Versions = { legacy?: Snapshot; current?: Snapshot; supplemental?: Snapshot }

function projected(message: Message) {
  const value = decode(JSON.stringify(message))
  if (message.type === "assistant") {
    const model = object(value.model)
    model.variant ??= "default"
    delete object(value.time).completed
    delete value.snapshot
    if (value.error) delete object(value.error).type
    if (!Array.isArray(value.content)) fail("invalid_record")
    for (const item of value.content) {
      const part = object(item)
      if (part.type !== "tool") continue
      const state = object(part.state)
      if (state.status !== "error" || !state.error) continue
      const error = object(state.error)
      if (error.type !== "tool.interrupted") continue
      delete error.message
      delete object(part.time).completed
    }
  }
  if (message.type === "compaction" && message.status === "completed") {
    return { id: message.id, type: message.type, time: message.time, reason: message.reason, status: message.status, summary: message.summary }
  }
  return value
}

function covered(legacy: WebHistoryChat, current: WebHistoryChat) {
  if (legacy.parentID !== current.parentID || legacy.title !== current.title ||
    legacy.time.created !== current.time.created || legacy.time.archived !== current.time.archived ||
    !isDeepStrictEqual(legacy.revert, current.revert)) return false
  let index = 0
  for (const [position, message] of legacy.messages.entries()) {
    const prompt = legacy.messages[position - 1]
    if (message.type === "synthetic" && prompt?.type === "user" && message.id === syntheticId(prompt.id)) {
      const context = current.messages[index++]
      if (!context || !isDeepStrictEqual({ ...projected(message), id: context.id }, projected(context))) return false
      continue
    }
    while (index < current.messages.length && current.messages[index].id !== message.id) index++
    if (index === current.messages.length || !isDeepStrictEqual(projected(message), projected(current.messages[index]))) return false
    index++
  }
  return true
}

function rootOf(groups: Map<string, Versions>, id: string) {
  const seen = new Set<string>()
  for (;;) {
    if (seen.has(id)) fail("parent_cycle")
    seen.add(id)
    const parent = groups.get(id)?.legacy?.parent
    if (!parent || !groups.get(parent)?.legacy) return id
    id = parent
  }
}

function branchId(prefix: "ses" | "msg", owner: string, id: string) {
  return prefix + "_owlegacy" + createHash("sha256").update(JSON.stringify([owner, id])).digest("hex")
}

const sessionRefs = new Set(["childID", "childSessionID", "childSessionId", "sessionId", "sessionID", "parentID", "task_id"])
const messageRefs = new Set(["messageID", "messageId", "parentMessageID", "keepID"])

function remapLinks(value: unknown, sessions: Map<string, string>, messages: Map<string, string>) {
  if (Array.isArray(value)) {
    for (const item of value) remapLinks(item, sessions, messages)
  } else if (value && typeof value === "object") {
    const record = object(value)
    for (const [key, item] of Object.entries(record)) {
      if (typeof item !== "string") remapLinks(item, sessions, messages)
      else if (sessionRefs.has(key)) record[key] = sessions.get(item) ?? item
      else if (messageRefs.has(key)) record[key] = messages.get(item) ?? item
    }
  }
}

function branch(read: ReadChat, sessions: Map<string, string>, messages: Map<string, string>): ReadChat {
  return () => {
    const result = read()
    const chat = result.chat
    const id = sessions.get(chat.id)
    if (id) {
      chat.id = id
      chat.title = "Earlier Web copy · " + (chat.title || "Untitled chat")
      for (const message of chat.messages) message.id = messages.get(message.id) ?? fail("message_conflict")
    }
    remapLinks(chat, sessions, messages)
    return result
  }
}

function diagnostics(message: Message) {
  if (message.type !== "assistant") return
  const tools = message.content.flatMap(tool => tool.type === "tool" && tool.state.status === "error"
    ? [{ id: tool.id, time: tool.time, error: tool.state.error }]
    : [])
  if (message.error || tools.length) return { error: message.error, time: message.time, tools }
}

function withLegacyDetails(primary: ReadChat, legacy?: Snapshot): ReadChat {
  if (!legacy?.hasDetails) return primary
  return () => {
    const result = primary()
    const current = new Map(result.chat.messages.map(message => [message.id, message]))
    for (const message of legacy.read().chat.messages) {
      if (message.type !== "compaction" && message.type !== "assistant") continue
      const target = current.get(message.id)
      if (!target || target.type !== message.type) fail("source_conflict")
      const summary = message.type === "compaction"
      const detail = summary ? object(message.metadata ?? {}).openworkHistorySummary : diagnostics(message)
      if (!detail || (!summary && isDeepStrictEqual(detail, diagnostics(target)))) continue
      const key = summary ? "openworkHistorySummary" : "openworkHistoryDiagnostics"
      const metadata = object(target.metadata ?? {})
      if (metadata[key] && !isDeepStrictEqual(metadata[key], detail)) fail("source_conflict")
      target.metadata = { ...metadata, [key]: detail }
    }
    return result
  }
}

function withSwitches(primary: ReadChat, supplemental?: Snapshot): ReadChat {
  if (!supplemental) return primary
  return () => {
    const result = primary()
    const { chat, attachments } = supplemental.read()
    if (!result.chat.messages.length) {
      result.chat.messages = chat.messages
      result.attachments = attachments
      return result
    }
    const timeline = result.chat.messages
    let after = 0
    for (const item of chat.messages) {
      const index = timeline.findIndex(message => message.id === item.id)
      if (index >= 0) {
        if (index < after || !isDeepStrictEqual(projected(timeline[index]), projected(item))) fail("source_conflict")
        after = index + 1
        continue
      }
      if (!["agent-switched", "model-switched", "location-switched"].includes(item.type)) fail("source_conflict")
      while (after < timeline.length && timeline[after].time.created <= item.time.created) after++
      timeline.splice(after++, 0, item)
    }
    return result
  }
}

export function reconcile(readers: ReadChat[], owner: string, preserve: boolean) {
  const groups = new Map<string, Versions>()
  for (const read of readers) {
    const { chat, v2, supplemental } = read()
    const group = groups.get(chat.id) ?? {}
    const key = supplemental ? "supplemental" : v2 ? "current" : "legacy"
    const seen = group[key]
    if (seen && !isDeepStrictEqual(seen.read().chat, chat)) fail("source_conflict")
    group[key] = { read, parent: chat.parentID, hasDetails: !v2 && chat.messages.some(m => m.type === "compaction" || diagnostics(m)) }
    groups.set(chat.id, group)
  }
  const divergent = new Set<string>()
  for (const [id, pair] of groups) {
    if (!pair.legacy || !pair.current || covered(pair.legacy.read().chat, pair.current.read().chat)) continue
    if (!preserve) fail("source_conflict")
    divergent.add(rootOf(groups, id))
  }
  const sessions = new Map<string, string>()
  const messages = new Map<string, string>()
  for (const [id, pair] of groups) {
    if (!pair.legacy || !pair.current || !divergent.has(rootOf(groups, id))) continue
    sessions.set(id, branchId("ses", owner, id))
    for (const message of pair.legacy.read().chat.messages) messages.set(message.id, branchId("msg", owner, message.id))
  }
  const selected: ReadChat[] = []
  let reconciled = 0
  for (const [id, { legacy, current, supplemental }] of groups) {
    if (current) {
      const copy = withLegacyDetails(current.read, sessions.has(id) ? undefined : legacy)
      selected.push(withSwitches(copy, supplemental))
    }
    if (!legacy && !current) fail("orphan_message")
    if (!legacy) continue
    if (current && !sessions.has(id)) reconciled++
    else {
      const selectedLegacy = withSwitches(legacy.read, current ? undefined : supplemental)
      selected.push(sessions.size ? branch(selectedLegacy, sessions, messages) : selectedLegacy)
    }
  }
  // A deleted main chat leaves a usable standalone chat. Do not attach
  // that chat to a similarly named or pre-existing destination session.
  const available = selected.map(read => () => {
    const result = read()
    const link = result.chat.metadata?.openworkSessionLink
    if (link && !groups.has(link.parentID)) delete result.chat.metadata
    return result
  })
  return { selected: available, reconciled, legacyBranches: sessions.size }
}
