import type { EnterpriseMcpDiscoveryCheck } from "@openwork/mcp-enterprise-client"
import type { SSEStreamingApi } from "hono/streaming"

export async function streamMcpDiscovery<Result>(input: {
  stream: SSEStreamingApi
  signal: AbortSignal
  cancelStreamOnRequestAbort: boolean
  discover: (signal: AbortSignal, onCheck: (check: EnterpriseMcpDiscoveryCheck) => void) => Promise<Result>
}): Promise<void> {
  const controller = new AbortController()
  let closed = false
  const close = () => {
    closed = true
    controller.abort()
  }
  const onRequestAbort = () => {
    close()
    if (input.cancelStreamOnRequestAbort) input.stream.abort()
  }
  input.stream.onAbort(close)
  input.signal.addEventListener("abort", onRequestAbort, { once: true })
  if (input.signal.aborted) onRequestAbort()
  let pending = Promise.resolve()
  const enqueue = (event: string, data: unknown) => {
    pending = pending.then(async () => {
      if (!closed) await input.stream.writeSSE({ event, data: JSON.stringify(data) })
    }).catch(close)
  }
  try {
    if (closed) return
    const result = await input.discover(controller.signal, (check) => enqueue("check", check))
    enqueue("result", result)
  } catch {
    enqueue("error", { message: "The server check could not finish. Try again." })
  } finally {
    await pending
    close()
    input.signal.removeEventListener("abort", onRequestAbort)
  }
}
