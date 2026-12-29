import assert from "node:assert/strict"
import { test } from "node:test"
import { clientExchange, hostExchange, isLive, type RelayState } from "../src/computers/terminal-relay.js"

const code = "0123456789abcdef0123456789abcdef"
const otherCode = "fedcba9876543210fedcba9876543210"
const host = { code, ack: 0 }
const viewer = { computerId: "computer", code, after: 0 }

function start(): RelayState {
  const { state } = hostExchange(null, host, 0)
  assert.ok(state)
  return state
}

test("a share stores a hash and only its code can attach, renew, or stop it", () => {
  const { state } = clientExchange(start(), { ...viewer, action: "open" }, 0)
  assert.match(state.codeHash, /^[a-f0-9]{64}$/)
  assert.ok(!JSON.stringify(state).includes(code))
  assert.throws(() => clientExchange(state, { ...viewer, code: otherCode }, 1), { name: "RelayError", status: 403 })
  assert.throws(() => hostExchange(state, { ...host, code: otherCode }, 1), { name: "RelayError", status: 403 })
  assert.throws(() => hostExchange(state, { ...host, code: otherCode, stop: true }, 1), { name: "RelayError", status: 403 })

  const stopped = hostExchange(state, { ...host, stop: true }, 2)
  assert.deepEqual(stopped, { state: null, response: { commands: [], attached: false } })
  assert.deepEqual(hostExchange(stopped.state, { ...host, stop: true }, 3), stopped)
  assert.throws(() => clientExchange(stopped.state, viewer, 3), { name: "RelayError", status: 410 })
  assert.throws(() => hostExchange(stopped.state, { ...host, renew: true }, 3), { name: "RelayError", status: 410 })
})

test("only the host renews the lease and expired state cannot resume a terminal", () => {
  const renewed = hostExchange(start(), host, 2_000)
  const { state } = clientExchange(renewed.state, { ...viewer, action: "open" }, 16_999)
  assert.equal(isLive(state, 16_999), true)
  assert.equal(isLive(state, 17_000), false)
  assert.throws(() => clientExchange(state, viewer, 17_000), { status: 410 })
  assert.throws(() => hostExchange(state, { ...host, ack: 1 }, 17_000), { status: 410 })
  assert.throws(() => hostExchange(null, { ...host, output: { seq: 1, data: "old output" } }, 17_000), { status: 410 })

  const fresh = hostExchange(state, { ...host, code: otherCode }, 17_000)
  assert.deepEqual(fresh.response, { commands: [], attached: false })
  assert.throws(() => clientExchange(fresh.state, viewer, 17_000), { status: 403 })
})

test("commands are ordered, retried until acknowledged, and numbered across shell reopen", () => {
  const initial = start()
  const opened = clientExchange(initial, { ...viewer, action: "open", cols: 80, rows: 24 }, 0)
  const typed = clientExchange(opened.state, { ...viewer, action: "input", data: "text" }, 0)
  const resized = clientExchange(typed.state, { ...viewer, action: "resize", cols: 100, rows: 30 }, 0)
  assert.deepEqual(initial.commands, [])
  assert.throws(() => hostExchange(resized.state, { ...host, ack: 1 }, 1), { status: 409 })

  const sent = hostExchange(resized.state, host, 1)
  const commands = [
    { seq: 1, type: "open", cols: 80, rows: 24 },
    { seq: 2, type: "input", data: "text" },
    { seq: 3, type: "resize", cols: 100, rows: 30 },
  ]
  assert.deepEqual(sent.response.commands, commands)
  assert.deepEqual(hostExchange(sent.state, host, 2).response.commands, commands)

  const partial = hostExchange(sent.state, { ...host, ack: 2 }, 3)
  assert.deepEqual(partial.response.commands, commands.slice(2))
  assert.deepEqual(hostExchange(partial.state, host, 4).response.commands, commands.slice(2))
  const drained = hostExchange(partial.state, { ...host, ack: 3 }, 5)
  assert.deepEqual(drained.response.commands, [])

  const closed = clientExchange(drained.state, { ...viewer, action: "close" }, 6)
  assert.equal(closed.response.attached, false)
  const reopened = clientExchange(closed.state, { ...viewer, action: "open" }, 7)
  assert.deepEqual(hostExchange(reopened.state, { ...host, ack: 3 }, 8).response.commands, [
    { seq: 4, type: "close" },
    { seq: 5, type: "open" },
  ])
})

test("open and read polls keep the viewer active for five seconds, and detach queues no close", () => {
  const opened = clientExchange(start(), { ...viewer, action: "open" }, 1)
  const hostActive = hostExchange(opened.state, host, 5_000)
  assert.equal(hostActive.response.attached, true)
  const hostIdle = hostExchange(hostActive.state, { ...host, ack: 1 }, 5_001)
  assert.equal(hostIdle.response.attached, false)

  const polled = clientExchange(hostIdle.state, viewer, 5_002)
  assert.equal(hostExchange(polled.state, { ...host, ack: 1 }, 5_002).response.attached, true)
  const detached = clientExchange(polled.state, { ...viewer, action: "detach" }, 5_003)
  assert.equal(detached.response.attached, false)
  assert.deepEqual(hostExchange(detached.state, { ...host, ack: 1 }, 5_003).response, { commands: [], attached: false })
})

test("output retries are deduplicated and a detached terminal can replay scrollback", () => {
  const opened = clientExchange(start(), { ...viewer, action: "open" }, 0)
  const sent = hostExchange(opened.state, host, 1)
  const first = { seq: 1, data: "before detach" }
  const second = { seq: 2, data: "after detach" }
  const firstRequest = { ...host, ack: 1, output: first }
  const accepted = hostExchange(sent.state, firstRequest, 2)
  const retried = hostExchange(accepted.state, firstRequest, 3)
  const detached = clientExchange(retried.state, { ...viewer, action: "detach" }, 4)
  assert.deepEqual(detached.response.output, [first])
  assert.throws(() => hostExchange(detached.state, { ...firstRequest, output: { ...second, seq: 3 } }, 5), { status: 409 })

  const later = hostExchange(detached.state, { ...firstRequest, output: second }, 6)
  assert.throws(() => clientExchange(later.state, { ...viewer, after: 3 }, 7), { status: 409 })
  const reattached = clientExchange(later.state, { ...viewer, action: "open" }, 7)
  assert.deepEqual(reattached.response, { output: [first, second], attached: true })
  assert.deepEqual(clientExchange(reattached.state, { ...viewer, after: 1 }, 8).response.output, [second])
})

test("command backpressure reserves room for an explicit close", () => {
  let state = start()
  const input = { ...viewer, action: "input", data: "text" } as const
  for (let index = 0; index < 63; index += 1) state = clientExchange(state, input, 1).state
  assert.throws(() => clientExchange(state, input, 2), { status: 429 })

  const close = { ...viewer, action: "close" } as const
  const closing = clientExchange(state, close, 3)
  const repeated = clientExchange(closing.state, close, 4)
  const sent = hostExchange(repeated.state, host, 5)
  assert.equal(sent.response.commands.length, 64)
  assert.deepEqual(sent.response.commands.at(-1), { seq: 64, type: "close" })
})

test("scrollback is bounded by chunk count and UTF-16 size, with paged replay", () => {
  let state: RelayState | null = start()
  for (let seq = 1; seq <= 70; seq += 1) {
    state = hostExchange(state, { ...host, output: { seq, data: "a" } }, 1).state
  }
  assert.equal(state?.output.length, 64)
  const first = clientExchange(state, viewer, 2).response.output
  assert.equal(first[0]?.seq, 7)
  assert.equal(first.length, 16)
  const next = clientExchange(state, { ...viewer, after: 22 }, 3).response.output
  assert.equal(next[0]?.seq, 23)

  const data = "😀".repeat(8_192)
  for (let seq = 71; seq <= 79; seq += 1) {
    state = hostExchange(state, { ...host, output: { seq, data } }, 4).state
  }
  const replay = clientExchange(state, viewer, 5).response.output
  assert.deepEqual(replay.map(({ seq }) => seq), [72, 73, 74, 75, 76, 77, 78, 79])
})
