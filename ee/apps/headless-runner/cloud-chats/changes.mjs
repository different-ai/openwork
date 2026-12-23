import { Plugin } from "@opencode/plugin"
import { callbackHeaders } from "./den-callback.mjs"

const terminalEvents = ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"]
const updates = new Set([...terminalEvents, "permission.asked", "form.created"])
const executionStarted = "session.execution.started"
const textEvents = new Set(["session.text.started", "session.text.delta", "session.text.ended"])
const liveEvents = new Set([executionStarted, ...terminalEvents, ...textEvents])
const sessionPattern = /^ses_[a-zA-Z0-9_-]{1,236}$/
const messagePattern = /^msg_[a-zA-Z0-9_-]{1,236}$/
const maxText = 32_768
const maxSessions = 128
const maxReaders = 256
const idleLimit = 120_000

export function createLiveReplies() {
  const sessions = new Map()
  const readers = new Map()
  const epoch = crypto.randomUUID()
  let revision = 0
  let readerCount = 0

  function current(sessionId) {
    const entry = sessions.get(sessionId)
    if (entry && Date.now() - entry.updated < idleLimit) return entry
    if (entry) sessions.delete(sessionId)
  }

  function snapshot(sessionId) {
    const entry = current(sessionId)
    const text = entry && entry.prefix + entry.part
    // Don't expose half of a Unicode surrogate pair at the cap or between deltas.
    const visible = text?.replace(/[\uD800-\uDBFF]$/, "")
    return { cursor: entry?.cursor ?? "0", reply: visible ? { messageId: entry.messageId, text: visible } : null }
  }

  function wake(sessionId, immediate) {
    const pending = readers.get(sessionId)
    if (!pending) return
    const flush = () => {
      const result = snapshot(sessionId)
      for (const finish of pending.listeners) finish(result)
    }
    if (immediate) flush()
    else pending.timer ??= setTimeout(flush, 100)
  }

  function save(sessionId, entry, changed, immediate = false) {
    if (changed) entry.cursor = `${epoch}-${(++revision).toString(36)}`
    entry.updated = Date.now()
    sessions.delete(sessionId)
    sessions.set(sessionId, entry)
    if (sessions.size > maxSessions) {
      const oldest = sessions.keys().next().value
      sessions.delete(oldest)
      wake(oldest, true)
    }
    if (changed) wake(sessionId, immediate)
  }

  function accept(event) {
    const type = event?.type
    if (!liveEvents.has(type)) return
    const data = event.data
    const sessionId = data?.sessionID
    if (typeof sessionId !== "string" || !sessionPattern.test(sessionId)) return
    let entry = current(sessionId)
    if (!textEvents.has(type)) {
      const terminal = type !== executionStarted
      const changed = terminal || Boolean(entry && entry.prefix + entry.part)
      save(sessionId, { cursor: entry?.cursor ?? "0", terminal, prefix: "", part: "" }, changed, true)
      return
    }

    const messageId = data.assistantMessageID
    const ordinal = data.ordinal ?? 0
    if (entry?.terminal || typeof messageId !== "string" || !messagePattern.test(messageId) ||
      !Number.isSafeInteger(ordinal) || ordinal < 0 ||
      (type === "session.text.delta" && typeof data.delta !== "string") ||
      (type === "session.text.ended" && typeof data.text !== "string")) return

    const before = entry && entry.prefix + entry.part
    const previousId = entry?.messageId
    if (messageId !== previousId) {
      entry = { cursor: entry?.cursor ?? "0", messageId, ordinal, prefix: "", part: "" }
    } else if (ordinal < entry.ordinal || (ordinal === entry.ordinal && entry.ended)) {
      return
    } else if (ordinal > entry.ordinal) {
      entry.prefix += entry.part
      entry.part = ""
      entry.ordinal = ordinal
      entry.ended = false
    }

    const room = maxText - entry.prefix.length
    if (type === "session.text.delta") entry.part += data.delta.slice(0, room - entry.part.length)
    if (type === "session.text.ended") {
      entry.part = data.text.slice(0, room)
      entry.ended = true
    }
    const after = entry.prefix + entry.part
    save(sessionId, entry, (before ?? "") !== after || Boolean(after && previousId !== messageId))
  }

  async function read(sessionId, cursor = "0", signal) {
    signal?.throwIfAborted()
    const result = snapshot(sessionId)
    if (result.cursor !== cursor || readerCount >= maxReaders) return result
    return new Promise((resolve, reject) => {
      const pending = readers.get(sessionId) ?? { listeners: new Set() }
      readers.set(sessionId, pending)
      readerCount++
      const finish = result => {
        cleanup()
        resolve(result)
      }
      const abort = () => {
        cleanup()
        reject(signal.reason)
      }
      const timeout = setTimeout(() => finish(snapshot(sessionId)), 5000)
      function cleanup() {
        clearTimeout(timeout)
        signal?.removeEventListener("abort", abort)
        pending.listeners.delete(finish)
        readerCount--
        if (!pending.listeners.size) {
          clearTimeout(pending.timer)
          readers.delete(sessionId)
        }
      }
      pending.listeners.add(finish)
      signal?.addEventListener("abort", abort, { once: true })
    })
  }

  return { accept, read }
}

export function chatChangePlugin(env, owner, live, settled, rootOf) {
  return Plugin.define({
    id: "openwork-chat-changes",
    async setup(ctx) {
      const headers = callbackHeaders(env, owner)
      if ((!headers && !live) || !ctx.event?.subscribe) return
      const types = [...new Set([...(headers ? updates : []), ...(live ? liveEvents : [])])]
      const controller = new AbortController()
      const stream = ctx.event.subscribe({ types, signal: controller.signal })
      const endpoint = headers && new URL("/v1/internal/cloud-chats/changed", env.OPENWORK_CHAT_DEN_URL)
      async function notify(sessionId) {
        const response = await fetch(endpoint, {
          method: "POST", redirect: "manual", headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ sessionId }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
        })
        await response.body?.cancel()
      }
      async function listen() {
        for await (const event of stream) {
          if (liveEvents.has(event.type)) live?.accept(event)
          const sessionId = event.data?.sessionID
          if (terminalEvents.includes(event.type)) settled?.(sessionId)
          if (!endpoint || !updates.has(event.type) || typeof sessionId !== "string" ||
            !/^ses_[a-zA-Z0-9]{1,236}$/.test(sessionId)) continue
          // A slow invalidation must not block ingestion of native token or terminal events.
          const visible = event.type === "permission.asked" && rootOf ? rootOf(sessionId) : Promise.resolve(sessionId)
          void visible.then(notify).catch(() => {})
        }
      }
      void listen().catch(() => {})
      return () => controller.abort()
    },
  })
}
