export type Channel = {
  readonly mode: "watch" | "control"
  readonly signal: AbortSignal
  next(): Promise<Uint8Array>
  send(input: Record<string, unknown>): Promise<void>
  close(): void
}
export type OpenChannel = (target: `${string}.${string}`, options?: {
  mode?: "watch" | "control"
  signal?: AbortSignal
}) => Promise<Channel>
