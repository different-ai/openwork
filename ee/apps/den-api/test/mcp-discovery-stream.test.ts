import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { setImmediate } from "node:timers/promises"
import { test } from "node:test"
import { SSEStreamingApi } from "hono/streaming"
import { streamMcpDiscovery } from "../src/routes/org/mcp-discovery-stream.js"

for (const cancelStreamOnRequestAbort of [true, false]) {
  const flag = cancelStreamOnRequestAbort ? "on" : "off"
  test(`request abort with a backpressured discovery write (flag ${flag})`, { timeout: 5_000 }, async () => {
    const tracePath = cancelStreamOnRequestAbort ? process.env.MCP_DISCOVERY_TEST_TRACE : undefined
    const trace: string[] = []
    const observe = (action: string | null, state: Record<string, unknown> = {}) => {
      if (tracePath) trace.push(JSON.stringify({ action, state }))
    }
    const secondWrite = Promise.withResolvers<void>()
    const writes: (string | undefined)[] = []
    class ObservedStream extends SSEStreamingApi {
      override async writeSSE(message: Parameters<SSEStreamingApi["writeSSE"]>[0]) {
        const active = writes.push(message.event)
        observe("WriteSSE", { active })
        await super.writeSSE(message)
        observe(this.aborted ? "WriteReleasedByAbort" : "WriteAccepted", { active: 0 })
      }
      override write(data: string | Uint8Array) {
        const writing = super.write(data)
        if (writes.length === 2) secondWrite.resolve()
        return writing
      }
    }

    const { readable, writable } = new TransformStream()
    const stream = new ObservedStream(writable, readable)
    const request = new AbortController()
    let discoverySignal: AbortSignal | undefined
    let finished = false
    observe(null, { phase: "beforeDiscover", requestAborted: request.signal.aborted, streamAborted: stream.aborted })
    const completion = streamMcpDiscovery({
      stream,
      signal: request.signal,
      cancelStreamOnRequestAbort,
      discover: async (signal, onCheck) => {
        discoverySignal = signal
        observe("Discover", { phase: "discovering" })
        onCheck({ id: "server", status: "running" })
        observe("EnqueueCheck", { checks: 1 })
        onCheck({ id: "server", status: "passed" })
        observe("EnqueueCheck", { checks: 2 })
        return { ok: true }
      },
    }).then(() => {
      finished = true
      observe("Finish", { phase: "finished" })
    })
    try {
      // Hono buffers the first write. The second is in flight with no body reader.
      await secondWrite.promise
      assert.equal(finished, false)
      request.abort()
      assert.equal(discoverySignal?.aborted, true)
      observe("OnRequestAbort", { requestAborted: request.signal.aborted, streamAborted: stream.aborted })
      await setImmediate()
      assert.equal(finished, cancelStreamOnRequestAbort)
      assert.equal(stream.aborted, cancelStreamOnRequestAbort)
      assert.deepEqual(writes, ["check", "check"], "request abort skips the queued result write")
      if (tracePath) writeFileSync(tracePath, `${trace.join("\n")}\n`)
    } finally {
      await stream.responseReadable.cancel()
      await completion
    }
  })
}
