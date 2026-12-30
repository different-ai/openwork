type Client = {
  discover(): Promise<{ operations: { action: string }[] }>
  call(action: string, input: unknown, options?: { signal?: AbortSignal }): Promise<unknown>
  close(): void
}
export function mountDaybook(root: Document | ShadowRoot, client: Client, options?: {
  onCapture?(active: boolean): void
  tap?: string
  transcribeLabel?: string
  scope?: string
}): () => void
