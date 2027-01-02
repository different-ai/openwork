const pageSize = 40
const maxSends = 64
const handle = /^[a-z][a-z0-9_-]{0,47}$/
const peerId = /^msg_[a-f0-9]{32}$/
const invalidText = /[\ud800-\udfff\u0000]/u
const unavailable = () => fault(409, "Session channel is unavailable.")
const denied = () => fault(403, "Session channel access denied.")
const transient = () => fault(503, "Session channel delivery could not be confirmed. Retry with the same request ID.")
const grantKey = ({ memberId, pin }) => JSON.stringify([memberId, pin.id, pin.revision, pin.digest])
const publicParticipant = ({ id, ref, name, description }) => ({ id, ref, name, ...(description === undefined ? {} : { description }) })
const roster = participants => participants.map(p => ({ ...publicParticipant(p), sessionId: p.sessionId }))
  .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

function fault(status, message) {
  return Object.assign(new Error(message), { status })
}

async function digest(value) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("")
}

function modelInput(input) {
  const { to, inReplyTo, text, requestId } = input ?? {}
  if (!input || Object.keys(input).length !== 3 ||
    !(to === undefined && typeof inReplyTo === "string" && peerId.test(inReplyTo) ||
      inReplyTo === undefined && typeof to === "string" && handle.test(to)) ||
    typeof text !== "string" || text.length > 8000 || !text.trim() || invalidText.test(text) ||
    typeof requestId !== "string" || !requestId.trim() || requestId.length > 128) {
    throw fault(400, "Invalid peer message.")
  }
  return { to, inReplyTo, text, requestId }
}

export function createSessionChannels({ storage, owner, authorize, deliver, status }) {
  const prefix = `cloud-chat:channels:${JSON.stringify(owner)}:`
  const channelKey = id => `${prefix}channel:${id}`
  const orderKey = (id, n) => `${channelKey(id)}:history:${n}`
  const turnKey = (sessionId, messageId) => `${prefix}turn:${JSON.stringify([sessionId, messageId])}`
  const countKey = origin => `${origin}:count`
  const requestKeyFor = async (sessionId, messageId, requestId) =>
    `${turnKey(sessionId, messageId)}:request:${await digest(JSON.stringify(requestId))}`
  const inFlight = new Map()

  async function allowed(grant) {
    try { return await authorize(grant) === true } catch { return false }
  }

  function assertChannel(channel, grant) {
    if (!channel) throw unavailable()
    if (grantKey(channel.grant) !== grantKey(grant)) throw denied()
  }

  async function bound(store, sessionId, messageId) {
    const key = turnKey(sessionId, messageId)
    const turn = await store.get(key)
    if (!turn || turn.failure || turn.sessionId !== sessionId || turn.id !== messageId) return null
    const channel = await store.get(channelKey(turn.channelId))
    if (!channel || channel.stopped) return null
    const self = channel.participants.find(p => p.sessionId === sessionId && p.id === turn.to)
    return self ? { key, turn, channel, self } : null
  }

  async function live(sessionId, messageId) {
    const context = await bound(storage, sessionId, messageId)
    if (!context || !await allowed(context.channel.grant)) return null
    // Stop can land while the authorization callback is outstanding.
    return bound(storage, sessionId, messageId)
  }

  async function check(sessionId, messageId) {
    return !!await live(sessionId, messageId)
  }

  async function deliveryState(turn, stopped) {
    if (turn.failure) return "failed"
    let observed
    try { observed = await status(turn.sessionId, turn.id) } catch { /* Keep the last confirmed receipt. */ }
    if (observed === "failed" || observed === "cancelled") return stopped && observed === "cancelled" ? "stopped" : "failed"
    if (observed === "running" || observed === "waiting" || observed === "completed" ||
      (observed == null && typeof turn.receipt?.alreadyPresent === "boolean")) return "delivered"
    if (turn.queueFull && !turn.receipt && !observed && !stopped) return "failed"
    return stopped ? "stopped" : "queued"
  }

  async function view(turn, stopped) {
    const { id, sequence, from, to, text, at, inReplyTo, reply } = turn
    let state = await deliveryState(turn, stopped)
    if (reply) {
      const response = await storage.get(reply)
      if (response) {
        const replyState = await deliveryState(response, stopped)
        if (replyState === "delivered" || replyState === "queued" && response.receipt) state = "replied"
      }
    }
    return { id, sequence, from, to, text, at, ...(inReplyTo ? { inReplyTo } : {}), state }
  }

  async function replyTarget(store, context, allowRetry = false, underLimit = true) {
    if (!context.turn.replyTo) return null
    const original = await store.get(turnKey(context.self.sessionId, context.turn.replyTo))
    if (original?.channelId !== context.turn.channelId || original.to !== context.self.id ||
      original.inReplyTo || original.failure) return null
    if (!original.reply) return underLimit ? original : null
    if (!allowRetry) return null
    const reserved = await store.get(original.reply)
    return reserved?.replyParent === context.key && !reserved.receipt && !reserved.failure ? original : null
  }

  async function pendingRecipients(key) {
    const requests = await storage.list({ prefix: `${key}:request:`, limit: maxSends })
    const recipients = new Set()
    for (const target of requests.values()) {
      const request = await storage.get(target)
      if (request && !request.inReplyTo && !request.failure && !request.receipt) recipients.add(request.to)
    }
    return [...recipients]
  }

  async function scope(sessionId, messageId) {
    const context = await live(sessionId, messageId)
    if (!context) return null
    const { turn, channel, self } = context
    const peers = channel.participants.filter(p => p.id !== self.id)
    const underLimit = (await storage.get(countKey(turn.origin))) < maxSends
    const askable = underLimit ? peers.filter(p => !turn.visited.includes(p.id)).map(p => p.id) : await pendingRecipients(context.key)
    const original = await replyTarget(storage, context, true, underLimit)
    const incoming = turn.from ? await view(turn, false) : null
    if ((await storage.get(channelKey(turn.channelId))).stopped) return null
    return {
      self: publicParticipant(self), peers: peers.map(publicParticipant),
      canSend: askable.length > 0, askable,
      ...(original ? { replyTo: original.id, replyRecipient: original.from } : {}),
      ...(incoming ? { incoming } : {}),
    }
  }

  async function admitDelivery(key, turn, signal) {
    signal?.throwIfAborted()
    if (!await check(turn.sessionId, turn.id)) {
      const { failure } = await storage.get(key) ?? {}
      if (failure) throw fault(failure, "Session channel delivery failed.")
      throw denied()
    }
    signal?.throwIfAborted()
    const pending = inFlight.get(key)
    if (pending) return pending
    const task = (async () => {
      const saved = await storage.get(key)
      if (!saved) throw unavailable()
      if (saved.failure) throw fault(saved.failure, "Session channel delivery failed.")
      signal?.throwIfAborted()
      if ((await storage.get(channelKey(turn.channelId))).stopped) throw unavailable()
      signal?.throwIfAborted()
      if (saved.receipt) return saved.receipt
      try {
        const receipt = await deliver({ sessionId: turn.sessionId, messageId: turn.id, text: turn.text,
          ...(turn.peer ? { peer: turn.peer } : {}) })
        const result = receipt?.queued === true && Number.isSafeInteger(receipt.position) && receipt.position > 0
          ? { queued: true, position: receipt.position }
          : typeof receipt?.alreadyPresent === "boolean" ? { alreadyPresent: receipt.alreadyPresent } : null
        if (!result) throw transient()
        await storage.transaction(async tx => {
          const current = await tx.get(key)
          await tx.put(key, { ...current, receipt: result, queueFull: false })
        })
        return result
      } catch (cause) {
        if (cause?.code === "cloud_run_queue_full") {
          await storage.transaction(async tx => {
            const current = await tx.get(key)
            await tx.put(key, { ...current, queueFull: true })
          })
          throw fault(503, "The recipient’s queue is full. Retry later with the same request ID.")
        }
        if ([400, 403, 404, 409].includes(cause?.status)) {
          const code = cause.status === 404 ? 409 : cause.status
          await storage.transaction(async tx => {
            const current = await tx.get(key)
            await tx.put(key, { ...current, failure: code })
          })
          throw fault(code, "Session channel delivery failed.")
        }
        throw transient()
      }
    })()
    inFlight.set(key, task)
    try { return await task } finally { inFlight.delete(key) }
  }

  async function request(body) {
    const { op, id, grant } = body
    if (!await allowed(grant)) throw denied()
    const key = channelKey(id)
    if (op === "channelOpen") {
      const participants = roster(body.participants)
      return storage.transaction(async tx => {
        const current = await tx.get(key)
        if (current) {
          assertChannel(current, grant)
          if (JSON.stringify(current.participants) !== JSON.stringify(participants)) throw unavailable()
        } else if (body.confirm === true) {
          await tx.put(key, { grant, participants, stopped: false, sequence: 0 })
        }
        return { op, id, stopped: current?.stopped ?? false, approved: !!current || body.confirm === true, titles: [] }
      })
    }
    if (op === "channelStop") return storage.transaction(async tx => {
      const channel = await tx.get(key)
      assertChannel(channel, grant)
      if (!channel.stopped) await tx.put(key, { ...channel, stopped: true })
      return { op, stopped: true }
    })
    if (op === "channelRead") {
      const { channel, turns, more } = await storage.transaction(async tx => {
        const channel = await tx.get(key)
        assertChannel(channel, grant)
        const after = body.after ?? 0
        const remaining = Math.max(0, channel.sequence - after)
        const turns = await Promise.all(Array.from({ length: Math.min(pageSize, remaining) }, async (_, index) =>
          tx.get(await tx.get(orderKey(id, after + index + 1)))))
        return { channel, turns, more: remaining > pageSize }
      })
      const messages = await Promise.all(turns.map(turn => view(turn, channel.stopped)))
      const { stopped } = await storage.get(key)
      if (stopped && !channel.stopped) for (const message of messages) if (message.state === "queued") message.state = "stopped"
      return { op, id, stopped, messages, more }
    }
    if (op !== "send") throw fault(400, "Invalid session channel operation.")
    const { sessionId, messageId, text } = body
    const origin = turnKey(sessionId, messageId)
    const payload = await digest(text)
    const turn = await storage.transaction(async tx => {
      const channel = await tx.get(key)
      assertChannel(channel, grant)
      if (channel.stopped) throw unavailable()
      const participant = channel.participants.find(p => p.sessionId === sessionId)
      if (!participant) throw denied()
      const existing = await tx.get(origin)
      if (existing) {
        if (existing.channelId !== id || existing.payload !== payload) throw unavailable()
        return existing
      }
      const entry = { channelId: id, sessionId, id: messageId, to: participant.id, origin, payload, visited: [participant.id] }
      await tx.put(origin, entry)
      await tx.put(countKey(origin), 0)
      return entry
    })
    // The status/authorization index needs no second copy of the human's prompt.
    return admitDelivery(origin, { ...turn, text })
  }

  // A repeated call may arrive after the last send or the one reply closed its
  // tool slot. Only return the matching receipt; never admit or redeliver here.
  async function replay(sessionId, messageId, input, signal) {
    signal?.throwIfAborted()
    const context = await live(sessionId, messageId)
    if (!context || input.to === undefined && input.inReplyTo === undefined && !context.turn.replyTo) return null
    const { to, text, inReplyTo, requestId } = modelInput(input.to === undefined && input.inReplyTo === undefined
      ? { ...input, inReplyTo: context.turn.replyTo } : input)
    const key = await storage.get(await requestKeyFor(sessionId, messageId, requestId))
    const previous = key && await storage.get(key)
    if (!previous?.receipt || previous.failure || previous.text !== text || previous.inReplyTo !== inReplyTo ||
      (to !== undefined && previous.to !== to)) return null
    signal?.throwIfAborted()
    return { id: previous.id, state: (await view(previous, false)).state }
  }

  async function send(sessionId, messageId, input, signal) {
    signal?.throwIfAborted()
    const { to, inReplyTo, text, requestId } = modelInput(input)
    if (!await live(sessionId, messageId)) throw denied()
    const requestKey = await requestKeyFor(sessionId, messageId, requestId)
    const id = `msg_${crypto.randomUUID().replaceAll("-", "")}`
    const at = Date.now()
    signal?.throwIfAborted()
    const { key, turn } = await storage.transaction(async tx => {
      const context = await bound(tx, sessionId, messageId)
      if (!context) throw unavailable()
      const { self, channel, turn: parent } = context
      const old = await tx.get(requestKey)
      if (old) {
        const previous = await tx.get(old)
        if (previous.inReplyTo !== inReplyTo || (to !== undefined && previous.to !== to) || previous.text !== text) {
          throw fault(409, "This request ID belongs to a different peer message.")
        }
        return { key: old, turn: previous }
      }
      const count = await tx.get(countKey(parent.origin))
      if (!(count < maxSends)) throw unavailable()
      const previous = inReplyTo ? await replyTarget(tx, context) : null
      if (inReplyTo && previous?.id !== inReplyTo) throw unavailable()
      const target = channel.participants.find(p => p.id === (previous?.from ?? to))
      if (!target || target.id === self.id || !previous && parent.visited.includes(target.id)) throw unavailable()
      const sequence = channel.sequence + 1
      if (!Number.isSafeInteger(sequence)) throw unavailable()
      const turn = {
        channelId: parent.channelId, sessionId: target.sessionId, id, origin: parent.origin,
        sequence, from: self.id, to: target.id, text, at, inReplyTo,
        peer: { from: self.name, to: target.name, ...(inReplyTo ? { inReplyTo } : {}) },
        visited: previous ? parent.visited : [...parent.visited, target.id],
        // An explicit answer to a nested ask can continue the sender's earlier request.
        replyTo: previous ? previous.returnTo : id, returnTo: parent.replyTo,
        ...(previous ? { replyParent: context.key } : {}),
      }
      const key = turnKey(target.sessionId, id)
      if (await tx.get(key)) throw transient()
      await tx.put(key, turn)
      await tx.put(orderKey(parent.channelId, sequence), key)
      await tx.put(channelKey(parent.channelId), { ...channel, sequence })
      await tx.put(countKey(parent.origin), count + 1)
      await tx.put(requestKey, key)
      if (previous) await tx.put(turnKey(sessionId, previous.id), { ...previous, reply: key })
      return { key, turn }
    })
    await admitDelivery(key, turn, signal)
    const { stopped } = await storage.get(channelKey(turn.channelId))
    return { id: turn.id, state: (await view(await storage.get(key), stopped)).state }
  }

  return { request, scope, send, check, replay }
}
