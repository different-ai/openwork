import assert from "node:assert/strict"
import test from "node:test"
import { publicEventStream } from "./event-stream.mjs"
import { createQueueEvents } from "./turn-queue.mjs"

const encoder = new TextEncoder()

function nativeChunks(chunks) {
  let index = 0
  return new Response(new ReadableStream({
    pull(controller) {
      if (index === chunks.length) controller.close()
      else {
        const chunk = chunks[index++]
        controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk)
      }
    },
  }))
}

test("joins split UTF-8, data lines, and frame boundaries without changing event and id", async () => {
  const source = 'event: inbox\r\nid: 002\r\ndata: {"type":"session.inbox.enqueued","title":"Café",\r\ndata: "openworkPromptContext":"private"}\r\n\r\ndata: {"type":"session.text.delta","delta":"next"}\n\n'
  const response = publicEventStream(nativeChunks(Array.from(encoder.encode(source), byte => Uint8Array.of(byte))))
  assert.equal(response.headers.get("content-type"), "text/event-stream")
  assert.equal(response.headers.get("cache-control"), "no-store")
  assert.equal(response.headers.get("x-accel-buffering"), "no")
  assert.equal(await response.text(), 'event: inbox\r\nid: 002\r\ndata: {"type":"session.inbox.enqueued","title":"Café"}\r\n\r\ndata: {"type":"session.text.delta","delta":"next"}\n\n')
})

test("redacts nested inbox context and normalizes internal provider IDs only", async () => {
  const source = {
    type: "session.inbox.enqueued",
    data: {
      openworkServerContext: "private",
      inbox: [{ prompt: { openworkPromptContext: { private: true }, text: "visible" } }],
      models: ["openwork-responses", "openwork-anthropic", "openwork-google", "other"].map(providerID => ({ providerID })),
      label: "openwork-responses",
    },
  }
  const response = publicEventStream(nativeChunks([`data: ${JSON.stringify(source)}\n\n`]))
  assert.deepEqual(JSON.parse((await response.text()).slice(6)), {
    type: "session.inbox.enqueued",
    data: {
      inbox: [{ prompt: { text: "visible" } }],
      models: ["openwork", "openwork", "openwork", "other"].map(providerID => ({ providerID })),
      label: "openwork-responses",
    },
  })
})

test("drops invalid and disallowed data frames entirely while passing heartbeats and public events", async () => {
  const before = ': heartbeat\r\n\r\ndata: {"type":"server.connected"}\n\n'
  const after = ': second\n\ndata: {"type":"permission.asked"}\n\ndata: {"type":"form.asked"}\n\n'
  const blocked = [
    "not JSON\ndata: or this",
    '{}',
    'null',
    '[]',
    '{"type":42}',
    '{"type":"server.connected.extra"}',
    '{"type":"config.updated"}',
    '{"type":"credential.switched"}',
    '{"type":"plugin.updated"}',
  ].map(data => `: dropped\nevent: dropped\nid: dropped\ndata: ${data}\n\n`)
  const response = publicEventStream(nativeChunks([before, ...blocked, after, 'data: {"type":"session.text.delta"}\n']))
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), encoder.encode(before + after))
})

test("sanitizes CR-delimited frames and recognizes a leading BOM", async () => {
  const source = '\uFEFFdata: {"type":"session.inbox.enqueued","openworkServerContext":true}\r\rdata: {"type":"session.text.delta","providerID":"openwork-google"}\r\r'
  const response = publicEventStream(nativeChunks(Array.from(encoder.encode(source), byte => Uint8Array.of(byte))))
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), encoder.encode('\uFEFFdata: {"type":"session.inbox.enqueued"}\r\rdata: {"type":"session.text.delta","providerID":"openwork"}\r\r'))
})

test("drops a disallowed first frame and its BOM without affecting the next frame", async () => {
  const next = 'data: {"type":"session.text.delta"}\r\r'
  const source = '\uFEFFid: dropped\rdata: {"type":"config.updated"}\r\r' + next
  const response = publicEventStream(nativeChunks(Array.from(encoder.encode(source), byte => Uint8Array.of(byte))))
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), encoder.encode(next))
})

test("drops oversized frames without emitting any of their fields and resumes after the delimiter", async () => {
  const block = "x".repeat(1024 * 1024)
  const response = publicEventStream(nativeChunks(['id: dropped\r\ndata: {"type":"session.text.delta","delta":"', block, block, '"}\r\n', "\r", "\n: alive\n\n"]))
  assert.equal(await response.text(), ": alive\n\n")
})

test("shows child lifecycle and root-scoped approvals without exposing other job types", async () => {
  const child = "ses_child"
  const root = "ses_root"
  const events = [
    { type: "session.execution.started", data: { sessionID: child } },
    { type: "session.tool.started", data: { sessionID: child, providerID: "openwork-responses", openworkPromptContext: "private" } },
    { type: "permission.asked", data: { sessionID: child, id: "per_test", metadata: { description: "Edit file" } } },
    { type: "permission.replied", data: { sessionID: child, requestID: "per_test", reply: "once" } },
    { type: "experimental.job.updated", data: { info: { kind: "subagent", sessionID: root, childSessionID: child } } },
    { type: "experimental.job.updated", data: { info: { kind: "shell", sessionID: root } } },
    { type: "permission.asked", data: { sessionID: "ses_missing", id: "per_missing" } },
  ]
  const response = publicEventStream(nativeChunks(events.map(event => `data: ${JSON.stringify(event)}\n\n`)), {
    async rootOf(id) { if (id === child) return root; throw new Error("Session missing") },
  })
  const received = (await response.text()).trim().split("\n\n").map(frame => JSON.parse(frame.slice(6)))
  assert.equal(received.length, 5)
  assert.equal(received[0].data.sessionID, child)
  assert.deepEqual(received[1].data, { sessionID: child, providerID: "openwork" })
  assert.deepEqual(received[2].data.metadata, { description: "Edit file", openworkChildSessionID: child })
  assert.equal(received[2].data.sessionID, root)
  assert.equal(received[3].data.sessionID, root)
  assert.equal(received[4].data.info.childSessionID, child)
})

test("relays and sanitizes cell inbox events alongside asynchronously scoped native events", async () => {
  const inboxEvents = createQueueEvents()
  const native = new Response(new ReadableStream({}))
  const response = publicEventStream(native, { inboxEvents, rootOf() { assert.fail("Inbox events already name their owning session") } })
  const reader = response.body.getReader()
  try {
    for (const type of ["session.inbox.enqueued", "session.inbox.cancelled"]) {
      const pending = reader.read()
      inboxEvents.publish({ type, data: { sessionID: "ses_queue", inboxID: "msg_queue", openworkPromptContext: "private" } })
      const { value } = await pending
      assert.deepEqual(JSON.parse(new TextDecoder().decode(value).slice(6)), {
        type, data: { sessionID: "ses_queue", inboxID: "msg_queue" },
      })
    }
  } finally {
    await reader.cancel()
  }
  inboxEvents.publish({ type: "session.inbox.cancelled", data: { sessionID: "ses_queue", inboxID: "msg_queue" } })
})

test("downstream cancel cancels the upstream reader", async () => {
  const reason = new Error("consumer stopped")
  let canceled
  const response = publicEventStream(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(": ready\n\n"))
    },
    cancel(value) {
      canceled = value
    },
  })))
  const reader = response.body.getReader()
  assert.equal(new TextDecoder().decode((await reader.read()).value), ": ready\n\n")
  await reader.cancel(reason)
  assert.equal(canceled, reason)
})

test("aborting closes pending downstream reads and cancels upstream", async () => {
  const abort = new AbortController()
  const reason = new Error("request aborted")
  let canceled
  const response = publicEventStream(new Response(new ReadableStream({
    cancel(value) {
      canceled = value
    },
  })), { signal: abort.signal })
  const reader = response.body.getReader()
  const pending = reader.read()
  await Promise.resolve()
  abort.abort(reason)
  assert.deepEqual(await pending, { done: true, value: undefined })
  assert.equal(canceled, reason)
})

test("maxMs closes cleanly, discards partial data, and cancels upstream", async () => {
  let canceled = false
  const response = publicEventStream(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(": ready\n\ndata: unfinished"))
    },
    cancel() {
      canceled = true
    },
  })), { maxMs: 15 })
  assert.equal(await response.text(), ": ready\n\n")
  assert.equal(canceled, true)
})
