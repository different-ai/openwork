import { homedir } from "node:os"
import { win32 } from "node:path"

const WINDOWS = process.platform === "win32"
const TERM = "xterm-256color"
const OUTPUT_CHUNK_SIZE = 16_384
const MAX_PENDING_OUTPUT = 8 * OUTPUT_CHUNK_SIZE
const OUTPUT_SKIPPED = "\r\n[OpenWork: some terminal output was skipped]\r\n"
const ENV_KEYS = [
  "PATH", "HOME", "USER", "LOGNAME", "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE",
  "LC_MESSAGES", "LC_COLLATE", "LC_MONETARY", "LC_NUMERIC", "LC_TIME", "TZ", "TEMP", "TMP", "TMPDIR",
]
const WINDOWS_ENV_KEYS = [
  "SystemDrive", "USERPROFILE", "USERNAME", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
  "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "PATHEXT",
]

function windowsDirectory() {
  const root = process.env.SystemRoot || process.env.windir || ""
  return /^[a-z]:[/\\]/i.test(root) ? win32.normalize(root) : "C:\\Windows"
}

export function defaultShell() {
  return WINDOWS ? win32.join(windowsDirectory(), "System32", "cmd.exe") : "/bin/sh"
}

/** @param {NodeJS.ProcessEnv} [source] */
export function terminalEnv(source = process.env) {
  /** @type {Record<string, string>} */
  const env = { TERM, COLORTERM: "truecolor" }
  if (WINDOWS) {
    const values = new Map(Object.entries(source).map(([key, value]) => [key.toUpperCase(), value]))
    for (const key of [...ENV_KEYS, ...WINDOWS_ENV_KEYS]) {
      const value = values.get(key.toUpperCase())
      if (typeof value === "string") env[key] = value
    }
    env.SystemRoot = windowsDirectory()
    env.windir = env.SystemRoot
    env.ComSpec = defaultShell()
  } else {
    for (const key of ENV_KEYS) {
      const value = source[key]
      if (typeof value === "string") env[key] = value
    }
  }
  return env
}

/** @param {string} data @param {number} index */
function splitsSurrogatePair(data, index) {
  const before = data.charCodeAt(index - 1)
  const after = data.charCodeAt(index)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

/**
 * @typedef {{seq: number, type: "open" | "input" | "resize" | "close", data?: string, cols?: number, rows?: number}} Command
 * @typedef {{seq: number, data: string}} Output
 * @typedef {{dispose(): void}} Subscription
 * @typedef {{
 *   onData(listener: (data: string) => void): Subscription,
 *   onExit(listener: (event: {exitCode: number, signal?: number}) => void): Subscription,
 *   write(data: string): void,
 *   resize(cols: number, rows: number): void,
 *   kill(signal?: string): void,
 * }} Pty
 * @typedef {{child: Pty, subscriptions: Subscription[]}} OpenPty
 */

/**
 * @param {{
 *   spawn: (shell: string, args: string[], options: {name: string, cols: number, rows: number, cwd: string, env: NodeJS.ProcessEnv}) => Pty,
 *   cwd?: string,
 *   shell?: string,
 *   env?: NodeJS.ProcessEnv,
 * }} options
 */
export function createPtyHost({ spawn, cwd = homedir(), shell = defaultShell(), env = process.env }) {
  const childEnv = terminalEnv(env)
  // CMD's /d disables registry AutoRun. POSIX sh is interactive on the PTY and gets no ENV.
  const args = WINDOWS && win32.basename(shell).toLowerCase() === "cmd.exe" ? ["/d"] : []
  /** @type {OpenPty | undefined} */
  let terminal
  let disposed = false
  let lastCommand = 0
  let lastOutput = 0
  /** @type {Output | undefined} */
  let inFlight
  let pending = ""
  let skippedOutput = false

  /** @param {string} data */
  function queueOutput(data) {
    const combined = pending + data
    let start = combined.length - MAX_PENDING_OUTPUT
    if (start <= 0) {
      pending = combined
      return
    }
    if (splitsSurrogatePair(combined, start)) start += 1
    // Copy the tail so a slice cannot keep the discarded output in memory.
    pending = Buffer.from(combined.slice(start), "utf16le").toString("utf16le")
    skippedOutput = true
  }

  /** @param {boolean} kill */
  function releaseTerminal(kill) {
    if (!terminal) return
    const { child, subscriptions } = terminal
    terminal = undefined
    for (const subscription of subscriptions) subscription.dispose()
    if (!kill) return
    try {
      if (WINDOWS) child.kill()
      else child.kill("SIGKILL")
    } catch {
      // The PTY can exit between the command and the kill.
    }
  }

  /** @param {number} cols @param {number} rows */
  function openTerminal(cols, rows) {
    if (terminal) return
    try {
      const child = spawn(shell, args, { name: TERM, cols, rows, cwd, env: childEnv })
      /** @type {OpenPty} */
      const opened = { child, subscriptions: [] }
      terminal = opened
      opened.subscriptions.push(child.onData((data) => {
        if (terminal === opened) queueOutput(data)
      }))
      opened.subscriptions.push(child.onExit(({ exitCode, signal }) => {
        if (terminal !== opened) return
        releaseTerminal(false)
        const status = signal ? `signal ${signal}` : `code ${exitCode}`
        queueOutput(`\r\n[OpenWork: terminal exited (${status})]\r\n`)
      }))
    } catch {
      releaseTerminal(true)
      queueOutput("\r\n[OpenWork: could not start the terminal]\r\n")
    }
  }

  return {
    /** @param {Command} command */
    apply(command) {
      if (disposed) return
      const { seq, type, data, cols, rows } = command
      if (!Number.isSafeInteger(seq) || seq < 1 || seq > lastCommand + 1) {
        throw new Error("Invalid terminal command sequence.")
      }
      if (seq <= lastCommand) return

      switch (type) {
        case "open":
        case "resize": {
          const width = type === "open" && cols === undefined ? 80 : cols
          const height = type === "open" && rows === undefined ? 24 : rows
          if (width === undefined || !Number.isInteger(width) || width < 20 || width > 500
            || height === undefined || !Number.isInteger(height) || height < 5 || height > 200) {
            throw new Error("Invalid terminal size.")
          }
          if (type === "open") openTerminal(width, height)
          else terminal?.child.resize(width, height)
          break
        }
        case "input":
          if (typeof data !== "string" || data.length > 4096) throw new Error("Invalid terminal input.")
          terminal?.child.write(data)
          break
        case "close":
          if (terminal) {
            releaseTerminal(true)
            queueOutput("\r\n[OpenWork: terminal closed]\r\n")
          }
          break
        default:
          throw new Error("Invalid terminal command.")
      }
      lastCommand = seq
    },
    peek() {
      if (inFlight || !pending) return inFlight
      const data = skippedOutput ? OUTPUT_SKIPPED + pending : pending
      let end = Math.min(data.length, OUTPUT_CHUNK_SIZE)
      if (splitsSurrogatePair(data, end)) end -= 1
      inFlight = Object.freeze({ seq: ++lastOutput, data: data.slice(0, end) })
      pending = data.slice(end)
      skippedOutput = false
      return inFlight
    },
    /** @param {number} seq */
    ack(seq) {
      if (inFlight?.seq === seq) inFlight = undefined
    },
    dispose() {
      if (disposed) return
      disposed = true
      releaseTerminal(true)
      inFlight = undefined
      pending = ""
    },
  }
}
