import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate as flush } from "node:timers/promises"
import { runTerminalHost, type TerminalHostReady, type TerminalHostRequest, type TerminalPtySpawn } from "../src/terminal/host.mjs"

const computerId = "test-computer"
const open = { seq: 1, type: "open", cols: 90 }
const input = { seq: 2, type: "input", data: "hello" }
const resize = { seq: 3, type: "resize", cols: 100, rows: 30 }
const response = (commands: unknown[] = [], attached = true) => ({ computerId, commands, attached })

function fakePty() {
  const opened: { cwd: string; cols: number; rows: number }[] = []
  const writes: string[] = []
  const sizes: [number, number][] = []
  let listen: ((data: string) => void) | undefined
  let kills = 0
  const spawn: TerminalPtySpawn = (_file, _args, { cwd, cols, rows }) => {
    opened.push({ cwd, cols, rows })
    return {
      onData(listener) {
        listen = listener
        return { dispose() { listen = undefined } }
      },
      onExit() { return { dispose() {} } },
      write(data) {
        writes.push(data)
        listen?.(`echo ${data}`)
      },
      resize(cols, rows) { sizes.push([cols, rows]) },
      kill() { kills++ },
    }
  }
  return { spawn, opened, writes, sizes, emit: (data: string) => listen?.(data), get kills() { return kills } }
}

test("shares one code and retries the same unconfirmed output without replaying commands", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
  const controller = new AbortController()
  const pty = fakePty()
  const ready: TerminalHostReady[] = []
  const calls: TerminalHostRequest[] = []
  let killedBeforeStop = 0
  const running = runTerminalHost({
    async request(body, signal) {
      calls.push(body)
      if (body.stop) {
        killedBeforeStop = pty.kills
        signal.throwIfAborted()
        return response([], false)
      }
      if (calls.length === 1) return response([open, input])
      if (calls.length === 2) {
        pty.emit("later")
        throw new Error("connection lost")
      }
      if (calls.length === 3) return response([open, input, resize], false)
      return response([], false)
    },
    spawn: pty.spawn,
    cwd: process.cwd(),
    signal: controller.signal,
    onReady: (info) => { ready.push(info) },
  })
  await flush()
  assert.equal(ready.length, 1)
  const code = ready[0]!.code
  assert.match(code, /^[0-9a-f]{32}$/)
  assert.deepEqual(ready[0], { code, computerId })
  assert.deepEqual(pty.opened, [{ cwd: process.cwd(), cols: 90, rows: 24 }])

  t.mock.timers.tick(100)
  await flush()
  t.mock.timers.tick(500)
  await flush()
  t.mock.timers.tick(999)
  await flush()
  const firstOutput = { code, ack: 2, output: { seq: 1, data: "echo hello" } }
  assert.deepEqual(calls, [{ code, ack: 0 }, firstOutput, firstOutput])

  t.mock.timers.tick(1)
  await flush()
  controller.abort()
  await running
  assert.deepEqual(calls.slice(3), [
    { code, ack: 3, output: { seq: 2, data: "later" } },
    { code, ack: 3, stop: true },
  ])
  assert.deepEqual(pty.writes, ["hello"])
  assert.deepEqual(pty.sizes, [[100, 30]])
  assert.equal(ready.length, 1)
  assert.equal(killedBeforeStop, 1)
})

test("HTTP refusals end sharing without another exchange or leaking the refusal body", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
  for (const status of [403, 503]) {
    const pty = fakePty()
    let calls = 0
    const running = runTerminalHost({
      async request(body) {
        calls++
        if (calls === 1) return response([open])
        throw Object.assign(new Error(`Untrusted response containing ${body.code}`), { status })
      },
      spawn: pty.spawn,
      cwd: process.cwd(),
      signal: new AbortController().signal,
      onReady() {},
    })
    const rejected = assert.rejects(running, { message: `The relay refused terminal sharing (HTTP ${status}).`, status })
    await flush()
    t.mock.timers.tick(100)
    await rejected
    assert.equal(calls, 2)
    assert.equal(pty.kills, 1)
  }
})

test("a fresh success extends the deadline, and a hung poll expires without applying a late reply", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
  const pty = fakePty()
  const signals: AbortSignal[] = []
  let deliverLate!: (value: unknown) => void
  const lateReply = new Promise<unknown>((resolve) => { deliverLate = resolve })
  const running = runTerminalHost({
    async request(_body, signal) {
      signals.push(signal)
      if (signals.length === 1) return response([open], false)
      if (signals.length === 2) return response([], false)
      return lateReply
    },
    spawn: pty.spawn,
    cwd: process.cwd(),
    signal: new AbortController().signal,
    onReady() {},
  })
  const rejected = assert.rejects(running, /unreachable for 12 seconds/)
  await flush()
  t.mock.timers.tick(1_000)
  await flush()
  t.mock.timers.tick(1_000)
  await flush()
  t.mock.timers.tick(10_999)
  await flush()
  assert.equal(pty.kills, 0)
  assert.equal(signals.length, 3)
  assert.equal(signals[2]?.aborted, false)

  t.mock.timers.tick(1)
  await rejected
  assert.equal(pty.kills, 1)
  assert.equal(signals[2]?.aborted, true)
  deliverLate(response([input]))
  await flush()
  assert.deepEqual(pty.writes, [])
  assert.equal(signals.length, 3)
})

test("a reply past the deadline cannot start sharing before the timer fires", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
  const pty = fakePty()
  let deliver!: (value: unknown) => void
  const delayedReply = new Promise<unknown>((resolve) => { deliver = resolve })
  let ready = false
  let calls = 0
  const running = runTerminalHost({
    async request() {
      calls++
      return delayedReply
    },
    spawn: pty.spawn,
    cwd: process.cwd(),
    signal: new AbortController().signal,
    onReady() { ready = true },
  })
  t.mock.timers.setTime(12_001)
  deliver(response([open]))
  await assert.rejects(running, /unreachable for 12 seconds/)
  assert.equal(ready, false)
  assert.deepEqual(pty.opened, [])
  assert.equal(calls, 1)
})

test("owner cancellation kills the PTY before waiting for a serialized, bounded stop", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
  const controller = new AbortController()
  const pty = fakePty()
  const calls: { body: TerminalHostRequest; signal: AbortSignal }[] = []
  let rejectPoll!: (reason: unknown) => void
  const pendingPoll = new Promise((_, reject) => { rejectPoll = reject })
  const running = runTerminalHost({
    async request(body, signal) {
      calls.push({ body, signal })
      if (body.stop) return new Promise(() => {})
      if (calls.length === 1) return response([open])
      return pendingPoll
    },
    spawn: pty.spawn,
    cwd: process.cwd(),
    signal: controller.signal,
    onReady() {},
  })
  await flush()
  t.mock.timers.tick(100)
  await flush()
  controller.abort()
  await flush()
  assert.equal(pty.kills, 1)
  assert.equal(calls.length, 2)
  assert.equal(calls[1]?.signal.aborted, true)

  rejectPoll(new Error("poll cancelled"))
  await flush()
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[2]?.body, { code: calls[0]?.body.code, ack: 1, stop: true })
  assert.equal(calls[2]?.signal.aborted, false)
  t.mock.timers.tick(2_000)
  await running
  assert.equal(calls[2]?.signal.aborted, true)
})

test("a malformed command batch is rejected before starting a native shell", async () => {
  const pty = fakePty()
  const calls: TerminalHostRequest[] = []
  let ready = false
  await assert.rejects(runTerminalHost({
    async request(body) {
      calls.push(body)
      return body.stop ? response([], false) : response([open, { seq: 2, type: "resize", cols: 1, rows: 30 }])
    },
    spawn: pty.spawn,
    cwd: process.cwd(),
    signal: new AbortController().signal,
    onReady() { ready = true },
  }), /invalid response/)
  assert.equal(ready, false)
  assert.deepEqual(pty.opened, [])
  assert.deepEqual(calls.map(({ ack, stop }) => [ack, stop]), [[0, undefined], [0, true]])
})
