export type ModelAvailability = {
  route: { protocol: string }
  model: { capabilities: readonly string[] }
}

export type ModelRequest = {
  instructions?: string
  max_output_tokens?: number
  reasoning?: { effort?: string, experimental?: object }
  tools?: readonly object[]
}

export type ModelBehavior = {
  label: string
  description?: string
  available?(context: ModelAvailability): boolean
  configure(context: { request: ModelRequest }): ModelRequest
  onEvent?(event: { type: "provider.rest", wakeAt: number }, context: {
    session: { sleepUntil(wakeAt: number): Promise<void> }
  }): Promise<void>
}
