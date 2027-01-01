import { originalsPrefix, putOriginals, removeOriginals } from "./attachments.mjs"
import { clearPrefix } from "./clear-prefix.mjs"
import { drainPrefix } from "./queue-alarm.mjs"
import { persistentVariant } from "./persistent.mjs"
import { clearQueuedPayload, queueAdmission, queueOrder, readQueuedPayload, readQueuedText, saveQueuedPayload } from "./turn-queue.mjs"

const ownerPattern = /^[a-zA-Z0-9_-]{1,128}:[a-zA-Z0-9_-]{1,128}$/
const sessionPattern = /^ses_[a-zA-Z0-9]{1,236}$/
const messagePattern = /^msg_[a-zA-Z0-9_-]{1,236}$/
const unsettledStatuses = ["queued", "running", "waiting", "unknown"]
const settled = ["completed", "failed", "cancelled"]
const maxUnsettled = 50
const encoder = new TextEncoder()

function validateId(pattern, id) {
  if (typeof id !== "string" || !pattern.test(id)) {
    throw Object.assign(new Error("Invalid Cloud run ID."), { status: 400 })
  }
}

function canTransition(from, to) {
  return unsettledStatuses.includes(from) && (settled.includes(to) || unsettledStatuses.indexOf(to) > unsettledStatuses.indexOf(from))
}

async function hashPayload(payload) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(payload)))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")
}

async function hashRequest(key, prompt, files, agent, promptContext, modelId, delivery, modelVariant) {
  if (modelVariant !== undefined) key = await hashPayload([key, "modelVariant", modelVariant])
  if (delivery === "steer") key = await hashPayload([key, "delivery", delivery])
  if (promptContext !== undefined) key = await hashPayload([key, promptContext])
  const model = modelId === undefined ? [] : [modelId]
  if (files === undefined && agent === undefined) return hashPayload([key, prompt, ...model])
  if ((files !== undefined && !Array.isArray(files)) ||
    (agent !== undefined && agent !== "build" && agent !== "plan")) {
    throw Object.assign(new Error("Invalid Cloud run request."), { status: 400 })
  }
  // Hash each file in order, using fixed field positions and no combined copy of the file data.
  const fileHashes = files === undefined ? null : []
  if (fileHashes) {
    for (const file of files) {
      if (typeof file?.name !== "string" || typeof file.mime !== "string" || typeof file.data !== "string") {
        throw Object.assign(new Error("Invalid Cloud run request."), { status: 400 })
      }
      fileHashes.push(await hashPayload(file.path === undefined ? [file.name, file.mime, file.data] : [file.name, file.mime, file.data, file.path]))
    }
  }
  return hashPayload([key, prompt, fileHashes, agent ?? null, ...model])
}

export function createRunStore(storage, owner, scheduleDrain) {
  validateId(ownerPattern, owner)
  const [organizationId, userId] = owner.split(":")
  const prefix = sessionId => {
    validateId(sessionPattern, sessionId)
    return `cloud-chat:run:${owner}:${sessionId}:`
  }
  const messageKey = (sessionPrefix, messageId) => {
    validateId(messagePattern, messageId)
    return `${sessionPrefix}message:${messageId}`
  }

  async function admit({ conversation, messageId, prompt, binding, files, agent, promptContext, modelId, modelVariant, delivery = "queue", pendingPayload, originals, deferSteerReceipt = false, queueOnly = false, continueAfterMessageId }) {
    if (conversation?.organizationId !== organizationId || conversation.createdBy !== userId ||
      conversation.visibility !== "private") {
      throw Object.assign(new Error("Cloud chat not found."), { status: 404 })
    }
    const { id: conversationId, nativeSessionId: sessionId } = conversation
    const sessionPrefix = prefix(sessionId)
    const key = messageKey(sessionPrefix, messageId)
    const { computerId = null, label: computerLabel = null, revision: bindingRevision = null, folder = null } = binding ?? {}
    if (typeof prompt !== "string" || typeof conversationId !== "string" || !conversationId ||
      (delivery !== "queue" && delivery !== "steer") ||
      (modelId !== undefined && (typeof modelId !== "string" || !modelId.trim())) ||
      (modelVariant !== undefined && (!modelId || !persistentVariant(modelVariant))) ||
      [computerId, computerLabel, bindingRevision, folder].some(value => value !== null && typeof value !== "string")) {
      throw Object.assign(new Error("Invalid Cloud run request."), { status: 400 })
    }
    const requestKey = continueAfterMessageId ? await hashPayload([key, "continue", continueAfterMessageId]) : key
    const hash = await hashRequest(requestKey, prompt, files, agent, promptContext, modelId, delivery, modelVariant)
    return storage.transaction(async tx => {
      const existing = await tx.get(key)
      if (existing) {
        if (existing.hash !== hash || existing.run.conversationId !== conversationId) {
          throw Object.assign(new Error("This message ID belongs to a different Cloud run request."), {
            status: 409, code: "cloud_run_message_conflict",
          })
        }
        return {
          run: existing.run, duplicate: true,
          ...(existing.steerUnconfirmed ? { steerUnconfirmed: true } : existing.receipt ? { receipt: existing.receipt } : {}),
        }
      }
      const unsettled = await tx.list({ prefix: `${sessionPrefix}unsettled:`, limit: maxUnsettled })
      if (unsettled.size >= maxUnsettled) {
        throw Object.assign(new Error("The Cloud chat queue is full. Wait for a turn to finish before sending another message."), {
          status: 409, code: "cloud_run_queue_full",
        })
      }
      const sequenceKey = `${sessionPrefix}sequence`
      const sequence = ((await tx.get(sequenceKey)) ?? 0) + 1
      const order = String(sequence).padStart(16, "0")
      const run = {
        id: `run_${crypto.randomUUID()}`, conversationId, sessionId, messageId,
        requestedBy: userId, computerId, computerLabel, bindingRevision, folder,
        ...(modelId === undefined ? {} : { modelId }),
        status: "queued", createdAt: Date.now(),
      }
      const queued = pendingPayload && queueAdmission(await pendingEntries(tx, unsettled), pendingPayload, queueOnly ? "queue" : delivery)
      const receipt = queued && { ...queued.receipt, messageId }
      if (queued) {
        await saveQueuedPayload(tx, key, queued.encoded)
        await saveQueuedPayload(tx, `${key}:text`, queued.projection)
        await putOriginals(tx, sessionId, messageId, originals)
        await tx.put(drainPrefix + sessionId, true)
        await scheduleDrain?.(tx)
      }
      await tx.put(sequenceKey, sequence)
      await tx.put(key, { hash, order, run, fileCount: files?.length ?? 0, ...(modelVariant ? { modelVariant } : {}), dispatchAttempted: false,
        ...(queued ? { pending: queued.pending, receipt } : {}), ...(deferSteerReceipt ? { steerUnconfirmed: true } : {}) })
      await tx.put(`${sessionPrefix}history:${order}`, key)
      await tx.put(`${sessionPrefix}unsettled:${order}`, key)
      return { run, duplicate: false, ...(receipt && !deferSteerReceipt ? { receipt } : {}) }
    })
  }

  async function confirmSteer(sessionId, messageId) {
    const key = messageKey(prefix(sessionId), messageId)
    return storage.transaction(async tx => {
      const entry = await tx.get(key)
      if (!entry?.steerUnconfirmed || entry.run.status === "failed" || !entry.dispatchAttempted) return null
      await tx.put(key, { ...entry, steerUnconfirmed: false })
      return entry.receipt
    })
  }

  async function get(sessionId, messageId) {
    return (await storage.get(messageKey(prefix(sessionId), messageId)))?.run ?? null
  }

  async function resumableFileCount(sessionId, messageId) {
    const start = prefix(sessionId)
    const key = messageKey(start, messageId)
    return storage.transaction(async tx => {
      const recent = await tx.list({ prefix: `${start}history:`, reverse: true, limit: 1 })
      if (recent.values().next().value !== key) return null
      const entry = await tx.get(key)
      if (entry?.run.status !== "completed" || entry.run.computerId !== null) return null
      return entry.fileCount ?? null
    })
  }

  async function indexedRuns(sessionId, index, limit, reverse) {
    const indexPrefix = `${prefix(sessionId)}${index}:`
    return storage.transaction(async tx => {
      const entries = await tx.list({ prefix: indexPrefix, reverse, limit })
      return Promise.all(Array.from(entries.values(), async key => (await tx.get(key)).run))
    })
  }

  async function list(sessionId) {
    return { runs: await indexedRuns(sessionId, "history", 100, true) }
  }

  async function unsettled(sessionId) {
    return indexedRuns(sessionId, "unsettled", maxUnsettled, false)
  }

  async function pendingEntries(tx, entries) {
    const records = await Promise.all(Array.from(entries.values(), key => tx.get(key)))
    return records.filter(entry => entry?.pending)
  }

  async function outstanding(sessionId) {
    return storage.transaction(async tx => {
      const entries = await tx.list({ prefix: `${prefix(sessionId)}unsettled:`, limit: maxUnsettled })
      return Promise.all(Array.from(entries.values(), key => tx.get(key)))
    })
  }

  async function queue(sessionId, withText = false) {
    return storage.transaction(async tx => {
      const sessionPrefix = prefix(sessionId)
      const entries = await tx.list({ prefix: `${sessionPrefix}unsettled:`, limit: maxUnsettled })
      const pending = queueOrder((await pendingEntries(tx, entries)).filter(entry => !entry.dispatchAttempted))
      if (!withText) return pending
      return Promise.all(pending.map(async entry => ({
        ...entry, text: await readQueuedText(tx, messageKey(sessionPrefix, entry.run.messageId), entry.pending),
      })))
    })
  }

  async function active(sessionId) {
    const runs = (await outstanding(sessionId)).filter(entry => !entry.pending || entry.dispatchAttempted).map(entry => entry.run)
    return runs.find(run => run.status !== "queued") ?? runs[0] ?? null
  }

  async function activePersistent(sessionId, messageId) {
    return (await outstanding(sessionId)).some(entry => entry.dispatchAttempted && persistentVariant(entry.modelVariant) &&
      (messageId === undefined || entry.run.messageId === messageId))
  }

  async function readPending(sessionId, messageId) {
    const key = messageKey(prefix(sessionId), messageId)
    return storage.transaction(async tx => {
      const entry = await tx.get(key)
      return entry?.pending && !entry.dispatchAttempted ? readQueuedPayload(tx, key, entry.pending) : null
    })
  }

  async function hold(sessionId, messageId) {
    const key = messageKey(prefix(sessionId), messageId)
    return storage.transaction(async tx => {
      const entry = await tx.get(key)
      if (!entry?.pending || entry.pending.held || entry.dispatchAttempted) return null
      const updated = { ...entry, pending: { ...entry.pending, held: true } }
      await tx.put(key, updated)
      return { ...updated, text: await readQueuedText(tx, key, updated.pending) }
    })
  }

  function isDraining(sessionId) {
    return storage.get(drainPrefix + sessionId)
  }

  async function clearDrainIfIdle(sessionId) {
    return storage.transaction(async tx => {
      const entries = await tx.list({ prefix: `${prefix(sessionId)}unsettled:`, limit: maxUnsettled })
      const pending = await pendingEntries(tx, entries)
      if (pending.some(entry => !entry.pending.held)) return false
      await tx.delete(drainPrefix + sessionId)
      return true
    })
  }

  async function drainSessions(after) {
    const entries = await storage.list({ prefix: drainPrefix, startAfter: after && drainPrefix + after, limit: 100 })
    return Array.from(entries.keys(), key => key.slice(drainPrefix.length))
  }

  async function reconcileAll(sessionId, observe) {
    for (const entry of await outstanding(sessionId)) {
      const status = await observe(entry.run, entry)
      if (status != null) await transition(sessionId, entry.run.messageId, typeof status === "string" ? status : status.status, status.reason)
    }
  }

  async function transition(sessionId, messageId, status, reason) {
    const sessionPrefix = prefix(sessionId)
    const key = messageKey(sessionPrefix, messageId)
    return storage.transaction(async tx => {
      const entry = await tx.get(key)
      if (!entry) return null
      if (!canTransition(entry.run.status, status)) return entry.run
      const run = { ...entry.run, status, ...(reason ? { reason } : {}) }
      const done = settled.includes(status)
      if (done && entry.pending) {
        if (!entry.dispatchAttempted) {
          const payload = await readQueuedPayload(tx, key, entry.pending)
          await removeOriginals(tx, sessionId, messageId, payload.manifest)
        }
        await clearQueuedPayload(tx, key, entry.pending)
      }
      await tx.put(key, { ...entry, run, ...(done ? { pending: undefined } : {}) })
      if (done) await tx.delete(`${sessionPrefix}unsettled:${entry.order}`)
      return run
    })
  }

  async function assign(sessionId, { computerId, label, revision, folder }) {
    if ([computerId, label, revision, folder].some(value => typeof value !== "string")) return
    const sessionPrefix = prefix(sessionId)
    await storage.transaction(async tx => {
      const pending = await tx.list({ prefix: `${sessionPrefix}unsettled:`, limit: maxUnsettled })
      for (const key of pending.values()) {
        const entry = await tx.get(key)
        if (!entry || (entry.pending && !entry.dispatchAttempted) || entry.run.computerId !== null || entry.run.bindingRevision !== null) continue
        await tx.put(key, { ...entry, run: { ...entry.run, computerId, computerLabel: label, bindingRevision: revision, folder } })
      }
    })
  }

  async function beginDispatch(sessionId, messageId) {
    const key = messageKey(prefix(sessionId), messageId)
    return storage.transaction(async tx => {
      const entry = await tx.get(key)
      // An absent bit is a legacy receipt: it may already have been forwarded.
      if (entry?.dispatchAttempted !== false || entry.run.status !== "queued" || entry.pending?.held) return false
      await tx.put(key, { ...entry, dispatchAttempted: true })
      return true
    })
  }

  // Call only under the session lock after native state shows no evidence of this turn.
  async function recoverIdle(sessionId, messageId) {
    const sessionPrefix = prefix(sessionId)
    const key = messageKey(sessionPrefix, messageId)
    return storage.transaction(async tx => {
      const entry = await tx.get(key)
      if (!entry) return null
      if (settled.includes(entry.run.status)) return entry.run
      const status = entry.dispatchAttempted === false ? "failed" : "unknown"
      const run = { ...entry.run, status }
      if (entry.pending) await clearQueuedPayload(tx, key, entry.pending)
      if (status !== entry.run.status || entry.pending) await tx.put(key, { ...entry, run, pending: undefined })
      await tx.delete(`${sessionPrefix}unsettled:${entry.order}`)
      return run
    })
  }

  async function remove(sessionId) {
    await clearPrefix(storage, prefix(sessionId))
    await clearPrefix(storage, originalsPrefix(sessionId))
    await storage.delete(drainPrefix + sessionId)
  }

  return { admit, confirmSteer, assign, get, list, resumableFileCount, unsettled, active, activePersistent, queue, readPending, hold, isDraining, clearDrainIfIdle, drainSessions, reconcileAll, transition, beginDispatch, recoverIdle, remove }
}
