import { execFile, spawn } from "node:child_process"
import { addAbortListener } from "node:events"
import { constants } from "node:os"
import { isAbsolute, win32 } from "node:path"
import { defaultShell, terminalEnv } from "./pty.mjs"

const WINDOWS = process.platform === "win32"
const MAX_OUTPUT_BYTES = 32_000
const MAX_TIMEOUT_MS = 120_000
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

export async function runChatCommand(job, cwd, signal) {
  const result = (exitCode, output = "", truncated = false) => ({ id: job.id, output, truncated, exitCode })
  if (signal.aborted) return result(ABORTED)
  const timeoutMs = Math.min(MAX_TIMEOUT_MS, job.timeoutMs, job.expiresAt - Date.now())
  if (timeoutMs <= 0) return result(TIMED_OUT)
  const deadline = performance.now() + timeoutMs
  const expired = () => performance.now() >= deadline || Date.now() >= job.expiresAt

  // Reuse the PTY's environment allowlist without advertising a terminal on pipes.
  const shell = defaultShell()
  const env = terminalEnv()
  delete env.TERM
  delete env.COLORTERM
  // Node implicitly forwards this variable when it isn't explicitly overridden.
  env.NODE_V8_COVERAGE = ""
  env.PATH ??= WINDOWS ? win32.dirname(shell) : "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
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
    if (truncated || !text) return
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
  const timer = setTimeout(interrupt, Math.max(0, Math.ceil(deadline - performance.now())))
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
