import assert from "node:assert/strict"
import { once } from "node:events"
import { ServerResponse } from "node:http"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { startTestModel } from "./test-model.mjs"

const prompt = "Stream the parity sample"

async function request(t, messages, timeout = 8000) {
  const model = await startTestModel()
  t.after(() => model.close())
  const response = await fetch(`${model.url}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close" },
    body: JSON.stringify({ model: "local-test", stream: true, user: "metadata-fixture", messages }),
    signal: AbortSignal.timeout(timeout),
  })
  assert.equal(response.status, 200)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  t.after(() => reader.cancel())
  return reader
}

async function* frames(reader) {
  let pending = ""
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    pending += value
    for (let end; (end = pending.indexOf("\n\n")) !== -1;) {
      const frame = pending.slice(0, end)
      pending = pending.slice(end + 2)
      assert.match(frame, /^data: /)
      assert.doesNotMatch(frame, /unrelated-fixture|metadata-fixture/)
      const data = frame.slice(6)
      yield data === "[DONE]" ? data : JSON.parse(data).choices[0]
    }
  }
  assert.equal(pending, "")
}

const choice = (delta, finish_reason = null) => ({ index: 0, delta, finish_reason })

test("the parity sample sends exact incremental content before finishing", { timeout: 10000 }, async t => {
  const reader = await request(t, [
    { role: "system", content: "unrelated-fixture" },
    { role: "user", content: "unrelated-fixture" },
    { role: "user", content: [
      { type: "text", text: prompt },
      { type: "text", text: "Current time (UTC): 2026-01-01T00:00:00.000Z" },
    ] },
  ])
  const received = []
  const observed = []
  for await (const frame of frames(reader)) {
    received.push(frame)
    observed.push(performance.now())
  }
  assert.deepEqual(received, [
    choice({ role: "assistant" }),
    choice({ content: "First sample" }),
    choice({ content: " arrives" }),
    choice({ content: " before" }),
    choice({ content: " the" }),
    choice({ content: " final sample." }),
    choice({}, "stop"),
    "[DONE]",
  ])
  assert.ok(observed[5] - observed[1] >= 1900, "the first content arrives well before the final content")
})

test("the long parity sample sends twelve paced word chunks", { timeout: 20000 }, async t => {
  const started = performance.now()
  const reader = await request(t, [{ role: "user", content: "Stream the long parity sample" }], 18000)
  const observed = []
  const received = []
  for await (const frame of frames(reader)) {
    received.push(frame)
    if (frame.delta?.content) observed.push(performance.now())
  }
  const expected = ["One", " two", " three", " four", " five", " six", " seven", " eight", " nine", " ten", " eleven", " twelve."]
  assert.deepEqual(received, [choice({ role: "assistant" }), ...expected.map(content => choice({ content })), choice({}, "stop"), "[DONE]"])
  assert.ok(observed.every((time, index) => time - (observed[index - 1] ?? started) >= 650), "each chunk is independently paced")
  assert.ok(observed.at(-1) - started >= 9000, "the journey has time to interact with a live reply")
})

test("canceling after the first parity chunk stops further server writes", { timeout: 10000 }, async t => {
  let serverResponse
  const write = ServerResponse.prototype.write
  const writes = t.mock.method(ServerResponse.prototype, "write", function (...args) {
    serverResponse = this
    return write.apply(this, args)
  })
  const reader = await request(t, [{ role: "user", content: prompt }])
  const stream = frames(reader)
  assert.equal((await stream.next()).value.delta.role, "assistant")
  assert.equal((await stream.next()).value.delta.content, "First sample")
  const closed = once(serverResponse, "close")
  await reader.cancel()
  await closed
  await delay(750)
  assert.equal(writes.mock.callCount(), 2)
  assert.equal(serverResponse.writableEnded, false)
})

test("only the exact latest user prompt triggers the parity sample", async t => {
  const reader = await request(t, [
    { role: "user", content: prompt },
    { role: "user", content: `${prompt}, please` },
  ])
  const received = []
  for await (const frame of frames(reader)) received.push(frame)
  assert.deepEqual(received, [
    choice({ role: "assistant" }),
    choice({ content: `Echo: ${prompt}, please` }),
    choice({}, "stop"),
    "[DONE]",
  ])
})
