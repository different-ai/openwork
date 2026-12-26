import assert from "node:assert/strict"
import { EventEmitter, once } from "node:events"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"

type Command =
  | { seq: number; type: "open" }
  | { seq: number; type: "resize"; cols: number; rows: number }
  | { seq: number; type: "input"; data: string }

const base = process.env.OPENWORK_TEST_RUNNER_DIR
  ? pathToFileURL(resolve(process.env.OPENWORK_TEST_RUNNER_DIR, "package.json"))
  : new URL("../package.json", import.meta.url)
const require = createRequire(base)

// Run a profile-free program through the native PTY on every platform.
const terminalProgram = `
  if (!process.stdin.isTTY || !process.stdout.isTTY) process.exit(1)
  const input = require('node:readline').createInterface({ input: process.stdin, terminal: false })
  input.on('line', line => process.stdout.write('PTY_REPLY_' + line.toUpperCase() + '\\n'))
  process.stdout.write('PTY_READY\\n')
`

test("native PTY reads input, resizes, and exits when sharing stops", { timeout: 20_000 }, async (t) => {
  // The source-only Quick check runs CLI tests before installing dependencies.
  if (process.env.OPENWORK_REQUIRE_NATIVE_PTY !== "1") {
    try {
      require.resolve("node-pty")
    } catch {
      return t.skip("node-pty is not installed")
    }
  }
  const { runTerminalHost }: typeof import("../src/terminal/host.mjs") = await import(new URL("src/terminal/host.mjs", base).href)
  type Spawn = Parameters<typeof runTerminalHost>[0]["spawn"]
  type NativePty = ReturnType<Spawn> & { readonly cols: number; readonly rows: number }

  const { spawn }: { spawn: (...args: Parameters<Spawn>) => NativePty } = require("node-pty")
  const stop = new AbortController()
  const exit = new EventEmitter()
  const size = { cols: 92, rows: 31 }
  const computerId = "test-computer"
  const commands: Command[] = [{ seq: 1, type: "open" }]
  let child: NativePty | undefined
  let exited = false
  let output = ""
  let stopSent = false
  let readyComputer: string | undefined

  t.after(() => {
    if (!exited) child?.kill()
  })

  await runTerminalHost({
    cwd: tmpdir(),
    signal: AbortSignal.any([stop.signal, t.signal]),
    onReady: ({ computerId }) => { readyComputer = computerId },
    spawn: (_shell, _args, options) => {
      assert.ok(!child, "the host tried to create a second PTY")
      child = spawn(process.execPath, ["-e", terminalProgram], options)
      child.onExit(() => {
        exited = true
        stop.abort()
        exit.emit("exit")
      })
      return child
    },
    request: async ({ ack, output: chunk, stop: stopping }) => {
      if (stopping) {
        stopSent = true
        return { computerId, commands: [], attached: false }
      }

      if (chunk) output += chunk.data
      if (commands.length === 1 && output.includes("PTY_READY")) {
        commands.push({ seq: 2, type: "resize", ...size }, { seq: 3, type: "input", data: "ping\r" })
      }
      if (output.includes("PTY_REPLY_PING")) stop.abort()
      return { computerId, commands: commands.filter((command) => command.seq > ack), attached: true }
    },
  })

  assert.equal(readyComputer, computerId)
  assert.ok(output.includes("PTY_REPLY_PING"), "the PTY did not return a reply to the input")
  assert.ok(child, "the host did not spawn a PTY")
  assert.equal(child.cols, size.cols)
  assert.equal(child.rows, size.rows)
  assert.ok(stopSent, "the host did not send a stop exchange")
  if (!exited) await once(exit, "exit", { signal: t.signal })
})
