import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { delimiter, join } from "node:path"
import { setImmediate as nextTurn } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { test } from "node:test"

const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  try {
    return nextResolve(specifier, context)
  } catch (error) {
    if (specifier !== "@opencode/plugin" || error.code !== "ERR_MODULE_NOT_FOUND") throw error
    for (const directory of (process.env.NODE_PATH ?? "").split(delimiter).filter(Boolean)) {
      try {
        const parentURL = pathToFileURL(join(directory, "changes.test.mjs")).href
        return nextResolve(specifier, { ...context, parentURL })
      } catch (failure) {
        if (failure.code !== "ERR_MODULE_NOT_FOUND") throw failure
      }
    }
    throw error
  }
} })
const { chatChangePlugin, createLiveReplies } = await import("./changes.mjs").finally(() => hook.deregister())

const sessionID = "ses_example"
const assistantMessageID = "msg_reply-1"
const empty = { cursor: "0", reply: null }
const event = (type, data = {}) => ({ type: `session.${type}`, data: { sessionID, ...data } })
const text = (type, data = {}) => event(`text.${type}`, { assistantMessageID, ordinal: 0, ...data })

test("coalesces waiting reads and returns accumulated assistant text immediately to an older cursor", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const live = createLiveReplies()
  let delivered = false
  const first = live.read(sessionID, "0").then(result => { delivered = true; return result })
  const second = live.read(sessionID, "0")
  live.accept(event("execution.started"))
  live.accept(text("started"))
  live.accept(text("delta", { delta: "First" }))
  t.mock.timers.tick(99)
  live.accept(text("delta", { delta: " words" }))
  const current = await live.read(sessionID, "0")
  assert.equal(delivered, false)
  assert.match(current.cursor, /^[a-zA-Z0-9_-]{1,80}$/)
  assert.deepEqual(current.reply, { messageId: assistantMessageID, text: "First words" })
  t.mock.timers.tick(1)
  assert.deepEqual(await first, current)
  assert.deepEqual(await second, current)
})

test("replaces deltas on end, joins ordered text parts, and excludes other event types and invalid IDs", async () => {
  const live = createLiveReplies()
  live.accept(text("delta", { delta: "tentative" }))
  live.accept(text("ended", { text: "Final " }))
  live.accept(event("reasoning.delta", { assistantMessageID, ordinal: 1, delta: "hidden" }))
  live.accept(event("tool.input.delta", { assistantMessageID, ordinal: 1, delta: "hidden" }))
  live.accept(text("ended", { ordinal: 1, assistantMessageID: "msg_!", text: "invalid" }))
  live.accept(text("started", { ordinal: 2 }))
  live.accept(text("delta", { ordinal: 2, delta: "answer" }))
  live.accept(text("delta", { delta: "late" }))
  assert.deepEqual((await live.read(sessionID, "0")).reply, { messageId: assistantMessageID, text: "Final answer" })
})

test("clears replies immediately on every terminal event and when a new execution starts", async () => {
  const live = createLiveReplies()
  for (const terminal of ["execution.succeeded", "execution.failed", "execution.interrupted", "execution.started"]) {
    live.accept(event("execution.started"))
    live.accept(text("delta", { delta: "Old reply" }))
    const { cursor } = await live.read(sessionID, "0")
    const pending = live.read(sessionID, cursor)
    live.accept(event(terminal))
    const result = await pending
    assert.notEqual(result.cursor, cursor)
    assert.equal(result.reply, null)
    if (terminal !== "execution.started") {
      live.accept(text("delta", { delta: "stale" }))
      assert.deepEqual(await live.read(sessionID, "0"), result)
    }
  }
  live.accept(text("delta", { assistantMessageID: "msg_new", delta: "New" }))
  assert.deepEqual((await live.read(sessionID, "0")).reply, { messageId: "msg_new", text: "New" })
})

test("bounds text and sessions and expires idle previews without sharing them between owners", async t => {
  t.mock.timers.enable({ apis: ["Date"] })
  const owner = createLiveReplies()
  const other = createLiveReplies()
  owner.accept(text("delta", { delta: "a".repeat(32_767) + "😀" }))
  owner.accept(text("delta", { delta: "truncated" }))
  const { cursor, reply } = await owner.read(sessionID, "0")
  assert.equal(reply.text, "a".repeat(32_767))
  assert.deepEqual(await other.read(sessionID, cursor), empty)
  for (let i = 0; i < 128; i++) {
    owner.accept(text("delta", { sessionID: `ses_${i}`, delta: "saved" }))
  }
  assert.deepEqual(await owner.read(sessionID, cursor), empty)
  const recent = await owner.read("ses_127", "0")
  assert.equal(recent.reply.text, "saved")
  t.mock.timers.tick(120_000)
  assert.deepEqual(await owner.read("ses_127", recent.cursor), empty)
})

test("returns the current snapshot after five seconds and releases aborted readers", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const live = createLiveReplies()
  const signal = new AbortController()
  const reason = new Error("client closed")
  const aborted = Array.from({ length: 256 }, () => live.read(sessionID, "0", signal.signal))
  const rejected = Promise.all(aborted.map(read => assert.rejects(read, reason)))
  signal.abort(reason)
  await rejected
  await assert.rejects(live.read(sessionID, "stale", signal.signal), reason)
  let settled = false
  const pending = live.read(sessionID, "0").then(result => { settled = true; return result })
  t.mock.timers.tick(4999)
  await Promise.resolve()
  assert.equal(settled, false)
  t.mock.timers.tick(1)
  assert.deepEqual(await pending, empty)
})

test("plugin feeds native text and execution events without delaying Den invalidations", async t => {
  const calls = []
  const callback = t.mock.method(globalThis, "fetch", (url, init) => {
    calls.push([url.pathname, JSON.parse(init.body)])
    return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }))
  })
  const env = { OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:8789/", OPENWORK_CHAT_DEN_TOKEN: "unit-service-token" }
  const seen = []
  const plugin = chatChangePlugin(env, "org_unit:usr_unit", { accept: value => seen.push(value.type) })
  let signal
  const stop = await plugin.setup({ event: { subscribe(options) {
    signal = options.signal
    assert.deepEqual(new Set(options.types), new Set([
      "session.execution.started", "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted",
      "session.text.started", "session.text.delta", "session.text.ended", "permission.asked", "form.created",
    ]))
    return (async function* () {
      const data = { sessionID: "ses_example123" }
      yield { type: "permission.asked", data }
      yield event("execution.started", data)
      yield text("delta", { ...data, delta: "visible" })
      yield event("execution.succeeded", data)
    })()
  } } })
  t.after(stop)
  await nextTurn()
  assert.deepEqual(seen, ["session.execution.started", "session.text.delta", "session.execution.succeeded"])
  assert.equal(callback.mock.callCount(), 2)
  assert.deepEqual(calls, Array.from({ length: 2 }, () => ["/v1/internal/cloud-chats/changed", { sessionId: "ses_example123" }]))
  stop()
  assert.equal(signal.aborted, true)
})
