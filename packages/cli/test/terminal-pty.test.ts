import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { mock, test } from "node:test"

const { createPtyHost, defaultShell, terminalEnv } = await import(new URL("../src/terminal/pty.mjs", import.meta.url).href)

function fakePty() {
  const events = new EventEmitter()
  return {
    events,
    write: mock.fn((_data: string) => {}),
    resize: mock.fn((_cols: number, _rows: number) => {}),
    kill: mock.fn((_signal?: string) => {}),
    onData(listener: (data: string) => void) {
      events.on("data", listener)
      return { dispose() { events.off("data", listener) } }
    },
    onExit(listener: (event: { exitCode: number, signal?: number }) => void) {
      events.on("exit", listener)
      return { dispose() { events.off("exit", listener) } }
    },
  }
}

function setup() {
  const cwd = process.cwd()
  const spawn = mock.fn((_shell: string, _args: string[], _options: { cwd: string, cols: number, rows: number, env: NodeJS.ProcessEnv }) => fakePty())
  const host = createPtyHost({ spawn, cwd, env: { PATH: "example-path", OPENWORK_API_KEY: "fixture-only" } })
  function child(index = 0) {
    const pty = spawn.mock.calls[index]?.result
    assert.ok(pty)
    return pty
  }
  return { host, spawn, child, cwd }
}

test("launches one PTY per open, applies input and resize once, and disposes on close", () => {
  const { host, spawn, child, cwd } = setup()
  assert.equal(spawn.mock.callCount(), 0)
  host.apply({ seq: 1, type: "open" })
  host.apply({ seq: 1, type: "open" })
  host.apply({ seq: 2, type: "open", cols: 120, rows: 42 })
  host.apply({ seq: 3, type: "input", data: "hello" })
  host.apply({ seq: 3, type: "input", data: "duplicate" })
  host.apply({ seq: 4, type: "resize", cols: 120, rows: 42 })
  host.apply({ seq: 4, type: "resize", cols: 70, rows: 14 })

  assert.equal(spawn.mock.callCount(), 1)
  const launch = spawn.mock.calls[0]?.arguments
  assert.ok(launch)
  const [shell, args, options] = launch
  assert.equal(shell, defaultShell())
  assert.deepEqual(args, process.platform === "win32" ? ["/d"] : [])
  assert.equal(options.cwd, cwd)
  assert.equal(options.cols, 80)
  assert.equal(options.rows, 24)
  assert.equal(options.env.PATH, "example-path")
  assert.equal(options.env.OPENWORK_API_KEY, undefined)
  const first = child()
  assert.deepEqual(first.write.mock.calls.map((call) => call.arguments), [["hello"]])
  assert.deepEqual(first.resize.mock.calls.map((call) => call.arguments), [[120, 42]])

  host.apply({ seq: 5, type: "close" })
  assert.deepEqual(first.kill.mock.calls.map((call) => call.arguments), [process.platform === "win32" ? [] : ["SIGKILL"]])
  assert.equal(first.events.listenerCount("data"), 0)
  assert.equal(first.events.listenerCount("exit"), 0)
  assert.match(host.peek().data, /terminal closed/)

  host.apply({ seq: 6, type: "open", cols: 100, rows: 40 })
  host.apply({ seq: 5, type: "close" })
  assert.equal(spawn.mock.calls[1]?.arguments[2].cols, 100)
  const second = child(1)
  assert.equal(second.kill.mock.callCount(), 0)
  host.dispose()
  host.dispose()
  host.apply({ seq: 7, type: "open" })
  assert.equal(spawn.mock.callCount(), 2)
  assert.equal(second.kill.mock.callCount(), 1)
  assert.equal(second.events.listenerCount("data"), 0)
  assert.equal(second.events.listenerCount("exit"), 0)
  assert.equal(host.peek(), undefined)
})

test("reports natural exit after pending output and allows a fresh open", () => {
  const { host, spawn, child } = setup()
  host.apply({ seq: 1, type: "open" })
  const first = child()
  first.events.emit("data", "last line")
  first.events.emit("exit", { exitCode: 7 })
  first.events.emit("data", "stale data")
  assert.match(host.peek().data, /^last line\r\n\[OpenWork: terminal exited \(code 7\)\]\r\n$/)
  assert.equal(first.kill.mock.callCount(), 0)
  assert.equal(first.events.listenerCount("exit"), 0)
  host.apply({ seq: 1, type: "open" })
  host.apply({ seq: 2, type: "input", data: "after exit" })
  assert.equal(first.write.mock.callCount(), 0)
  assert.equal(spawn.mock.callCount(), 1)
  host.apply({ seq: 3, type: "open" })
  assert.equal(spawn.mock.callCount(), 2)
  host.dispose()
})

test("retries the same output until acknowledged and keeps Unicode pairs intact", () => {
  const { host, child } = setup()
  host.apply({ seq: 1, type: "open" })
  const prefix = "a".repeat(16_383)
  child().events.emit("data", `${prefix}🌱tail`)
  const first = host.peek()
  assert.deepEqual(first, { seq: 1, data: prefix })
  child().events.emit("data", " more")
  host.ack(0)
  host.ack(2)
  assert.deepEqual(host.peek(), first)
  host.ack(1)
  assert.deepEqual(host.peek(), { seq: 2, data: "🌱tail more" })
  host.ack(1)
  assert.deepEqual(host.peek(), { seq: 2, data: "🌱tail more" })
  host.ack(2)
  assert.equal(host.peek(), undefined)
  host.dispose()
})

test("keeps the offered output stable while dropping old unsent output at the limit", () => {
  const { host, child } = setup()
  host.apply({ seq: 1, type: "open" })
  const pty = child()
  pty.events.emit("data", "in flight")
  const first = host.peek()
  pty.events.emit("data", "old".repeat(100_000))
  // The low surrogate lands on the truncation boundary.
  pty.events.emit("data", `🌱${"x".repeat(8 * 16_384 - 1)}`)
  assert.deepEqual(host.peek(), first)
  host.ack(1)
  assert.match(host.peek().data, /output was skipped\]\r\nx/)
  pty.events.emit("exit", { exitCode: 0 })

  const output = []
  for (let seq = 2; seq <= 10; seq += 1) {
    const chunk = host.peek()
    if (!chunk) break
    assert.equal(chunk.seq, seq)
    assert.ok(chunk.data.length <= 16_384)
    output.push(chunk.data)
    host.ack(seq)
  }
  assert.equal(host.peek(), undefined)
  const retained = output.join("")
  assert.match(retained, /output was skipped\]\r\nx/)
  assert.match(retained, /terminal exited \(code 0\)/)
  assert.doesNotMatch(retained, /old|[\uD800-\uDFFF]/)
  host.dispose()
})

test("does not forward malformed commands or acknowledge a gap", () => {
  const { host, child } = setup()
  assert.throws(() => host.apply({ seq: 2, type: "open" }), /sequence/)
  host.apply({ seq: 1, type: "open" })
  assert.throws(() => host.apply({ seq: 2, type: "resize", cols: 501, rows: 5 }), /size/)
  assert.throws(() => host.apply({ seq: 2, type: "input", data: "x".repeat(4097) }), /input/)
  assert.throws(() => host.apply({ seq: 2, type: "other" }), /command/)
  assert.equal(child().resize.mock.callCount(), 0)
  assert.equal(child().write.mock.callCount(), 0)
  host.apply({ seq: 2, type: "input", data: "x".repeat(4096) })
  assert.equal(child().write.mock.callCount(), 1)
  host.dispose()
})

test("reports a spawn failure without returning native error text", () => {
  const spawn = mock.fn(() => { throw new Error("private native error details") })
  const host = createPtyHost({ spawn })
  host.apply({ seq: 1, type: "open" })
  host.apply({ seq: 1, type: "open" })
  assert.equal(spawn.mock.callCount(), 1)
  assert.equal(host.peek().data, "\r\n[OpenWork: could not start the terminal]\r\n")
  host.apply({ seq: 2, type: "open" })
  assert.equal(spawn.mock.callCount(), 2)
  host.dispose()
})

test("only passes terminal environment variables to the system shell", () => {
  const env = terminalEnv({
    PATH: "example-path",
    HOME: "example-home",
    LANG: "en_US.UTF-8",
    SHELL: "other-shell",
    COMSPEC: "other-shell",
    ENV: "startup-file",
    BASH_ENV: "startup-file",
    LD_PRELOAD: "loader-override",
    NODE_OPTIONS: "node-override",
    OPENWORK_API_KEY: "fixture-only",
    SSH_AUTH_SOCK: "agent-socket",
  })
  assert.equal(env.PATH, "example-path")
  assert.equal(env.HOME, "example-home")
  assert.equal(env.LANG, "en_US.UTF-8")
  assert.equal(env.TERM, "xterm-256color")
  for (const key of ["SHELL", "COMSPEC", "ENV", "BASH_ENV", "LD_PRELOAD", "NODE_OPTIONS", "OPENWORK_API_KEY", "SSH_AUTH_SOCK"]) {
    assert.equal(env[key], undefined, key)
  }
  if (process.platform === "win32") {
    assert.match(defaultShell(), /^[a-z]:\\.*\\System32\\cmd\.exe$/i)
    assert.equal(env.ComSpec, defaultShell())
  } else {
    assert.equal(defaultShell(), "/bin/sh")
  }
})
