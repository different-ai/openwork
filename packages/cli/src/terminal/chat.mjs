import { execFile, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { addAbortListener } from "node:events"
import { lstat, open, rename, unlink } from "node:fs/promises"
import { appendFileSync, mkdtempSync, rmSync } from "node:fs"
import { constants, tmpdir } from "node:os"
import { isAbsolute, join, win32 } from "node:path"
import { defaultShell, terminalEnv } from "./pty.mjs"

const WINDOWS = process.platform === "win32"
const MAX_OUTPUT_BYTES = 32_000
const MAX_TIMEOUT_MS = 2_147_483_647
const TIMED_OUT = 124
const START_FAILED = 127
const ABORTED = 130

function workingDirectory(cwd, workdir) {
  if (workdir === undefined) return cwd
  if (WINDOWS) return win32.resolve(cwd, workdir)
  // Let the OS resolve symlinks before interpreting any subsequent "..".
  return isAbsolute(workdir) ? workdir : `${cwd}/${workdir}`
}

async function stopCommand(child, shell, env) {
  if (!child.pid) return
  try {
    if (!WINDOWS) {
      process.kill(-child.pid, "SIGKILL")
    } else if (child.exitCode === null && child.signalCode === null) {
      // Use the system taskkill directly, not a program found on the user's PATH.
      const taskkill = win32.join(win32.dirname(shell), "taskkill.exe")
      await new Promise((done, fail) => {
        execFile(taskkill, ["/pid", String(child.pid), "/t", "/f"], {
          cwd: win32.dirname(shell), env, windowsHide: true, timeout: 2_000, maxBuffer: 8_192,
        }, (error) => error ? fail(error) : done())
      })
    }
  } catch {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGKILL") } catch { /* The process may already be gone. */ }
    }
  }
}

function shellEnvironment(shell) {
  const env = terminalEnv()
  delete env.TERM
  delete env.COLORTERM
  env.NODE_V8_COVERAGE = ""
  env.PATH ??= WINDOWS ? win32.dirname(shell) : "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
  return env
}

function preview(id, text, exitCode = 0) {
  let remaining = MAX_OUTPUT_BYTES
  let output = ""
  for (const char of text) {
    remaining -= Buffer.byteLength(JSON.stringify(char)) - 2
    if (remaining < 0) break
    output += char
  }
  return { id, output, truncated: remaining < 0, exitCode }
}

async function fileOperation(job, signal, save) {
  const fail = message => preview(job.id, message, 1)
  const { path, text, oldString, newString } = JSON.parse(job.command)
  if (typeof path !== "string" || !isAbsolute(path) || /[\p{Cc}]/u.test(path)
    || (WINDOWS && !/^[a-z]:\\[^:*?"<>|]+$/i.test(path))) return fail("Use an absolute local file path.")
  const before = await lstat(path)
  if (!before.isFile()) return fail("Choose a regular UTF-8 file.")
  const search = job.fileTask === "search"
  if (search ? typeof text !== "string" || !text || /[\r\n]/.test(text)
    : job.fileTask !== "edit" || typeof oldString !== "string" || !oldString || typeof newString !== "string"
      || newString.includes("\0") || before.nlink !== 1) return fail("Choose one regular file and an exact replacement.")
  const handle = await open(path, "r")
  const temp = `${path}.${randomUUID()}.tmp`
  let file
  let madeTemp = false
  try {
    const stats = await handle.stat()
    if (stats.ino !== before.ino || stats.dev !== before.dev || !stats.isFile()) return fail("File changed. Read it again.")
    if (!search) {
      file = await open(temp, "wx", 0o600)
      madeTemp = true
    }
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
    let pending = ""
    let number = 0
    let found = false
    let output = ""
    let overflow = false
    let overlap = 0
    const buffer = Buffer.alloc(64 * 1024)
    for (;;) {
      signal.throwIfAborted()
      const { bytesRead } = await handle.read(buffer)
      pending += decoder.decode(buffer.subarray(0, bytesRead), { stream: !!bytesRead })
      if (pending.includes("\0")) return fail("Choose a UTF-8 text file.")
      if (search) {
        const lines = pending.split(/\r?\n/)
        pending = bytesRead ? lines.pop() : ""
        for (const line of lines) {
          number++
          if (!line.includes(text)) continue
          const match = `${found ? "\n" : ""}${number}: ${line}`
          found = true
          if (overflow) save?.(match)
          else {
            output += match
            if (output.length > MAX_OUTPUT_BYTES) {
              save?.(output)
              overflow = true
              output = output.slice(0, MAX_OUTPUT_BYTES + 1)
            }
          }
        }
      } else {
        const index = pending.indexOf(oldString)
        if (index >= 0) {
          if (found) return fail("Expected one match. Read the file and include more context.")
          found = true
          await file.writeFile(pending.slice(0, index) + newString, { signal })
          pending = pending.slice(index + 1)
          overlap = oldString.length - 1
          if (pending.includes(oldString)) return fail("Expected one match. Read the file and include more context.")
        }
        let end = bytesRead ? Math.max(0, pending.length - oldString.length + 1) : pending.length
        if (end && /[\uD800-\uDBFF]/.test(pending[end - 1])) end--
        if (end > overlap) await file.writeFile(pending.slice(overlap, end), { signal })
        overlap = Math.max(0, overlap - end)
        pending = pending.slice(end)
      }
      if (!bytesRead) break
    }
    if (search) {
      const result = preview(job.id, output || "No matches.")
      if (result.truncated && !overflow) save?.(output)
      return result
    }
    if (!found) return fail("Expected one match. Read the file and include more context.")
    await file.chmod(before.mode & 0o777)
    await file.close()
    await handle.close()
    const current = await lstat(path)
    if (current.dev !== before.dev || current.ino !== before.ino || current.ctimeMs !== before.ctimeMs
      || current.size !== before.size) return fail("File changed. Read it again.")
    signal.throwIfAborted()
    await rename(temp, path)
    madeTemp = false
    return preview(job.id, "Replaced one match.")
  } finally {
    await handle.close()
    await file?.close()
    if (madeTemp) await unlink(temp).catch(() => {})
  }
}

// One private process per chat/access revision. Never send chat input to the viewer's PTY.
export function createChatRunner(cwd) {
  const sessions = new Map()
  const logs = new Map()
  let folder
  function save(id, text) {
    if (!text || logs.get(id) === null) return
    try {
      folder ??= mkdtempSync(join(tmpdir(), "openwork-output-"))
      const path = logs.get(id) ?? join(folder, randomUUID())
      appendFileSync(path, text, { mode: 0o600 })
      logs.set(id, path)
    } catch { logs.set(id, null) }
  }
  async function page(job) {
    const { id, offset } = JSON.parse(job.command)
    const path = logs.get(id)
    if (!path || !Number.isSafeInteger(offset) || offset < 0) return preview(job.id, "Output unavailable.", 1)
    const file = await open(path, "r")
    try {
      const buffer = Buffer.alloc(MAX_OUTPUT_BYTES + 4)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
      const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(buffer.subarray(0, bytesRead), { stream: true })
      return preview(job.id, text)
    } finally { await file.close() }
  }
  const shell = defaultShell()
  const env = shellEnvironment(shell)
  async function close(state) {
    if (sessions.get(state.key) !== state) return
    sessions.delete(state.key)
    state.pending?.finish(1, "The private shell stopped. Check the computer before retrying.")
    state.child.stdin.destroy()
    await stopCommand(state.child, shell, env)
    state.child.stdout.destroy()
    state.child.stderr.destroy()
  }
  function start(key) {
    const child = spawn(shell, WINDOWS ? ["/d", "/q", "/v:off", "/k", "prompt $H"] : ["-s"], {
      cwd, env, detached: !WINDOWS, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    })
    const state = { key, child }
    sessions.set(key, state)
    const stopped = () => { void close(state) }
    child.once("error", stopped)
    child.once("exit", stopped)
    child.stdin.on("error", stopped)
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8")
      stream.on("data", chunk => state.pending?.capture(chunk, stream === child.stdout))
    }
    if (!WINDOWS) child.stdin.write("exec 2>&1\n")
    return state
  }
  async function run(job, signal) {
    if (job.fileTask === "output") return page(job)
    if (!job.session) return runChatCommand(job, cwd, signal, text => save(job.id, text))
    const { key, action } = job.session
    const fail = message => preview(job.id, message, 1)
    const timeout = Math.min(job.timeoutMs, MAX_TIMEOUT_MS, job.expiresAt - Date.now())
    if (timeout <= 0 || signal.aborted) return fail("The job expired before it ran.")
    let state = sessions.get(key)
    if (action === "start") {
      if (state) return fail("Close the existing private shell first or resume it.")
      state = start(key)
    }
    if (!state || state.pending) return fail("No idle private shell in this chat. Check earlier runs or start a new shell.")
    if (action === "close") {
      await close(state)
      return preview(job.id, "Private shell closed.")
    }
    const marker = `ow_${randomUUID()}:`
    const { promise, resolve } = Promise.withResolvers()
    let output = ""
    let tail = ""
    let spilled = false
    const append = value => {
      const text = WINDOWS ? value.replace(/\x08/g, "") : value
      if (spilled) return save(job.id, text)
      output += text
      if (output.length > MAX_OUTPUT_BYTES) {
        save(job.id, output)
        spilled = true
        output = output.slice(0, MAX_OUTPUT_BYTES + 1)
      }
    }
    state.pending = {
      finish(code, text) {
        state.pending = undefined
        const result = preview(job.id, text, code)
        if (!spilled && result.truncated) save(job.id, text)
        resolve(result)
      },
      capture(chunk, stdout) {
        if (!stdout) return append(chunk)
        const scan = tail + chunk
        const status = new RegExp(`${marker}(-?\\d{1,10})\\r?\\n`).exec(scan)
        if (!status) {
          tail = scan.slice(-80)
          append(scan.slice(0, -80))
          return
        }
        append(scan.slice(0, status.index))
        state.pending.finish(Number(status[1]), output)
      },
    }
    const abort = addAbortListener(signal, () => { void close(state) })
    const timer = job.timeoutMs === MAX_TIMEOUT_MS ? undefined : setTimeout(() => { void close(state) }, timeout)
    try {
      const line = WINDOWS ? `${job.command}\r\n@echo ${marker}%errorlevel%\r\n`
        : `eval '${job.command.replaceAll("'", "'\\''")}' </dev/null\ncommand printf '${marker}%s\\n' "$?"\n`
      state.child.stdin.write(line)
      return await promise
    } finally {
      clearTimeout(timer)
      abort[Symbol.dispose]()
    }
  }
  return { run, async dispose() {
    await Promise.all([...sessions.values()].map(close))
    if (folder) rmSync(folder, { recursive: true, force: true })
  } }
}

export async function runChatCommand(job, cwd, signal, save) {
  const result = (exitCode, output = "", truncated = false) => ({ id: job.id, output, truncated, exitCode })
  if (signal.aborted) return result(ABORTED)
  const timeoutMs = Math.min(MAX_TIMEOUT_MS, job.timeoutMs, job.expiresAt - Date.now())
  if (timeoutMs <= 0) return result(TIMED_OUT)
  if (job.session) return result(START_FAILED, "A private shell is required for this job.")
  if (job.fileTask) {
    const stop = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    return fileOperation(job, stop, save).catch(() => result(1, "Could not complete the file operation. Check the file, encoding and permissions."))
  }
  const deadline = job.timeoutMs === MAX_TIMEOUT_MS ? Infinity : performance.now() + timeoutMs
  const expired = () => performance.now() >= deadline || Date.now() >= job.expiresAt

  // Reuse the PTY's environment allowlist without advertising a terminal on pipes.
  const shell = defaultShell()
  const env = shellEnvironment(shell)
  const startFailed = () => result(START_FAILED, "Could not start the native shell in the requested working directory.")
  let child
  try {
    const workdir = workingDirectory(cwd, job.workdir)
    // CMD silently falls back to the Windows directory for a UNC working directory.
    if (WINDOWS && workdir.startsWith("\\\\")) return startFailed()
    if (expired()) return result(TIMED_OUT)
    child = spawn(shell, WINDOWS
      ? ["/d", "/s", "/v:off", "/c", `"${job.command}"`]
      : ["-c", "--", job.command], {
      cwd: workdir,
      env,
      detached: !WINDOWS,
      windowsHide: true,
      windowsVerbatimArguments: WINDOWS,
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch {
    return startFailed()
  }

  let output = ""
  let remaining = MAX_OUTPUT_BYTES
  let truncated = false
  function capture(text) {
    if (!text) return
    if (truncated) return save?.(text)
    // Bound the quoted JSON too: the same 128 KiB request can carry an escaped PTY chunk.
    const bytes = Buffer.byteLength(JSON.stringify(text)) - 2
    if (bytes <= remaining) {
      output += text
      remaining -= bytes
      return
    }
    let end = 0
    for (const character of text) {
      const size = Buffer.byteLength(JSON.stringify(character)) - 2
      if (size > remaining) break
      remaining -= size
      end += character.length
    }
    save?.(output + text)
    output += text.slice(0, end)
    truncated = true
  }
  for (const stream of [child.stdout, child.stderr]) {
    if (!stream) continue
    // Decode each pipe separately; a code point may straddle its chunks.
    stream.setEncoding("utf8")
    stream.on("data", capture)
  }

  let stopping
  const stop = () => stopping ??= stopCommand(child, shell, env)
  // The shell can exit before its descendants close the inherited pipes.
  if (!WINDOWS) child.once("exit", stop)
  const { promise: closed, resolve: onClose } = Promise.withResolvers()
  let failed = false
  child.on("error", () => { failed = true })
  child.once("close", (code, exitSignal) => onClose({ code, exitSignal }))

  const { promise: interrupted, resolve: interrupt } = Promise.withResolvers()
  const abort = addAbortListener(signal, () => interrupt())
  const timer = deadline === Infinity ? undefined : setTimeout(interrupt, Math.max(0, Math.ceil(deadline - performance.now())))
  let exit
  try {
    exit = await Promise.race([closed, interrupted])
  } finally {
    clearTimeout(timer)
    abort[Symbol.dispose]()
  }
  if (exit && !signal.aborted && !expired()) {
    if (failed) return startFailed()
    return result(exit.code ?? (128 + (constants.signals[exit.exitSignal] ?? 0)), output, truncated)
  }

  await stop()
  // Do not wait for pipes held open by descendants outside the process group.
  child.stdout?.destroy()
  child.stderr?.destroy()
  await closed
  return signal.aborted ? result(ABORTED) : result(TIMED_OUT, output, truncated)
}
