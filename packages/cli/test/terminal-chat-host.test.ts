import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { runChatCommand } from "../src/terminal/chat.mjs"
import { runTerminalHost, type TerminalHostRequest, type TerminalPtySpawn } from "../src/terminal/host.mjs"
import type { ChatCommandResult } from "../src/terminal/chat.mjs"

const windows = process.platform === "win32"
const sourceId = `rdv_${"1".repeat(26)}`
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const open = { seq: 1, type: "open" }

function job(command: string, grantId: string = randomUUID(), timeoutMs = 8_000) {
  return { id: randomUUID(), sourceId, grantId, command, timeoutMs, expiresAt: Date.now() + timeoutMs }
}

function response(chatJob: ReturnType<typeof job> | null, commands: unknown[] = [], attached = true) {
  return { computerId: "test-computer", commands, attached, chatJob }
}

function fakePty() {
  let opens = 0
  let kills = 0
  const writes: string[] = []
  const spawn: TerminalPtySpawn = () => {
    opens++
    return {
      onData() { return { dispose() {} } },
      onExit() { return { dispose() {} } },
      write(data) { writes.push(data) },
      resize() {},
      kill() { kills++ },
    }
  }
  return { spawn, writes, get opens() { return opens }, get kills() { return kills } }
}

function nodeCommand(dir: string, script: string, ...args: string[]) {
  const file = join(dir, `${randomUUID()} command.cjs`)
  writeFileSync(file, script)
  const quote = (arg: string) => windows ? `"${arg}"` : `'${arg.replaceAll("'", "'\\''")}'`
  const command = [process.execPath, file, ...args].map(quote).join(" ")
  return windows ? command : `exec ${command}`
}

async function waitFor(predicate: () => boolean, description: string) {
  const deadline = performance.now() + 5_000
  while (!predicate()) {
    assert.ok(performance.now() < deadline, `Timed out waiting for ${description}`)
    await delay(20)
  }
}

function pidIsGone(pid: number) {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return true
    throw error
  }
}

function longCommand(dir: string, pidFile: string) {
  return nodeCommand(dir, `
    require('node:fs').writeFileSync(process.argv[2], String(process.pid))
    process.stdout.write('incomplete output')
    setTimeout(() => {}, 60_000)
  `, pidFile)
}

function startedPid(pidFile: string) {
  if (!existsSync(pidFile)) return 0
  const pid = Number(readFileSync(pidFile, "utf8"))
  return Number.isSafeInteger(pid) && pid > 0 ? pid : 0
}

test("file jobs use literal UTF-8 matches, reject duplicates and preserve the original on failure", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal-file-"))
  const path = join(dir.path, "file with spaces.txt")
  writeFileSync(path, "cat\ncat\nA+B\n")
  const run = (fileTask: "edit" | "search", fields: Record<string, string>) => runChatCommand({
    ...job(JSON.stringify({ path, ...fields })), fileTask,
  }, dir.path, AbortSignal.timeout(5000))
  assert.equal((await run("search", { text: "A+B" })).output, "3: A+B")
  assert.equal((await run("edit", { oldString: "cat", newString: "" })).exitCode, 1)
  assert.equal(readFileSync(path, "utf8"), "cat\ncat\nA+B\n")
  assert.equal((await run("edit", { oldString: "A+B", newString: "$& €" })).exitCode, 0)
  assert.equal(readFileSync(path, "utf8"), "cat\ncat\n$& €\n")
})

test("runChatCommand uses a relative working directory, captures both pipes and omits host credentials", async (t) => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal-chat-"))
  const subdir = windows ? "space & path" : " space & path\n"
  mkdirSync(join(dir.path, subdir))
  const key = "OPENWORK_TERMINAL_TEST_CREDENTIAL"
  const saved = process.env[key]
  process.env[key] = "fixture-credential"
  t.after(() => {
    if (saved === undefined) delete process.env[key]
    else process.env[key] = saved
  })
  const command = {
    ...job(nodeCommand(dir.path, `
      process.stdout.write(process.cwd())
      process.stderr.write(process.env.${key} ?? 'credential-isolated')
      process.exitCode = 7
    `)),
    workdir: subdir,
  }
  const result = await runChatCommand(command, dir.path, AbortSignal.timeout(5_000))
  assert.equal(result.id, command.id)
  assert.equal(result.exitCode, 7)
  assert.equal(result.truncated, false)
  assert.ok(result.output.includes(realpathSync(join(dir.path, subdir))))
  assert.ok(result.output.includes("credential-isolated"))
  assert.ok(!result.output.includes("fixture-credential"))
})

test("runChatCommand lets POSIX resolve '..' through a symlink", { skip: windows }, async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal-chat-"))
  const target = join(dir.path, "target")
  const child = join(target, "child")
  mkdirSync(child, { recursive: true })
  symlinkSync(child, join(dir.path, "link"))
  const command = { ...job("pwd"), workdir: "link/.." }
  const result = await runChatCommand(command, dir.path, AbortSignal.timeout(5_000))
  assert.equal(result.exitCode, 0)
  assert.equal(result.output.trimEnd(), realpathSync(target))
})

test("a missing working directory does not run the command elsewhere", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal-chat-"))
  const marker = join(dir.path, "executed")
  const command = {
    ...job(nodeCommand(dir.path, "require('node:fs').writeFileSync(process.argv[2], 'ran')", marker)),
    workdir: "missing",
  }
  const result = await runChatCommand(command, dir.path, AbortSignal.timeout(5_000))
  assert.equal(result.exitCode, 127)
  assert.equal(existsSync(marker), false)
})

test("runChatCommand caps captured UTF-8 output at 32,000 bytes", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal-chat-"))
  const command = job(nodeCommand(dir.path, "process.stdout.write('界'.repeat(20_000))"))
  const result = await runChatCommand(command, process.cwd(), AbortSignal.timeout(5_000))
  assert.equal(result.id, command.id)
  assert.equal(result.exitCode, 0)
  assert.equal(result.truncated, true)
  assert.equal(result.output, "界".repeat(10_666))
})

test("a result and a fully escaped PTY frame fit in one relay request", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal-chat-"))
  const command = job(nodeCommand(dir.path, "process.stdout.write('\\0'.repeat(32_000))"))
  const result = await runChatCommand(command, dir.path, AbortSignal.timeout(5_000))
  assert.equal(result.exitCode, 0)
  assert.equal(result.truncated, true)
  assert.ok(result.output.startsWith("\0"))
  const body: TerminalHostRequest = {
    code: "1".repeat(32),
    ack: Number.MAX_SAFE_INTEGER,
    output: { seq: Number.MAX_SAFE_INTEGER, data: "\0".repeat(16_384) },
    chat: { sourceId, grantId: command.grantId, result },
  }
  assert.ok(Buffer.byteLength(JSON.stringify(body)) < 128 * 1024)
})

test("runChatCommand abort terminates an already running command", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal-chat-"))
  const pidFile = join(dir.path, "pid")
  const command = job(longCommand(dir.path, pidFile))
  const controller = new AbortController()
  const running = runChatCommand(command, dir.path, AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]))
  try {
    await waitFor(() => startedPid(pidFile) > 0, "the command to start")
    controller.abort()
    const pid = startedPid(pidFile)
    assert.deepEqual(await running, { id: command.id, output: "", truncated: false, exitCode: 130 })
    await waitFor(() => pidIsGone(pid), "the aborted command to exit")
  } finally {
    controller.abort()
    await running
  }
})

test("terminal host without chat opt-in never advertises or executes chat jobs", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal-chat-"))
  const marker = join(dir.path, "executed")
  const chatJob = job(nodeCommand(dir.path, "require('node:fs').writeFileSync(process.argv[2], 'ran')", marker))
  const pty = fakePty()
  const calls: TerminalHostRequest[] = []
  const controller = new AbortController()
  const running = runTerminalHost({
    async request(body) {
      calls.push(body)
      return body.stop ? response(null) : response(chatJob, [open])
    },
    spawn: pty.spawn,
    cwd: dir.path,
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]),
    onReady() {},
  })
  try {
    await waitFor(() => calls.length >= 3, "ordinary terminal polls")
  } finally {
    controller.abort()
    await running
  }
  assert.ok(calls.every((body) => !("chat" in body)))
  assert.equal(existsSync(marker), false)
  assert.deepEqual(pty.writes, [])
  assert.equal(pty.opens, 1)
  assert.equal(pty.kills, 1)
})

test("opted-in host retries an ambiguous result submission without reexecuting the job", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal-chat-"))
  const marker = join(dir.path, "runs")
  const command = nodeCommand(dir.path, "require('node:fs').appendFileSync(process.argv[2], 'x'); process.stdout.write('chat output')", marker)
  const pty = fakePty()
  const polls: TerminalHostRequest[] = []
  const controller = new AbortController()
  let chatJob: ReturnType<typeof job> | undefined
  const submitted: ChatCommandResult[] = []
  let replayed = 0
  const running = runTerminalHost({
    async request(body) {
      if (body.stop) return response(null)
      polls.push(body)
      if (!body.chat) return response(null)
      chatJob ??= { ...job(command, body.chat.grantId), timeoutMs: 120_000, expiresAt: Date.now() + 122_000 }
      if (body.chat.result) {
        submitted.push(body.chat.result)
        if (submitted.length === 1) throw new Error("Response lost after submission")
        return response(null, [], false)
      }
      if (submitted.length >= 2) replayed++
      return response(chatJob, polls.length === 1 ? [open] : [], false)
    },
    spawn: pty.spawn,
    cwd: dir.path,
    chatSourceId: sourceId,
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]),
    onReady() {},
  })
  try {
    await waitFor(() => replayed >= 2, "the result retry and subsequent duplicate deliveries")
  } finally {
    controller.abort()
    await running
  }
  const grantId = polls[0]?.chat?.grantId
  assert.match(grantId ?? "", uuidV4)
  assert.deepEqual(polls[0]?.chat, { sourceId, grantId })
  for (const { chat } of polls) {
    assert.equal(chat?.sourceId, sourceId)
    assert.equal(chat?.grantId, grantId)
  }
  const expected = {
    id: chatJob?.id, output: "chat output", truncated: false, exitCode: 0,
  }
  assert.deepEqual(submitted, [expected, expected])
  assert.equal(readFileSync(marker, "utf8"), "x")
  assert.deepEqual(pty.writes, [])
})

test("a malformed chat offer is rejected before opening a PTY or running a command", async (t) => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal-chat-"))
  const marker = join(dir.path, "executed")
  const command = nodeCommand(dir.path, "require('node:fs').writeFileSync(process.argv[2], 'ran')", marker)
  const invalid: [string, (valid: ReturnType<typeof job>) => unknown][] = [
    ["other source", (valid) => ({ ...valid, sourceId: `rdv_${"2".repeat(26)}` })],
    ["other grant", (valid) => ({ ...valid, grantId: randomUUID() })],
    ["malformed ID", (valid) => ({ ...valid, id: "invalid" })],
    ["unknown field", (valid) => ({ ...valid, delivered: true })],
    ["long command", (valid) => ({ ...valid, command: command.padEnd(96_001, " ") })],
    ["command containing NUL", (valid) => ({ ...valid, command: `${command}\0` })],
    ["long working directory", (valid) => ({ ...valid, workdir: "x".repeat(1_025) })],
    ["working directory containing a control character", (valid) => ({ ...valid, workdir: "x\ny" })],
    ["long timeout", (valid) => ({ ...valid, timeoutMs: 2_147_483_648 })],
    ["unknown file task", (valid) => ({ ...valid, fileTask: "unexpected" })],
    ["malformed shell identity", (valid) => ({ ...valid, session: { action: "resume", key: "other" } })],
    ["invalid deadline", (valid) => ({ ...valid, expiresAt: Date.now() + 300_000 })],
    ["missing chat response", () => undefined],
  ]
  for (const [name, corrupt] of invalid) {
    await t.test(name, async () => {
      const pty = fakePty()
      let ready = false
      await assert.rejects(runTerminalHost({
        async request(body) {
          if (body.stop) return response(null)
          assert.ok(body.chat)
          const chatJob = corrupt(job(command, body.chat.grantId))
          if (chatJob === undefined) return { computerId: "test-computer", commands: [open], attached: true }
          return { ...response(null, [open]), chatJob }
        },
        spawn: pty.spawn,
        cwd: dir.path,
        chatSourceId: sourceId,
        signal: AbortSignal.timeout(5_000),
        onReady() { ready = true },
      }), { message: "The terminal relay returned an invalid response." })
      assert.equal(ready, false)
      assert.equal(pty.opens, 0)
      assert.equal(existsSync(marker), false)
    })
  }
})

test("expired offers cannot be run or revived by redelivery", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal-chat-"))
  const marker = join(dir.path, "expired")
  const command = nodeCommand(dir.path, "require('node:fs').writeFileSync(process.argv[2], 'ran')", marker)
  const controller = new AbortController()
  let expired: ReturnType<typeof job> | undefined
  let polls = 0
  const results: ChatCommandResult[] = []
  const running = runTerminalHost({
    async request(body) {
      if (body.stop || !body.chat) return response(null)
      if (body.chat.result) results.push(body.chat.result)
      expired ??= { ...job(command, body.chat.grantId), expiresAt: Date.now() - 1 }
      polls++
      return response(polls === 1 ? expired : { ...expired, expiresAt: Date.now() + 1_000 })
    },
    spawn: fakePty().spawn,
    cwd: dir.path,
    chatSourceId: sourceId,
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]),
    onReady() {},
  })
  try {
    await waitFor(() => polls >= 4, "expired offers to be redelivered")
  } finally {
    controller.abort()
    await running
  }
  assert.equal(existsSync(marker), false)
  assert.deepEqual(results, [])
})

test("a running command is killed when its TTL expires, even if Den still offers it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() })
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal-chat-"))
  const pidFile = join(dir.path, "pid")
  const command = longCommand(dir.path, pidFile)
  const controller = new AbortController()
  const results: ChatCommandResult[] = []
  let offered: ReturnType<typeof job> | undefined
  const running = runTerminalHost({
    async request(body) {
      if (body.stop || !body.chat) return response(null)
      if (body.chat.result) results.push(body.chat.result)
      offered ??= job(command, body.chat.grantId)
      return response(offered, [], false)
    },
    spawn: fakePty().spawn,
    cwd: dir.path,
    chatSourceId: sourceId,
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]),
    onReady() {},
  })
  try {
    await waitFor(() => startedPid(pidFile) > 0, "the chat command to start")
    assert.ok(offered)
    t.mock.timers.setTime(offered.expiresAt)
    await waitFor(() => pidIsGone(startedPid(pidFile)), "the expired chat command to exit")
    assert.deepEqual(results, [])
  } finally {
    controller.abort()
    await running
  }
})

test("relay cancellation discards the job's output and stops it before running the replacement", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal-chat-"))
  const pidFile = join(dir.path, "pid")
  const command = longCommand(dir.path, pidFile)
  const next = nodeCommand(dir.path, `
    const previousPid = Number(require('node:fs').readFileSync(process.argv[2], 'utf8'))
    try {
      process.kill(previousPid, 0)
      process.exitCode = 1
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
      process.stdout.write('next command')
    }
  `, pidFile)
  const controller = new AbortController()
  const pty = fakePty()
  let first: ReturnType<typeof job> | undefined
  let second: ReturnType<typeof job> | undefined
  let cancellationSeen = false
  const results: ChatCommandResult[] = []
  const running = runTerminalHost({
    async request(body) {
      if (body.stop || !body.chat) return response(null)
      first ??= job(command, body.chat.grantId)
      const pid = startedPid(pidFile)
      if (!pid) return response(first, [open])
      if (!cancellationSeen) {
        cancellationSeen = true
        return response(null)
      }
      if (body.chat.result) {
        results.push(body.chat.result)
        return response(null)
      }
      second ??= job(next, body.chat.grantId)
      return response(second)
    },
    spawn: pty.spawn,
    cwd: dir.path,
    chatSourceId: sourceId,
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]),
    onReady() {},
  })
  try {
    await waitFor(() => results.length > 0, "the next job's result")
    assert.equal(pty.kills, 0)
  } finally {
    controller.abort()
    await running
  }
  assert.deepEqual(results, [{ id: second?.id, output: "next command", truncated: false, exitCode: 0 }])
})

test("terminal host shutdown stops in-flight chat work and closes the PTY", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "terminal-chat-"))
  const pidFile = join(dir.path, "pid")
  const pty = fakePty()
  const calls: TerminalHostRequest[] = []
  const controller = new AbortController()
  let chatJob: ReturnType<typeof job> | undefined
  let killedBeforeStop = false
  const command = longCommand(dir.path, pidFile)
  const running = runTerminalHost({
    async request(body) {
      calls.push(body)
      if (body.stop) {
        killedBeforeStop = pty.kills === 1 && pidIsGone(startedPid(pidFile))
        return response(null)
      }
      if (!body.chat) return response(null)
      chatJob ??= job(command, body.chat.grantId)
      return response(chatJob, [open])
    },
    spawn: pty.spawn,
    cwd: dir.path,
    chatSourceId: sourceId,
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]),
    onReady() {},
  })
  try {
    await waitFor(() => startedPid(pidFile) > 0, "the host's chat command to start")
  } finally {
    controller.abort()
    await running
  }
  const pid = startedPid(pidFile)
  await waitFor(() => pidIsGone(pid), "the host's chat command to exit")
  assert.equal(killedBeforeStop, true)
  assert.ok(calls.every((body) => !body.chat?.result))
  assert.equal(calls.at(-1)?.stop, true)
  assert.equal(pty.kills, 1)
})
