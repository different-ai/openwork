import assert from "node:assert/strict"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { observedFetch, type ModelAttemptEvent } from "../src/trace/model-observer.js"

const url = "http://model.invalid"
const timeout = () => new Error("The model call timed out.")

function recording(base: typeof fetch, now = () => 1_000) {
  const events: ModelAttemptEvent[] = []
  return { events, fetch: observedFetch(base, (event) => events.push(event), now) }
}

// Test code decides when the body ends, independently of when headers arrive or a reader pulls.
function stream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start(c) { controller = c } })
  return { body, controller }
}

const phases = (events: ModelAttemptEvent[]) => events.map((e) => e.phase)

test("without an observer the original fetch function is returned unchanged", () => {
  const base: typeof fetch = async () => new Response(null)
  assert.equal(observedFetch(base, undefined, () => 0), base)
})

test("a streamed response preserves every byte and ends only when the body finishes", async () => {
  const { body, controller } = stream()
  const requestId = "synthetic_request-01"
  let ms = 100
  const log = recording(async () => {
    ms = 102
    return new Response(body, { headers: { "x-openwork-request-id": requestId } })
  }, () => ms)
  const response = await log.fetch(url)
  const [started, opened] = log.events
  assert.deepEqual(phases(log.events), ["started", "opened"])
  const key = started.key
  assert.deepEqual(started, { phase: "started", key, at: 100 })
  assert.deepEqual(opened, { phase: "opened", key, at: 102, ms: 2, httpStatus: 200, requestId })
  const bytes = response.arrayBuffer()
  controller.enqueue(Uint8Array.of(0, 255))
  controller.enqueue(Uint8Array.of(128, 10, 0))
  assert.deepEqual(phases(log.events), ["started", "opened"])
  ms = 111
  controller.close()
  assert.deepEqual(new Uint8Array(await bytes), Uint8Array.of(0, 255, 128, 10, 0))
  assert.deepEqual(phases(log.events), ["started", "opened", "ended"])
  assert.deepEqual(log.events[2], { phase: "ended", key, at: 111, ms: 11, httpStatus: 200, requestId, outcome: "ok", error: null })
})

test("malformed request identifiers are not reported", async () => {
  for (const id of ["short", "synthetic id with spaces", "x".repeat(65)]) {
    const log = recording(async () => new Response("synthetic", { headers: { "x-openwork-request-id": id } }))
    await (await log.fetch(url)).text()
    const [, opened, ended] = log.events
    assert.ok(opened.phase === "opened" && ended.phase === "ended")
    assert.deepEqual([opened.requestId, ended.requestId], [null, null])
  }
})

test("without the gateway's request header the provider's own request id is reported when it is a plain id", async () => {
  const log = recording(async () => new Response("synthetic", { headers: { "request-id": "synthetic_provider_id" } }))
  await (await log.fetch(url)).text()
  const [, opened, ended] = log.events
  assert.ok(opened.phase === "opened" && ended.phase === "ended")
  assert.deepEqual([opened.requestId, ended.requestId], ["synthetic_provider_id", "synthetic_provider_id"])
})

test("a non successful response ends with its HTTP status after its body is read", async () => {
  const log = recording(async () => new Response("synthetic unavailable", { status: 503 }))
  const response = await log.fetch(url)
  assert.equal(response.status, 503)
  assert.deepEqual(phases(log.events), ["started", "opened"])
  assert.equal(await response.text(), "synthetic unavailable")
  assert.deepEqual(phases(log.events), ["started", "opened", "ended"])
  const ended = log.events[2]
  assert.ok(ended.phase === "ended")
  assert.deepEqual([ended.outcome, ended.httpStatus, ended.requestId], ["error", 503, null])
})

test("a rejected fetch preserves the rejection and distinguishes errors, timeouts and cancellation", async () => {
  for (const [reason, outcome] of [[undefined, "error"], [timeout(), "timeout"], [new Error("Synthetic caller stopped."), "cancelled"], ["synthetic_stop", "cancelled"]] as const) {
    const abort = new AbortController()
    const failure = new Error("synthetic_fetch_rejection")
    const log = recording(async () => {
      if (reason !== undefined) abort.abort(reason)
      throw failure
    })
    await assert.rejects(log.fetch(url, { signal: abort.signal }), (e: unknown) => e === failure)
    assert.deepEqual(phases(log.events), ["started", "ended"])
    const ended = log.events[1]
    assert.ok(ended.phase === "ended")
    assert.equal(ended.key, log.events[0].key)
    assert.equal(ended.error, failure)
    assert.deepEqual([ended.outcome, ended.httpStatus, ended.requestId], [outcome, null, null])
  }
})

test("a midstream failure reaches the reader unchanged and the signal determines its outcome", async () => {
  for (const [reason, outcome] of [[undefined, "error"], [timeout(), "timeout"], ["synthetic_stop", "cancelled"]] as const) {
    const { body, controller } = stream()
    const abort = new AbortController()
    const log = recording(async () => new Response(body))
    const response = await log.fetch(url, { signal: abort.signal })
    assert.ok(response.body)
    const reader = response.body.getReader()
    controller.enqueue(Uint8Array.of(31))
    assert.deepEqual(await reader.read(), { value: Uint8Array.of(31), done: false })
    assert.deepEqual(phases(log.events), ["started", "opened"])
    const failure = new Error("synthetic_body_failure")
    if (reason !== undefined) abort.abort(reason)
    controller.error(failure)
    await assert.rejects(reader.read(), (e: unknown) => e === failure)
    assert.deepEqual(phases(log.events), ["started", "opened", "ended"])
    const ended = log.events[2]
    assert.ok(ended.phase === "ended")
    assert.equal(ended.error, failure)
    assert.deepEqual([ended.outcome, ended.httpStatus], [outcome, 200])
  }
})

test("cancelling during a pending read cancels the source and ends the attempt exactly once", async () => {
  const cancelled: unknown[] = []
  const body = new ReadableStream<Uint8Array>({ cancel(reason: unknown) { cancelled.push(reason) } })
  const log = recording(async () => new Response(body))
  const response = await log.fetch(url)
  assert.ok(response.body)
  const reader = response.body.getReader()
  const pending = reader.read()
  const reason = new Error("synthetic_consumer_stop")
  await reader.cancel(reason)
  assert.equal((await pending).done, true)
  assert.deepEqual(cancelled, [reason])
  const outcomes = log.events.flatMap((e) => e.phase === "ended" ? [e.outcome] : [])
  assert.deepEqual(outcomes, ["cancelled"])
})

test("a response that stays open after its first chunk has no end event", async () => {
  const { body, controller } = stream()
  const log = recording(async () => new Response(body))
  const response = await log.fetch(url)
  assert.ok(response.body)
  const reader = response.body.getReader()
  try {
    controller.enqueue(Uint8Array.of(19))
    assert.deepEqual(await reader.read(), { value: Uint8Array.of(19), done: false })
    await delay(5)
    assert.deepEqual(phases(log.events), ["started", "opened"])
  } finally {
    await reader.cancel()
  }
})

test("a throwing observer does not break the fetch or its response stream", async () => {
  const seen: string[] = []
  const wrapped = observedFetch(async () => new Response("synthetic bytes"), (event) => {
    seen.push(event.phase)
    throw new Error("synthetic_observer_failure")
  }, () => 400)
  assert.equal(await (await wrapped(url)).text(), "synthetic bytes")
  assert.deepEqual(seen, ["started", "opened", "ended"])
})

test("overlapping attempts have distinct keys even when the second finishes first", async () => {
  const first = stream()
  const second = stream()
  const log = recording(async (input) => String(input).endsWith("/first") ? new Response(first.body) : new Response(second.body, { status: 429 }))
  const [a, b] = await Promise.all([log.fetch(`${url}/first`), log.fetch(`${url}/second`)])
  const [startA, startB] = log.events.filter((e) => e.phase === "started")
  assert.notEqual(startA.key, startB.key)
  second.controller.close()
  await b.arrayBuffer()
  first.controller.close()
  await a.arrayBuffer()
  assert.equal(log.events.length, 6)
  for (const [key, status, outcome] of [[startA.key, 200, "ok"], [startB.key, 429, "error"]] as const) {
    const paired = log.events.filter((e) => e.key === key)
    assert.deepEqual(phases(paired), ["started", "opened", "ended"])
    const [, opened, ended] = paired
    assert.ok(opened.phase === "opened" && ended.phase === "ended")
    assert.deepEqual([opened.httpStatus, ended.httpStatus, ended.outcome], [status, status, outcome])
  }
})
