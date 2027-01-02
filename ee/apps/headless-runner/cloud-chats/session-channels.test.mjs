import assert from "node:assert/strict"
import { test } from "node:test"
import { createSessionChannels } from "./session-channels.mjs"

const owner = "org_fixture:member_fixture"
const grant = { memberId: "member_fixture", pin: { id: "fixture-extension", revision: 1, digest: "a".repeat(64) } }
const channelId = "b".repeat(64)
const humanId = `msg_${"c".repeat(32)}`
const ordinaryId = `msg_${"d".repeat(32)}`
const [lead, reviewer, analyst, outsider] = ["lead", "reviewer", "analyst", "outsider"].map((id, index) => ({
  id, ref: String(index + 1).repeat(64), name: id.toUpperCase(), sessionId: `ses_${id}`,
}))
const participants = [lead, reviewer, analyst]

function memoryStorage() {
  let records = new Map()
  let tail = Promise.resolve()
  const access = data => ({
    async get(key) {
      if (Array.isArray(key)) return structuredClone(new Map(key.filter(k => data.has(k)).map(k => [k, data.get(k)])))
      return structuredClone(data.get(key))
    },
    async put(key, value) {
      for (const [k, v] of typeof key === "string" ? [[key, value]] : Object.entries(key)) {
        data.set(k, structuredClone(v))
      }
    },
    async delete(key) {
      if (Array.isArray(key)) return key.filter(k => data.delete(k)).length
      return data.delete(key)
    },
    async list({ prefix = "" } = {}) {
      return structuredClone(new Map([...data].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b))))
    },
  })
  const enqueue = run => {
    const pending = tail.then(run)
    tail = pending.catch(() => {})
    return pending
  }
  return {
    get: key => enqueue(() => access(records).get(key)),
    put: (key, value) => enqueue(() => access(records).put(key, value)),
    delete: key => enqueue(() => access(records).delete(key)),
    list: options => enqueue(() => access(records).list(options)),
    transaction: run => enqueue(async () => {
      const copy = structuredClone(records)
      const result = await run(access(copy))
      records = copy
      return result
    }),
  }
}

function harness() {
  const storage = memoryStorage()
  const deliveries = []
  const runs = new Map()
  const signal = new AbortController().signal
  let allowed = true
  const runKey = (sessionId, messageId) => `${sessionId}:${messageId}`
  const restart = (cellOwner = owner) => createSessionChannels({
    storage,
    owner: cellOwner,
    authorize: async () => allowed,
    async deliver(turn) {
      deliveries.push(structuredClone(turn))
      runs.set(runKey(turn.sessionId, turn.messageId), "queued")
      return { queued: true, position: 1 }
    },
    async status(sessionId, messageId) { return runs.get(runKey(sessionId, messageId)) ?? null },
  })
  let channels = restart()
  const request = (op, fields = {}) => channels.request({ op, id: channelId, grant, ...fields })
  return {
    get channels() { return channels },
    deliveries,
    restart() { channels = restart() },
    otherOwner: () => restart("org_other:member_fixture"),
    revoke() { allowed = false },
    setStatus(participant, messageId, status) { runs.set(runKey(participant.sessionId, messageId), status) },
    request,
    open: (confirm = true) => request("channelOpen", { participants, ...(confirm ? { confirm } : {}) }),
    read: (after = 0) => request("channelRead", { after }),
    start: (participant = lead) => request("send", { sessionId: participant.sessionId, messageId: humanId, text: "Human task" }),
    check: (participant, messageId) => channels.check(participant.sessionId, messageId),
    scope: (participant, messageId) => channels.scope(participant.sessionId, messageId),
    ask: (from, parent, to, requestId = "ask-1", text = "Please verify this figure.\nUse the supplied source.") =>
      channels.send(from.sessionId, parent, { to: to.id, text, requestId }, signal),
    reply: (from, parent, inReplyTo, requestId = "reply-1") =>
      channels.send(from.sessionId, parent, { inReplyTo, text: "Verified.", requestId }, signal),
  }
}

async function begin(h) {
  assert.equal((await h.open()).approved, true)
  await h.start()
  h.setStatus(lead, humanId, "running")
}

const deniedOrUnavailable = error => [403, 409].includes(error.status)

test("routes only approved turns to exact participants, with raw text and trusted attribution", async () => {
  const h = harness()
  const preview = await h.open(false)
  assert.equal(preview.approved, false)
  await assert.rejects(h.start(), deniedOrUnavailable)
  assert.deepEqual(h.deliveries, [])

  await begin(h)
  assert.equal((await h.open(false)).approved, true)
  assert.deepEqual(h.deliveries[0], { sessionId: lead.sessionId, messageId: humanId, text: "Human task" })
  assert.equal(await h.scope(lead, ordinaryId), null)
  assert.equal(await h.scope(reviewer, humanId), null)
  assert.equal(await h.scope(outsider, humanId), null)
  const scope = await h.scope(lead, humanId)
  assert.equal(scope.self.id, lead.id)
  assert.deepEqual(scope.peers.map(peer => peer.id).sort(), [analyst.id, reviewer.id])
  assert.equal(scope.canSend, true)
  for (const participant of [scope.self, ...scope.peers]) assert.ok(!Object.hasOwn(participant, "sessionId"))
  await assert.rejects(h.start(outsider), deniedOrUnavailable)
  await assert.rejects(h.ask(outsider, humanId, reviewer))
  await assert.rejects(h.ask(lead, ordinaryId, reviewer))
  await assert.rejects(h.ask(lead, humanId, outsider))
  await assert.rejects(h.ask(lead, humanId, { id: reviewer.name }))

  const text = "Exact text only.\nDo not append private context."
  const sent = await h.ask(lead, humanId, reviewer, "ask-1", text)
  assert.match(sent.id, /^msg_[a-f0-9]{32}$/)
  assert.deepEqual(h.deliveries.slice(1), [{
    sessionId: reviewer.sessionId, messageId: sent.id, text, peer: { from: lead.name, to: reviewer.name },
  }])
  assert.equal(await h.check(reviewer, sent.id), true)
  assert.equal(await h.check(analyst, sent.id), false)
  assert.equal(await h.scope(analyst, sent.id), null)
  assert.equal(await h.scope(lead, sent.id), null)
  const history = await h.read()
  assert.equal(history.messages.length, 1)
  assert.deepEqual(Object.keys(history.messages[0]).sort(), ["at", "from", "id", "sequence", "state", "text", "to"])
  assert.equal(history.messages[0].text, text)
})

test("an authorization callback alone does not let another grant, channel, or owner read or use an exchange", async () => {
  const h = harness()
  await begin(h)
  const sent = await h.ask(lead, humanId, reviewer)
  for (const wrong of [
    { ...grant, memberId: "member_other" },
    ...[{ id: "other-extension" }, { revision: 2 }, { digest: "0".repeat(64) }].map(pin => ({ ...grant, pin: { ...grant.pin, ...pin } })),
  ]) {
    await assert.rejects(h.request("channelRead", { grant: wrong }), deniedOrUnavailable)
    await assert.rejects(h.request("channelStop", { grant: wrong }), deniedOrUnavailable)
    await assert.rejects(h.request("send", {
      grant: wrong, sessionId: lead.sessionId, messageId: ordinaryId, text: "Unapproved text",
    }), deniedOrUnavailable)
  }
  const otherChannel = "1".repeat(64)
  await h.request("channelOpen", { id: otherChannel, participants, confirm: true })
  assert.deepEqual((await h.request("channelRead", { id: otherChannel })).messages, [])
  const otherOwner = h.otherOwner()
  assert.equal(await otherOwner.scope(reviewer.sessionId, sent.id), null)
  assert.equal(await otherOwner.check(lead.sessionId, humanId), false)
  await assert.rejects(otherOwner.request({ op: "channelRead", id: channelId, grant }), deniedOrUnavailable)
  assert.equal((await h.read()).messages[0].id, sent.id)
  assert.equal(h.deliveries.length, 2)
})

test("deduplicates human and peer requests across store restart", async () => {
  const h = harness()
  await begin(h)
  const first = await h.ask(lead, humanId, reviewer)
  h.restart()
  assert.equal((await h.open(false)).approved, true)
  await h.start()
  const replay = await h.ask(lead, humanId, reviewer)
  assert.equal(replay.id, first.id)
  assert.deepEqual(h.deliveries.map(turn => turn.messageId), [humanId, first.id])
  assert.deepEqual((await h.read()).messages.map(message => message.id), [first.id])
})

test("rejects ancestor loops and allows only an explicit reply from the bound incoming turn", async () => {
  const h = harness()
  await begin(h)
  const first = await h.ask(lead, humanId, reviewer)
  h.setStatus(reviewer, first.id, "running")
  assert.equal((await h.scope(reviewer, first.id)).replyTo, first.id)
  assert.deepEqual((await h.scope(reviewer, first.id)).askable, [analyst.id])
  assert.equal((await h.scope(reviewer, first.id)).replyRecipient, lead.id)
  assert.equal((await h.scope(reviewer, first.id)).incoming.id, first.id)
  await assert.rejects(h.ask(reviewer, first.id, lead))
  await assert.rejects(h.reply(analyst, first.id, first.id))

  const nested = await h.ask(reviewer, first.id, analyst, "nested")
  h.setStatus(analyst, nested.id, "running")
  await assert.rejects(h.ask(analyst, nested.id, lead))
  await assert.rejects(h.ask(analyst, nested.id, reviewer))
  await assert.rejects(h.reply(analyst, nested.id, first.id))
  const nestedReply = await h.reply(analyst, nested.id, nested.id)
  h.setStatus(reviewer, nestedReply.id, "running")
  assert.equal(h.deliveries.at(-1).sessionId, reviewer.sessionId)
  assert.equal(h.deliveries.at(-1).peer.inReplyTo, nested.id)
  // This response resumes the reviewer's original request from the lead.
  assert.equal((await h.scope(reviewer, nestedReply.id))?.replyTo, first.id)
  assert.equal((await h.scope(reviewer, nestedReply.id))?.replyRecipient, lead.id)
  assert.deepEqual((await h.scope(reviewer, nestedReply.id))?.askable, [])
  await assert.rejects(h.reply(reviewer, nestedReply.id, nestedReply.id))

  const returning = await h.reply(reviewer, nestedReply.id, first.id, "return-upstream")
  assert.equal(h.deliveries.at(-1).sessionId, lead.sessionId)
  assert.equal(h.deliveries.at(-1).peer.inReplyTo, first.id)
  assert.equal((await h.scope(lead, returning.id)).replyTo, undefined)
  await assert.rejects(h.reply(reviewer, first.id, first.id))
  assert.equal((await h.reply(reviewer, nestedReply.id, first.id, "return-upstream")).id, returning.id)
  // Completing a turn is not itself a reply; only explicit model sends appear in history.
  h.setStatus(lead, returning.id, "completed")
  assert.equal((await h.read()).messages.length, 4)
  assert.equal(h.deliveries.length, 5)
})

test("revocation denies new turns, history, and a previously queued dispatch", async () => {
  const h = harness()
  await begin(h)
  const pending = await h.ask(lead, humanId, reviewer)
  assert.equal(await h.check(reviewer, pending.id), true)
  h.revoke()
  h.restart()
  assert.equal(await h.check(reviewer, pending.id), false)
  assert.equal(await h.scope(lead, humanId), null)
  await assert.rejects(h.read(), deniedOrUnavailable)
  await assert.rejects(h.ask(lead, humanId, analyst, "after-revoke"))
  await assert.rejects(h.request("send", {
    sessionId: lead.sessionId, messageId: ordinaryId, text: "After revocation",
  }), deniedOrUnavailable)
  assert.equal(h.deliveries.length, 2)
})

test("a closed reply slot returns the original receipt only for the same call and never sends again", async () => {
  const h = harness()
  await begin(h)
  const { id } = await h.ask(lead, humanId, reviewer)
  const reply = await h.reply(reviewer, id, id)
  h.restart()
  assert.equal((await h.scope(reviewer, id)).replyTo, undefined)
  const args = { text: "Verified.", requestId: "reply-1" }
  const repeat = input => h.channels.replay(reviewer.sessionId, id, input)
  assert.deepEqual(await repeat(args), reply)
  assert.deepEqual(await repeat({ ...args, inReplyTo: id }), reply)
  assert.equal(await repeat({ ...args, text: "Changed." }), null)
  assert.equal(await repeat({ ...args, requestId: "reply-2" }), null)
  assert.equal(await repeat({ ...args, inReplyTo: ordinaryId }), null)
  assert.equal(await repeat({ ...args, to: lead.id }), null)
  h.revoke()
  assert.equal(await repeat(args), null)
  assert.equal(h.deliveries.length, 3)
})

test("stop is terminal across restart and reopen without erasing history", async () => {
  const h = harness()
  await begin(h)
  const pending = await h.ask(lead, humanId, reviewer)
  assert.equal((await h.request("channelStop")).stopped, true)
  h.restart()
  assert.equal((await h.open()).stopped, true)
  assert.equal(await h.check(reviewer, pending.id), false)
  assert.equal(await h.scope(lead, humanId), null)
  await assert.rejects(h.ask(lead, humanId, analyst, "after-stop"))
  await assert.rejects(h.request("send", {
    sessionId: lead.sessionId, messageId: ordinaryId, text: "After stop",
  }), deniedOrUnavailable)
  const history = await h.read()
  assert.equal(history.stopped, true)
  assert.deepEqual(history.messages.map(message => message.id), [pending.id])
  assert.equal(h.deliveries.length, 2)
})

test("concurrent sends produce one delivery per request and history pages without gaps or duplicates", async () => {
  const h = harness()
  await begin(h)
  const count = 43
  const send = index => h.ask(lead, humanId, reviewer, `parallel-${index}`, `Request ${index}`)
  const results = await Promise.all([...Array.from({ length: count }, (_, index) => send(index)), send(0)])
  const ids = results.slice(0, count).map(result => result.id)
  assert.equal(new Set(ids).size, count)
  assert.equal(results.at(-1).id, ids[0])
  assert.equal(h.deliveries.length, count + 1)
  h.setStatus(reviewer, ids[0], "completed")
  h.setStatus(reviewer, ids[1], "failed")
  h.restart()

  const messages = []
  let after = 0
  for (;;) {
    const page = await h.read(after)
    assert.equal(page.id, channelId)
    assert.equal(page.stopped, false)
    assert.ok(page.messages.length <= 40)
    messages.push(...page.messages)
    if (!page.more) break
    assert.ok(page.messages.length > 0 && messages.length < count)
    after = page.messages.at(-1).sequence
  }
  assert.deepEqual(messages.map(message => message.sequence), Array.from({ length: count }, (_, index) => index + 1))
  assert.deepEqual(new Set(messages.map(message => message.id)), new Set(ids))
  for (const [index, id] of ids.entries()) {
    const message = messages.find(entry => entry.id === id)
    assert.equal(message.text, `Request ${index}`)
    assert.equal(message.from, lead.id)
    assert.equal(message.to, reviewer.id)
    assert.ok(Number.isSafeInteger(message.at) && message.at > 0)
  }
  assert.equal(messages.find(message => message.id === ids[0]).state, "delivered")
  assert.equal(messages.find(message => message.id === ids[1]).state, "failed")
  const end = await h.read(messages.at(-1).sequence)
  assert.deepEqual(end.messages, [])
  assert.equal(end.more, false)
})

test("racing replies can create only one return turn for an incoming request", async () => {
  const h = harness()
  await begin(h)
  const first = await h.ask(lead, humanId, reviewer)
  h.setStatus(reviewer, first.id, "running")
  const attempts = await Promise.allSettled([
    h.reply(reviewer, first.id, first.id, "one"),
    h.reply(reviewer, first.id, first.id, "two"),
  ])
  assert.ok(attempts.some(result => result.status === "fulfilled"))
  const [reply] = h.deliveries.slice(2)
  assert.equal(h.deliveries.length, 3)
  assert.equal(reply.sessionId, lead.sessionId)
  assert.deepEqual(reply.peer, { from: reviewer.name, to: lead.name, inReplyTo: first.id })
  const { messages } = await h.read()
  assert.equal(messages.length, 2)
  assert.equal(messages[0].state, "replied")
  assert.equal(messages[1].id, reply.messageId)
  assert.equal(messages[1].inReplyTo, first.id)
})

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

async function recoveryHarness() {
  const storage = memoryStorage()
  const deliveries = []
  const runs = new Map()
  const queued = { queued: true, position: 1 }
  const h = { authorize: () => true, receipt: () => queued, deliveries, queued }
  h.restart = () => {
    h.channels = createSessionChannels({
      storage, owner, authorize: () => h.authorize(),
      async deliver(turn) {
        deliveries.push(structuredClone(turn))
        return h.receipt(turn)
      },
      async status(_sessionId, messageId) { return runs.get(messageId) ?? null },
    })
  }
  h.request = (op, fields = {}) => h.channels.request({ op, id: channelId, grant, ...fields })
  h.start = (text = "Human task") => h.request("send", { sessionId: lead.sessionId, messageId: humanId, text })
  h.ask = (fields = {}, signal) => h.channels.send(lead.sessionId, humanId, {
    to: reviewer.id, text: "Review this.", requestId: "ask", ...fields,
  }, signal)
  h.reply = (id, requestId = "reply") => h.channels.send(reviewer.sessionId, id, {
    inReplyTo: id, text: "Verified.", requestId,
  })
  h.setRunning = id => runs.set(id, "running")
  h.restart()
  await h.request("channelOpen", { participants, confirm: true })
  return h
}

test("a missing start receipt survives restart; only the exact prompt can reconcile it", async () => {
  const h = await recoveryHarness()
  h.receipt = turn => { h.setRunning(turn.messageId) }
  await assert.rejects(h.start(), { status: 503 })
  h.restart()
  await assert.rejects(h.start("Changed human task"), { status: 409 })
  assert.equal(h.deliveries.length, 1)
  h.receipt = () => ({ alreadyPresent: true })
  assert.deepEqual(await h.start(), { alreadyPresent: true })
  assert.deepEqual(h.deliveries, [h.deliveries[0], h.deliveries[0]])
  assert.deepEqual(await h.start(), { alreadyPresent: true })
  assert.equal(h.deliveries.length, 2)
})

test("the last uncertain ask can still be retried through the tool after restart, without a new send", async () => {
  const h = await recoveryHarness()
  await h.start()
  for (let index = 0; index < 63; index++) await h.ask({ requestId: `fill-${index}` })
  h.receipt = () => { throw new Error("Receipt missing") }
  await assert.rejects(h.ask(), { status: 503 })
  const last = h.deliveries.at(-1)
  h.restart()
  h.receipt = () => h.queued
  assert.equal((await h.channels.scope(lead.sessionId, humanId)).canSend, true)
  await assert.rejects(h.ask({ requestId: "extra" }), { status: 409 })
  await assert.rejects(h.ask({ text: "Another message." }), { status: 409 })
  assert.equal((await h.ask()).id, last.messageId)
  assert.deepEqual(h.deliveries.slice(64), [last, last])
  assert.equal((await h.channels.scope(lead.sessionId, humanId)).canSend, false)
  const replay = await h.channels.replay(lead.sessionId, humanId, { to: reviewer.id, text: last.text, requestId: "ask" })
  assert.equal(replay?.id, last.messageId)
  assert.equal(h.deliveries.length, 66)
})

test("a full recipient queue is visible as a failure and an exact retry recovers the same message", async () => {
  const h = await recoveryHarness()
  await h.start()
  h.receipt = () => { throw Object.assign(new Error("Queue full"), { status: 409, code: "cloud_run_queue_full" }) }
  await assert.rejects(h.ask(), { status: 503 })
  const [{ id, state }] = (await h.request("channelRead")).messages
  assert.equal(state, "failed")
  h.restart()
  h.receipt = () => h.queued
  assert.deepEqual(await h.ask(), { id, state: "queued" })
  assert.deepEqual((await h.request("channelRead")).messages.map(m => [m.id, m.state]), [[id, "queued"]])
  assert.equal(h.deliveries.length, 3)
  assert.deepEqual(h.deliveries[2], h.deliveries[1])
})

test("an unavailable recipient shows a failed message and never redirects the turn to another chat", async () => {
  const h = await recoveryHarness()
  await h.start()
  h.receipt = () => { throw Object.assign(new Error("Unavailable"), { status: 404 }) }
  await assert.rejects(h.ask(), { status: 409 })
  h.restart()
  h.receipt = () => h.queued
  await assert.rejects(h.ask(), { status: 409 })
  await h.ask({ requestId: "new-attempt" })
  assert.deepEqual((await h.request("channelRead")).messages.map(m => [m.to, m.state]),
    [[reviewer.id, "failed"], [reviewer.id, "queued"]])
  assert.equal(h.deliveries.length, 3)
  assert.equal(h.deliveries[2].sessionId, reviewer.sessionId)
})

test("a cancelled response never labels a request as answered", async () => {
  const h = harness()
  await begin(h)
  const first = await h.ask(lead, humanId, reviewer)
  h.setStatus(reviewer, first.id, "completed")
  const response = await h.reply(reviewer, first.id, first.id)
  h.setStatus(lead, response.id, "cancelled")
  assert.deepEqual((await h.read()).messages.map(message => message.state), ["delivered", "failed"])
})

test("an uncertain reply keeps its slot and can be retried at the budget limit by two callers", { timeout: 5000 }, async () => {
  const h = await recoveryHarness()
  await h.start()
  const { id } = await h.ask()
  h.setRunning(id)
  h.receipt = async () => { throw new Error("Connection dropped before receipt") }
  await assert.rejects(h.reply(id), { status: 503 })
  const attempted = h.deliveries.at(-1)
  h.restart()
  assert.equal((await h.channels.scope(reviewer.sessionId, id)).replyTo, id)
  h.receipt = () => h.queued
  await assert.rejects(h.reply(id, "different-reply"), { status: 409 })
  await assert.rejects(h.ask({ text: "Changed text." }), { status: 409 })
  await assert.rejects(h.ask({ to: analyst.id }), { status: 409 })
  assert.equal(h.deliveries.length, 3)
  for (let index = 0; index < 62; index++) await h.ask({ requestId: `fill-${index}` })
  await assert.rejects(h.ask({ requestId: "over-budget" }), { status: 409 })
  assert.equal(h.deliveries.length, 65)

  const entered = deferred()
  const bothAuthorized = deferred()
  let authorizations = 0
  h.authorize = () => { if (++authorizations === 4) bothAuthorized.resolve(); return true }
  h.receipt = async () => { entered.resolve(); await bothAuthorized.promise; return h.queued }
  const first = h.reply(id)
  await entered.promise
  const results = await Promise.all([first, h.reply(id)])
  assert.deepEqual(results.map(result => result.id), [attempted.messageId, attempted.messageId])
  assert.deepEqual(h.deliveries.slice(65), [attempted])
  const { messages } = await h.request("channelRead")
  assert.equal(messages[0].state, "replied")
  assert.equal(messages[1].id, attempted.messageId)
  assert.deepEqual((await h.request("channelRead", { after: 64 })).messages, [])
})

for (const interruption of ["Stop", "revocation", "abort"]) {
  test(`${interruption} while authorizing a reserved peer turn prevents delivery`, { timeout: 5000 }, async () => {
    const h = await recoveryHarness()
    await h.start()
    const arrived = deferred()
    const decision = deferred()
    const controller = new AbortController()
    const cancelled = new Error("Caller cancelled")
    let calls = 0
    h.authorize = () => {
      if (++calls !== 2) return true
      arrived.resolve()
      return decision.promise
    }
    const sending = h.ask({}, controller.signal)
    const rejected = assert.rejects(sending, interruption === "abort" ? error => error === cancelled : deniedOrUnavailable)
    await arrived.promise
    if (interruption === "Stop") assert.equal((await h.request("channelStop")).stopped, true)
    if (interruption === "abort") controller.abort(cancelled)
    if (interruption === "revocation") h.authorize = () => false
    decision.resolve(interruption !== "revocation")
    await rejected
    assert.equal(h.deliveries.length, 1)
    h.restart()
    if (interruption === "abort") {
      const { messages: [reserved] } = await h.request("channelRead")
      assert.equal((await h.ask()).id, reserved.id)
      assert.equal(h.deliveries.length, 2)
    } else {
      await assert.rejects(h.ask(), deniedOrUnavailable)
      assert.equal(h.deliveries.length, 1)
    }
  })
}
