import { spawn } from "node:child_process"
import { homedir } from "node:os"
import { createInterface } from "node:readline/promises"

/** Everything the command touches outside its own code, so tests can replace it. */
export type Io = {
  env: Record<string, string | undefined>
  homeDir: string
  interactive: boolean
  out(text: string): void
  err(text: string): void
  confirm(question: string): Promise<boolean>
  approveReload?(digest: string, signal: AbortSignal): Promise<boolean>
  prompt?(question: string): Promise<string>
  piped(): Promise<string | null>
  hidden(question: string): Promise<string>
  fetch: typeof fetch
  sleep(ms: number): Promise<void>
  exec(program: string, args: string[], options: ExecOptions): Promise<number>
}

/** What a started program prints goes through `out` and `err` before it is shown, so a private value can be replaced. */
export type OutputFilter = { push(text: string): string; end(): string }
export type ExecOptions = { env: Record<string, string | undefined>; out: OutputFilter; err: OutputFilter }

/** A failure the person can act on: `code` is stable for scripts, `message` is for reading. */
export class CliError extends Error {
  readonly code: string
  readonly details: unknown

  constructor(code: string, message: string, details?: unknown) {
    super(message)
    this.code = code
    this.details = details
  }
}

export function processIo(): Io {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY) && !process.env.CI
  return {
    env: process.env,
    homeDir: homedir(),
    interactive,
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
    prompt: async question => {
      const reader = createInterface({ input: process.stdin, output: process.stderr })
      try { return (await reader.question(question)).trim() } finally { reader.close() }
    },
    confirm: async (question) => {
      const prompt = createInterface({ input: process.stdin, output: process.stderr })
      try {
        const answer = await prompt.question(`${question} [y/N] `)
        return /^y(es)?$/i.test(answer.trim())
      } finally {
        prompt.close()
      }
    },
    approveReload: async (digest, signal) => {
      const input = process.stdin
      if (signal.aborted || input.readableEnded || input.destroyed) return false
      const lines = createInterface({ input, terminal: false })
      const end = () => lines.close()
      signal.addEventListener("abort", end, { once: true })
      try {
        for await (const line of lines) return !signal.aborted && line.trim() === "approve " + digest
        return false
      } finally {
        signal.removeEventListener("abort", end)
        lines.close()
        input.pause()
      }
    },
    piped: async () => {
      if (process.stdin.isTTY) return null
      process.stdin.setEncoding("utf8")
      let text = ""
      for await (const chunk of process.stdin) text += chunk
      return text
    },
    hidden: (question) =>
      new Promise((resolve, reject) => {
        const input = process.stdin
        process.stderr.write(question)
        input.setRawMode(true)
        input.resume()
        input.setEncoding("utf8")
        let value = ""
        const finish = () => {
          input.off("data", onData)
          input.setRawMode(false)
          input.pause()
          process.stderr.write("\n")
        }
        const onData = (chunk: string) => {
          for (const char of chunk) {
            if (char === "\r" || char === "\n" || char === "\u0004") {
              finish()
              resolve(value)
              return
            }
            if (char === "\u0003") {
              finish()
              reject(new CliError("aborted", "Aborted."))
              return
            }
            value = char === "\u007f" || char === "\b" ? value.slice(0, -1) : value + char
          }
        }
        input.on("data", onData)
      }),
    fetch: globalThis.fetch,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    exec: (program, args, options) =>
      new Promise((resolve, reject) => {
        const child = spawn(program, args, { env: options.env, stdio: ["inherit", "pipe", "pipe"] })
        child.stdout.setEncoding("utf8")
        child.stderr.setEncoding("utf8")
        child.stdout.on("data", (text: string) => process.stdout.write(options.out.push(text)))
        child.stderr.on("data", (text: string) => process.stderr.write(options.err.push(text)))
        child.on("error", reject)
        child.on("close", (code, signal) => {
          process.stdout.write(options.out.end())
          process.stderr.write(options.err.end())
          resolve(code ?? (signal ? 1 : 0))
        })
      }),
  }
}
