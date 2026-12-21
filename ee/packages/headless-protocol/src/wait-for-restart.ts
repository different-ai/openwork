function refusedConnection(error: unknown) {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth += 1) {
    if ("code" in current && current.code === "ECONNREFUSED") return true
  }
  return false
}

/**
 * Wraps `fetch` for a cell fleet (the runner, artifact storage) so that a caller waits out a short restart. Every node
 * leaves at once when the bucket stops answering for longer than a lease round allows, and is back in about ten seconds.
 *
 * Only a refused connection is tried again: nothing was sent, so repeating even a write is safe. A connection lost
 * after it opened is the caller's to judge. The request's own signal still ends the wait.
 */
export function waitForRestart(base: typeof fetch, { waitMs = 15_000 }: { waitMs?: number } = {}): typeof fetch {
  return async (input, init) => {
    const deadline = performance.now() + waitMs
    const repeatable = !(input instanceof Request) && !(init?.body instanceof ReadableStream)
    for (let delay = 250; ; delay = Math.min(delay * 2, 1_000)) {
      try {
        return await base(input, init)
      } catch (error) {
        if (!repeatable || !refusedConnection(error) || performance.now() + delay > deadline) throw error
      }
      await new Promise((resolve) => setTimeout(resolve, delay))
      init?.signal?.throwIfAborted()
    }
  }
}
