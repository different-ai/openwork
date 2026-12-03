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
    confirm: async (question) => {
      const prompt = createInterface({ input: process.stdin, output: process.stderr })
      try {
        const answer = await prompt.question(`${question} [y/N] `)
        return /^y(es)?$/i.test(answer.trim())
      } finally {
        prompt.close()
      }
    },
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
