const maxTurns = 20
const maxBytes = 64 * 1024 * 1024
const chunkSize = 64 * 1024
const encoder = new TextEncoder()

export function queueAdmission(entries, payload, delivery) {
  const { text, ...body } = payload
  const projection = encoder.encode(JSON.stringify(text))
  const encoded = encoder.encode(JSON.stringify(body))
  const bytes = encoded.byteLength + projection.byteLength + (payload.originalBytes ?? 0)
  if (entries.length >= maxTurns || bytes + entries.reduce((sum, entry) => sum + entry.pending.bytes, 0) > maxBytes) {
    throw Object.assign(new Error("The Cloud chat queue is full. Wait for a turn to finish or remove a queued message."), {
      status: 409, code: "cloud_run_queue_full",
    })
  }
  const chunks = Math.ceil(encoded.byteLength / chunkSize)
  const position = entries.filter(entry => !entry.dispatchAttempted && !entry.pending.held).length + 1
  const receipt = delivery === "steer" ? { steered: true } : { queued: true, position }
  return { encoded, projection, pending: { delivery, bytes, chunks, textChunks: Math.ceil(projection.byteLength / chunkSize), files: payload.visibleFiles }, receipt }
}

export async function saveQueuedPayload(tx, key, encoded) {
  for (let offset = 0; offset < encoded.byteLength; offset += chunkSize) {
    await tx.put(`${key}:payload:${offset / chunkSize}`, encoded.slice(offset, offset + chunkSize))
  }
}

async function readChunks(tx, key, count) {
  const decoder = new TextDecoder()
  const parts = []
  for (let index = 0; index < count; index++) {
    const chunk = await tx.get(`${key}:payload:${index}`)
    if (!(chunk instanceof Uint8Array)) throw new Error("This queued message could not be restored.")
    parts.push(decoder.decode(chunk, { stream: true }))
  }
  parts.push(decoder.decode())
  return parts.join("")
}

export async function readQueuedText(tx, key, pending) {
  return JSON.parse(await readChunks(tx, `${key}:text`, pending.textChunks))
}

export async function readQueuedPayload(tx, key, pending) {
  const [text, body] = await Promise.all([readQueuedText(tx, key, pending), readChunks(tx, key, pending.chunks)])
  return { ...JSON.parse(body), text }
}

export async function clearQueuedPayload(tx, key, pending) {
  if (!pending) return
  for (let index = 0; index < pending.chunks; index++) await tx.delete(`${key}:payload:${index}`)
  for (let index = 0; index < pending.textChunks; index++) await tx.delete(`${key}:text:payload:${index}`)
}

export function queueOrder(entries) {
  return entries.slice().sort((a, b) => Number(b.pending.delivery === "steer") - Number(a.pending.delivery === "steer"))
}

export function inboxItem({ run, pending, text }) {
  return {
    id: run.messageId, sessionID: run.sessionId, time: { created: new Date(run.createdAt).toISOString() },
    type: "user", delivery: pending.delivery,
    ...(pending.held ? { status: "held", reason: "binding_changed" } : {}),
    payload: { text, files: pending.files },
  }
}

export function inboxEvent(type, run, item) {
  return {
    type: `session.inbox.${type}`, created: Date.now(),
    data: { sessionID: run.sessionId, inboxID: run.messageId, ...(item ? { item } : {}) },
  }
}

export function createQueueEvents() {
  const listeners = new Set()
  return {
    publish(event) {
      for (const listener of listeners) listener(event)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export async function reconcileQueuedTurns({ runs, sessionId, state, interrupted, message, outcome, snapshot }) {
  const stale = interrupted && !state.executing
  await runs.reconcileAll(sessionId, async (run, entry) => {
    if (entry.pending && !entry.dispatchAttempted) return null
    if (state.inbox.some(item => item.id === run.messageId)) return null
    const promoted = await message(run.messageId)
    if (!stale && state.waiting) return promoted ? "waiting" : null
    if (!stale && state.running) return promoted ? "running" : null
    if (promoted) {
      return await outcome(run.messageId) ?? { status: "cancelled", reason: stale ? "cell_restarted" : "interrupted" }
    }
    const active = await runs.active(sessionId)
    if (active?.messageId === run.messageId) {
      if (stale) return { status: "cancelled", reason: "cell_restarted" }
      const latest = await snapshot()
      if (!latest.running && !latest.waiting && !latest.inbox.length) await runs.recoverIdle(sessionId, run.messageId)
    }
    return null
  })
}

export async function drainQueuedTurns({ sessionId, runs, bindings, snapshot, reconcile, resume, submit, publish }) {
  if (!await runs.isDraining(sessionId) || await runs.clearDrainIfIdle(sessionId)) return
  const state = await snapshot()
  await reconcile(state)
  if (state.running || state.waiting) return
  if (state.inbox.length) {
    const active = await runs.active(sessionId)
    const item = state.inbox.find(item => item.id === active?.messageId && item.type === "user")
    if (item) await resume(item)
    return
  }
  const binding = await bindings.get(sessionId)
  for (const entry of await runs.queue(sessionId)) {
    if (entry.pending.held) continue
    const { run } = entry
    if (run.bindingRevision !== binding.revision) {
      const held = await runs.hold(sessionId, run.messageId)
      if (held) publish(inboxEvent("enqueued", run, inboxItem(held)))
      continue
    }
    const payload = await runs.readPending(sessionId, run.messageId)
    if (!payload) return
    const accepted = await submit(run.messageId, payload)
    if (accepted || (await runs.get(sessionId, run.messageId))?.status === "unknown") return
    publish(inboxEvent("cancelled", run))
  }
  await runs.clearDrainIfIdle(sessionId)
}
