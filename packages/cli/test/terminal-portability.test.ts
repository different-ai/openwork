import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { EventEmitter, once } from "node:events"
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import type { ChatCommandResult } from "../src/terminal/chat.mjs"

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
  // The native runner job requires the PTY; source tests allow an optional install.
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

test("the packaged private shell keeps cwd and variables only for the active chat key", { timeout: 20_000 }, async (t) => {
  const { createChatRunner }: typeof import("../src/terminal/chat.mjs") = await import(new URL("src/terminal/chat.mjs", base).href)
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal session "))
  mkdirSync(join(dir.path, "child"))
  const runner = createChatRunner(dir.path)
  const windows = process.platform === "win32"
  const run = (action: "start" | "resume" | "close", command: string, key = "a".repeat(64)) =>
    runner.run({ id: randomUUID(), command, timeoutMs: 5_000, expiresAt: Date.now() + 5_000, session: { key, action } }, t.signal)
  try {
    const first = await run("start", windows ? "cd child && set MY_FLAG=ready" : "cd child && export MY_FLAG=ready")
    assert.equal(first.exitCode, 0)
    assert.notEqual((await run("resume", "echo wrong", "b".repeat(64))).exitCode, 0)
    const second = await run("resume", windows ? "cd && echo %MY_FLAG%" : "pwd && echo \"$MY_FLAG\"")
    assert.equal(second.exitCode, 0)
    assert.match(second.output, /child[\s\S]+ready/)
    assert.equal((await run("close", "exit")).exitCode, 0)
    assert.notEqual((await run("resume", "echo stale")).exitCode, 0)
  } finally { await runner.dispose() }
})

test("the packaged host runs and stops chat commands in the OS shell", { timeout: 20_000 }, async (t) => {
  const { runTerminalHost }: typeof import("../src/terminal/host.mjs") = await import(new URL("src/terminal/host.mjs", base).href)
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal chat "))
  const workdir = "working & directory"
  const target = join(dir.path, workdir)
  mkdirSync(target)
  const program = join(dir.path, "native & program.cjs")
  writeFileSync(program, `
    const fs = require('node:fs')
    if (process.argv[2] === 'long') {
      fs.writeFileSync('pid', String(process.pid))
      setTimeout(() => {}, 60_000)
    } else {
      fs.writeFileSync('probe', process.argv[2])
      process.stderr.write('NATIVE_STDERR')
    }
  `)

  const windows = process.platform === "win32"
  const quote = (arg: string) => windows ? `"${arg}"` : `'${arg.replaceAll("'", "'\\''")}'`
  const shellCommand = [process.execPath, program].map(quote).join(" ")
  const shellOutput = windows ? "echo NATIVE_CHAIN" : "printf 'NATIVE_CHAIN\\n'"
  const commands = [
    `${shellCommand} ${quote("quoted & argument")} && ${shellOutput}`,
    `${windows ? "" : "exec "}${shellCommand} long`,
  ]
  const sourceId = `rdv_${"1".repeat(26)}`
  const computerId = `rdv_${"2".repeat(26)}`
  const ids = [randomUUID(), randomUUID()]
  const results: ChatCommandResult[] = []
  const stop = new AbortController()
  const pidFile = join(target, "pid")
  const reply = { computerId, commands: [], attached: false }
  let deadline = 0
  let pid = 0
  let stopped = false
  let killedBeforeStop = false
  let ptyOpened = false

  await runTerminalHost({
    cwd: dir.path,
    signal: AbortSignal.any([stop.signal, t.signal]),
    chatSourceId: sourceId,
    onReady() {},
    spawn() { ptyOpened = true; throw new Error("Unexpected PTY") },
    async request({ chat, stop: stopping }) {
      if (stopping) {
        stopped = true
        try {
          if (pid) process.kill(pid, 0)
        } catch (error) {
          killedBeforeStop = error instanceof Error && "code" in error && error.code === "ESRCH"
        }
        return reply
      }
      if (chat?.result) {
        results.push(chat.result)
        deadline = 0
      }
      if (existsSync(pidFile)) pid = Number(readFileSync(pidFile, "utf8"))
      if (pid > 0) stop.abort()
      if (!chat || pid > 0 || results.length > 1) return { ...reply, chatJob: null }
      const timeoutMs = 10_000
      deadline ||= Date.now() + timeoutMs
      return {
        ...reply,
        chatJob: { sourceId, grantId: chat.grantId, id: ids[results.length], command: commands[results.length], workdir, timeoutMs, expiresAt: deadline },
      }
    },
  })

  assert.equal(ptyOpened, false)
  assert.equal(readFileSync(join(target, "probe"), "utf8"), "quoted & argument")
  assert.equal(results.length, 1)
  assert.equal(results[0]?.id, ids[0])
  assert.equal(results[0]?.exitCode, 0)
  assert.match(results[0]?.output ?? "", /NATIVE_STDERR/)
  assert.match(results[0]?.output ?? "", /NATIVE_CHAIN/)
  assert.ok(stopped)
  assert.ok(pid > 0, "the second command never started")
  assert.ok(killedBeforeStop, "the command was still running when the host sent stop")
})
