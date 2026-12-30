/** One caller, one ordered input sequence. Close when the view unmounts. */
export type Channel = {
  readonly mode: "watch" | "control"
  readonly signal: AbortSignal
  /** Wait for the next binary message. Only one outstanding read is supported. */
  next(): Promise<Uint8Array>
  /** The host never retries input after an uncertain result. */
  send(input: Record<string, unknown>): Promise<void>
  close(): void
}
export type OpenChannel = (target: `${string}.${string}`, options?: {
  mode?: "watch" | "control"
  signal?: AbortSignal
}) => Promise<Channel>
