export type ChatCommandJob = {
  id: string
  command: string
  workdir?: string
  timeoutMs: number
  /** Relay deadline in Unix milliseconds. */
  expiresAt: number
}

export type ChatCommandResult = {
  id: string
  /** A bounded preview of combined standard output and standard error. */
  output: string
  truncated: boolean
  exitCode: number
}

export function runChatCommand(job: ChatCommandJob, cwd: string, signal: AbortSignal): Promise<ChatCommandResult>
