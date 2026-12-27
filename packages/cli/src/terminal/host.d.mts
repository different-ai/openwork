import type { ChatCommandResult } from "./chat.mjs"

export type TerminalHostRequest = {
  code: string
  ack: number
  output?: { seq: number; data: string }
  stop?: boolean
  renew?: boolean
  chat?: { sourceId: string; grantId: string; result?: ChatCommandResult }
}

export type TerminalHostReady = { code: string; computerId: string }

type Subscription = { dispose(): void }
type Pty = {
  onData(listener: (data: string) => void): Subscription
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): Subscription
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
}

export type TerminalPtySpawn = (
  file: string,
  args: string[],
  options: { name: string; cwd: string; cols: number; rows: number; env: NodeJS.ProcessEnv },
) => Pty

export function runTerminalHost(options: {
  /** Honor cancellation, and reject HTTP failures with a numeric status. */
  request(body: TerminalHostRequest, signal: AbortSignal): Promise<unknown>
  spawn: TerminalPtySpawn
  cwd: string
  signal: AbortSignal
  /** Explicitly grant chat command access to this source computer. */
  chatSourceId?: string
  onReady(terminal: TerminalHostReady): void
}): Promise<void>
