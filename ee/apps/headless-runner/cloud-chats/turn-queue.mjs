const maxTurns = 20
const maxBytes = 64 * 1024 * 1024
const chunkSize = 64 * 1024
const encoder = new TextEncoder()

export function queueAdmission(entries, payload, delivery) {
  const { text, ...body } = payload
  const projection = encoder.encode(text)
  const encoded = encoder.encode(JSON.stringify(body))
  const bytes = encoded.byteLength + projection.byteLength + (payload.originalBytes ?? 0)
  if (entries.length >= maxTurns || bytes + entries.reduce((sum, entry) => sum + entry.pending.bytes, 0) > maxBytes) {
    throw Object.assign(new Error("The Cloud chat queue is full. Wait for a turn to finish or remove a queued message."), {
      status: 409, code: "cloud_run_queue_full",
    })
  }
  const chunks = Math.ceil(encoded.byteLength / chunkSize)
  const receipt = delivery === "steer" ? { steered: true } : { queued: true, position: entries.length + 1 }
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

export function readQueuedText(tx, key, pending) {
  return readChunks(tx, `${key}:text`, pending.textChunks)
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
