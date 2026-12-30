import { createHash } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import {
  WEB_HISTORY_REQUEST_BYTES, webHistoryDigest, webHistoryResultSchema, type WebHistoryRequest,
} from "@openwork/types/den/web-history"
import { chatCellHistoryRequest } from "../remote-sessions/chat-cell.js"
import { fail, WebHistoryError } from "./error.js"
import { sourceChats, type ReadChat } from "./source.js"
import { reconcile } from "./reconcile.js"

export { WebHistoryError }

export type WebHistoryTransfer = {
  organizationId: string
  userId: string
  databases: readonly string[]
  mode: "inspect" | "copy" | "verify"
  expectedDigest?: string
  stoppedAtMs?: number
  divergentHistory?: "preserve"
}
export type WebHistoryReceipt = {
  sessions: number
  messages: number
  attachments: number
  digest: string
  imported: number
  verified: number
  reconciled?: number
  legacyBranches?: number
}

type Entry = { sessionId: string; parent?: string; digest: string; read: ReadChat }

function ordered(entries: Map<string, Entry>) {
  const result = new Map<string, Entry>()
  for (const id of [...entries.keys()].sort()) {
    let current = entries.get(id)
    const chain = new Map<string, Entry>()
    while (current && !result.has(current.sessionId)) {
      if (chain.has(current.sessionId)) fail("parent_cycle")
      chain.set(current.sessionId, current)
      if (!current.parent) break
      current = entries.get(current.parent)
      if (!current) fail("missing_parent")
    }
    for (const entry of [...chain.values()].reverse()) result.set(entry.sessionId, entry)
  }
  return [...result.values()]
}

async function transfer(input: WebHistoryTransfer, entry: Entry) {
  const { sessionId, digest } = entry
  const request: WebHistoryRequest = input.mode === "copy"
    ? { mode: "copy", sessionId, digest, chat: entry.read().chat }
    : { mode: "verify", sessionId, digest }
  try {
    const response = await chatCellHistoryRequest(input, request)
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 409) fail("destination_conflict")
      if (response.status === 404) fail("destination_missing")
      if (response.status === 413) fail("session_too_large")
      fail("destination_failed")
    }
    const result = webHistoryResultSchema.safeParse(await response.json())
    if (!result.success || result.data.digest !== digest || (input.mode === "verify" && result.data.imported)) {
      fail("verification_failed")
    }
    return result.data.imported
  } catch (error) {
    if (error instanceof WebHistoryError) throw error
    fail("destination_failed")
  }
}

export async function transferWebHistory(input: WebHistoryTransfer): Promise<WebHistoryReceipt> {
  const databases: DatabaseSync[] = []
  try {
    const validID = /^[a-zA-Z0-9_-]{1,128}$/
    if (!validID.test(input.organizationId) || !validID.test(input.userId)) fail("invalid_owner")
    if (!["inspect", "copy", "verify"].includes(input.mode)) fail("invalid_mode")
    if (!input.databases.length) fail("missing_database")
    if (input.stoppedAtMs !== undefined && (!Number.isSafeInteger(input.stoppedAtMs)
      || input.stoppedAtMs <= 0 || input.stoppedAtMs > Date.now())) fail("invalid_stop_time")
    const owner = `${input.organizationId}:${input.userId}`
    const entries = new Map<string, Entry>()
    const messageIds = new Set<string>()
    const readers: ReadChat[] = []
    let messages = 0
    let attachments = 0
    for (const path of new Set(input.databases)) {
      const db = new DatabaseSync(path, { readOnly: true, allowExtension: false, enableDoubleQuotedStringLiterals: false })
      databases.push(db)
      for (const read of sourceChats(db, input.stoppedAtMs)) readers.push(read)
    }
    const { selected, reconciled, legacyBranches } = reconcile(readers, owner, input.divergentHistory === "preserve")
    for (const read of selected) {
      const { chat, attachments: count } = read()
      if (entries.has(chat.id)) fail("source_conflict")
      const digest = await webHistoryDigest(owner, chat)
      for (const message of chat.messages) {
        if (messageIds.has(message.id)) fail("message_conflict")
        messageIds.add(message.id)
      }
      const request = { mode: "copy", sessionId: chat.id, digest, chat }
      if (Buffer.byteLength(JSON.stringify(request)) > WEB_HISTORY_REQUEST_BYTES) fail("session_too_large")
      entries.set(chat.id, { sessionId: chat.id, parent: chat.parentID ?? chat.metadata?.openworkSessionLink.parentID, digest, read })
      messages += chat.messages.length
      attachments += count
    }
    const chats = ordered(entries)
    const digest = createHash("sha256").update(JSON.stringify([owner, chats.map(e => [e.sessionId, e.digest])])).digest("hex")
    if (input.expectedDigest !== undefined && digest !== input.expectedDigest) fail("source_changed")
    let imported = 0
    let verified = 0
    if (input.mode !== "inspect") {
      for (const entry of chats) {
        if (await transfer(input, entry)) imported++
        verified++
      }
    }
    return {
      sessions: chats.length, messages, attachments, digest, imported, verified,
      ...(reconciled ? { reconciled } : {}),
      ...(legacyBranches ? { legacyBranches } : {}),
    }
  } catch (error) {
    if (error instanceof WebHistoryError) throw error
    return fail("invalid_source")
  } finally {
    for (const db of databases) db.close()
  }
}
