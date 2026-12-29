export type ChatCommandJob = {
  id: string
  command: string
  workdir?: string
  session?: { key: string; action: "start" | "resume" | "close" }
  fileTask?: "search" | "edit" | "output"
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
export function createChatRunner(cwd: string): {
  run(job: ChatCommandJob, signal: AbortSignal): Promise<ChatCommandResult>
  dispose(): Promise<unknown>
}
