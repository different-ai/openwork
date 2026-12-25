import assert from "node:assert/strict"
import { test } from "node:test"
import {
  PROVIDER_INVENTORY_FALLBACK_INITIAL_MS,
  PROVIDER_INVENTORY_FALLBACK_JITTER_MS,
  PROVIDER_INVENTORY_HEARTBEAT_MS,
  PROVIDER_INVENTORY_MAX_AGE_MS,
  PROVIDER_INVENTORY_POLL_MS,
  PROVIDER_INVENTORY_SLOW_READ_MS,
  PROVIDER_INVENTORY_TIMEOUT_MS,
  providerInventoryEvents,
  type InventoryWatchClock,
} from "../src/llm/provider-inventory-watch.js"

type ScheduledTask = {
  id: number
  at: number
  callback: () => void
  cancelled: boolean
}

function createFakeClock(start = 0) {
  let current = start
  let nextId = 1
  const tasks: ScheduledTask[] = []

  const clock: InventoryWatchClock = {
    now: () => current,
    schedule(callback, ms) {
      const task: ScheduledTask = { id: nextId++, at: current + ms, callback, cancelled: false }
      tasks.push(task)
      return () => {
        task.cancelled = true
      }
    },
  }

  const flushMicrotasks = async () => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve()
    }
  }

  const advance = async (ms: number) => {
    const target = current + ms
    while (true) {
      let nextTask: ScheduledTask | undefined
      for (const task of tasks) {
        if (task.cancelled || task.at > target) continue
        if (!nextTask || task.at < nextTask.at || (task.at === nextTask.at && task.id < nextTask.id)) {
          nextTask = task
        }
      }
      if (!nextTask) break
      nextTask.cancelled = true
      current = nextTask.at
      nextTask.callback()
      await flushMicrotasks()
    }
    current = Math.max(current, target)
    await flushMicrotasks()
  }

  const jump = (ms: number) => {
    current += ms
  }

  const activeTaskCount = () => tasks.filter((task) => !task.cancelled).length

  return { clock, advance, jump, activeTaskCount }
}

function readStreamChunks(response: Response) {
  const body = response.body
  assert.ok(body, "SSE response must have a readable body")
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const chunks: string[] = []
  let closed = false

  const drain = (async () => {
    while (true) {
      const next = await reader.read()
      if (next.done) {
        closed = true
        return
      }
      chunks.push(decoder.decode(next.value, { stream: true }))
    }
  })()

  return {
    chunks,
    isClosed: () => closed,
    waitClosed: () => drain,
    cancel: () => reader.cancel(),
  }
}

test("when marker returns null, providerInventoryEvents backs off exponentially (15s -> 30s -> 60s cap) with jitter and resets on fast change", async () => {
  const fake = createFakeClock(1_000)
  const controller = new AbortController()
  let readCalls = 0
  let revision = "rev-1"
  const jitterSample = 0.4
  const jitterMs = Math.floor(jitterSample * PROVIDER_INVENTORY_FALLBACK_JITTER_MS)

  const response = await providerInventoryEvents({
    request: new Request("http://unit.test/v1/inference-providers/inventory/events", { signal: controller.signal }),
    expiresAt: 1_000 + 10 * 60_000,
    read: async () => {
      readCalls += 1
      return revision
    },
    marker: async () => null,
    jitter: () => jitterSample,
    clock: fake.clock,
  })
  const stream = readStreamChunks(response)
  await fake.advance(0)

  assert.equal(readCalls, 1)
  assert.deepEqual(stream.chunks, [`event: inventory.changed\ndata: ${JSON.stringify({ revision: "rev-1" })}\n\n`])

  const firstInterval = PROVIDER_INVENTORY_FALLBACK_INITIAL_MS + jitterMs
  for (let step = 0; step < 7; step += 1) {
    await fake.advance(PROVIDER_INVENTORY_POLL_MS)
  }
  assert.equal(readCalls, 1)

  await fake.advance(firstInterval - 7 * PROVIDER_INVENTORY_POLL_MS - 1)
  assert.equal(readCalls, 1)
  await fake.advance(1)
  assert.equal(readCalls, 2)

  const secondInterval = PROVIDER_INVENTORY_FALLBACK_INITIAL_MS * 2 + jitterMs
  await fake.advance(secondInterval - 1)
  assert.equal(readCalls, 2)
  await fake.advance(1)
  assert.equal(readCalls, 3)

  const cappedInterval = PROVIDER_INVENTORY_MAX_AGE_MS - jitterMs
  assert.ok(cappedInterval <= PROVIDER_INVENTORY_MAX_AGE_MS)
  await fake.advance(cappedInterval - 1)
  assert.equal(readCalls, 3)

  revision = "rev-2"
  await fake.advance(1)
  assert.equal(readCalls, 4)
  assert.ok(stream.chunks.includes(`event: inventory.changed\ndata: ${JSON.stringify({ revision: "rev-2" })}\n\n`))

  await fake.advance(firstInterval - 1)
  assert.equal(readCalls, 4)
  await fake.advance(1)
  assert.equal(readCalls, 5)
  assert.ok(stream.chunks.filter((chunk) => chunk === ": heartbeat\n\n").length >= 5)

  controller.abort()
  await stream.waitClosed()
  assert.equal(stream.isClosed(), true)
  assert.equal(fake.activeTaskCount(), 0)
})

test("when a no-Redis DB read is slow, providerInventoryEvents backs off even if the revision changed", async () => {
  const fake = createFakeClock(0)
  const controller = new AbortController()
  let readCalls = 0
  let revision = "rev-1"

  const response = await providerInventoryEvents({
    request: new Request("http://unit.test/v1/inference-providers/inventory/events", { signal: controller.signal }),
    expiresAt: 5 * 60_000,
    read: async () => {
      readCalls += 1
      if (readCalls === 2) {
        fake.jump(PROVIDER_INVENTORY_SLOW_READ_MS)
      }
      return revision
    },
    marker: async () => null,
    jitter: () => 0,
    clock: fake.clock,
  })
  const stream = readStreamChunks(response)
  await fake.advance(0)
  assert.equal(readCalls, 1)

  revision = "rev-2"
  await fake.advance(PROVIDER_INVENTORY_FALLBACK_INITIAL_MS)
  assert.equal(readCalls, 2)
  assert.ok(stream.chunks.includes(`event: inventory.changed\ndata: ${JSON.stringify({ revision: "rev-2" })}\n\n`))

  await fake.advance(PROVIDER_INVENTORY_FALLBACK_INITIAL_MS * 2 - PROVIDER_INVENTORY_SLOW_READ_MS - 1)
  assert.equal(readCalls, 2)
  await fake.advance(1)
  assert.equal(readCalls, 3)

  controller.abort()
  await stream.waitClosed()
})

test("when a Redis marker exists, providerInventoryEvents checks every 2s and reads immediately on marker change or max age", async () => {
  const fake = createFakeClock(0)
  const controller = new AbortController()
  let markerCalls = 0
  let readCalls = 0
  let currentMarker = "gen-1"
  let revision = "rev-1"

  const response = await providerInventoryEvents({
    request: new Request("http://unit.test/v1/inference-providers/inventory/events", { signal: controller.signal }),
    expiresAt: 5 * 60_000,
    read: async () => {
      readCalls += 1
      return revision
    },
    marker: async () => {
      markerCalls += 1
      return currentMarker
    },
    clock: fake.clock,
  })
  const stream = readStreamChunks(response)
  await fake.advance(0)

  assert.equal(markerCalls, 1)
  assert.equal(readCalls, 1)

  await fake.advance(PROVIDER_INVENTORY_POLL_MS)
  assert.equal(markerCalls, 2)
  assert.equal(readCalls, 1)

  currentMarker = "gen-2"
  revision = "rev-2"
  await fake.advance(PROVIDER_INVENTORY_POLL_MS)
  assert.equal(markerCalls, 3)
  assert.equal(readCalls, 2)
  assert.ok(stream.chunks.includes(`event: inventory.changed\ndata: ${JSON.stringify({ revision: "rev-2" })}\n\n`))

  await fake.advance(PROVIDER_INVENTORY_MAX_AGE_MS - PROVIDER_INVENTORY_POLL_MS)
  assert.equal(readCalls, 2)

  await fake.advance(PROVIDER_INVENTORY_POLL_MS)
  assert.equal(readCalls, 3)

  controller.abort()
  await stream.waitClosed()
})

test("when Redis drops mid-stream and later recovers, providerInventoryEvents backs off and resumes 2s checks", async () => {
  const fake = createFakeClock(0)
  const controller = new AbortController()
  let marker: string | null = "gen-1"
  let markerCalls = 0
  let readCalls = 0
  let revision = "rev-1"

  const response = await providerInventoryEvents({
    request: new Request("http://unit.test/v1/inference-providers/inventory/events", { signal: controller.signal }),
    expiresAt: 5 * 60_000,
    read: async () => {
      readCalls += 1
      return revision
    },
    marker: async () => {
      markerCalls += 1
      return marker
    },
    jitter: () => 0,
    clock: fake.clock,
  })
  const stream = readStreamChunks(response)
  await fake.advance(0)
  assert.equal(readCalls, 1)

  marker = null
  await fake.advance(PROVIDER_INVENTORY_POLL_MS)
  assert.equal(readCalls, 1)

  const callsWhenDropped = markerCalls
  await fake.advance(PROVIDER_INVENTORY_POLL_MS * 4)
  assert.equal(markerCalls, callsWhenDropped)
  assert.equal(readCalls, 1)

  marker = "gen-2"
  revision = "rev-2"
  await fake.advance(PROVIDER_INVENTORY_HEARTBEAT_MS - PROVIDER_INVENTORY_POLL_MS * 5)
  assert.equal(readCalls, 2)
  assert.ok(stream.chunks.includes(`event: inventory.changed\ndata: ${JSON.stringify({ revision: "rev-2" })}\n\n`))

  const callsAfterRecovery = markerCalls
  await fake.advance(PROVIDER_INVENTORY_POLL_MS)
  assert.equal(markerCalls, callsAfterRecovery + 1)
  assert.equal(readCalls, 2)

  controller.abort()
  await stream.waitClosed()
})

test("same-process subscribe notifications deliver changes immediately in fallback mode and clean up on close", async () => {
  const fake = createFakeClock(0)
  const controller = new AbortController()
  let readCalls = 0
  let revision = "rev-1"
  let notify: (() => void) | undefined
  let unsubscribed = false
  let closedCallback = false

  const response = await providerInventoryEvents({
    request: new Request("http://unit.test/v1/inference-providers/inventory/events", { signal: controller.signal }),
    expiresAt: 5 * 60_000,
    read: async () => {
      readCalls += 1
      return revision
    },
    marker: async () => null,
    subscribe: (listener) => {
      notify = listener
      return () => {
        unsubscribed = true
      }
    },
    jitter: () => 0,
    clock: fake.clock,
    onClose: () => {
      closedCallback = true
    },
  })
  const stream = readStreamChunks(response)
  await fake.advance(0)
  assert.equal(readCalls, 1)

  await fake.advance(5_000)
  assert.equal(readCalls, 1)

  revision = "rev-2"
  assert.ok(notify)
  notify()
  await fake.advance(0)

  assert.equal(readCalls, 2)
  assert.ok(stream.chunks.includes(`event: inventory.changed\ndata: ${JSON.stringify({ revision: "rev-2" })}\n\n`))

  controller.abort()
  await stream.waitClosed()
  assert.equal(unsubscribed, true)
  assert.equal(closedCallback, true)
  assert.equal(fake.activeTaskCount(), 0)
})

test("disconnect while waiting for the marker stops opening without reading or subscribing", async () => {
  const fake = createFakeClock()
  const controller = new AbortController()
  let closed = 0
  const opening = providerInventoryEvents({
    request: new Request("http://unit.test", { signal: controller.signal }),
    expiresAt: 60_000,
    clock: fake.clock,
    marker: () => new Promise<never>(() => {}),
    read: () => assert.fail("unexpected revision read"),
    subscribe: () => assert.fail("unexpected subscription"),
    onClose: () => { closed++ },
  })
  controller.abort()
  await assert.rejects(opening, { reason: "cancelled" })
  assert.equal(closed, 1)
  assert.equal(fake.activeTaskCount(), 0)
})

for (const reason of ["session_expired", "timeout"]) {
  test(`initial read fails closed and releases the stream on ${reason}`, async () => {
    const fake = createFakeClock()
    let closed = 0
    const opening = providerInventoryEvents({
      request: new Request("http://unit.test"),
      expiresAt: 60_000,
      clock: fake.clock,
      read: async () => {
        if (reason === "timeout") return new Promise<never>(() => {})
        fake.jump(60_000)
        return "expired"
      },
      subscribe: () => assert.fail("unexpected subscription"),
      onClose: () => { closed++ },
    })
    await fake.advance(0)
    await fake.advance(PROVIDER_INVENTORY_TIMEOUT_MS)
    await assert.rejects(opening, { reason })
    assert.equal(closed, 1)
    assert.equal(fake.activeTaskCount(), 0)
  })
}

test("disconnect after a failed check does not mask the failure", async () => {
  const controller = new AbortController()
  const marker = Promise.withResolvers<string>()
  const opening = providerInventoryEvents({
    request: new Request("http://unit.test", { signal: controller.signal }),
    expiresAt: Date.now() + 60_000,
    marker: () => marker.promise,
    read: () => assert.fail("unexpected revision read"),
  })
  marker.reject(new Error("unavailable"))
  controller.abort()
  await assert.rejects(opening, { reason: "marker" })
})
