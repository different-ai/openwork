import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate } from "node:timers/promises"
import type { SlackRunner } from "../src/slack-assistant/headless.js"
import { watchTeamsBackground } from "../src/teams-assistant/background.js"

function fakeRunner(background: SlackRunner["background"], turnText?: SlackRunner["turnText"]): SlackRunner {
  const unexpected = async () => { throw new Error("Unexpected runner call") }
  return { background, turnText: turnText ?? unexpected, create: unexpected, send: unexpected, read: unexpected, stop: unexpected }
}

const scope = { sessionId: "hs_1", messageId: "msg_1" }
const task = (id: string, status: string) => ({ id, status, title: `Task ${id}` })
const report = (id: string, status: string) => ({ id: `report_${id}`, status, title: `Report ${id}`, task: id })
const noProgress = async () => { throw new Error("Unexpected progress") }

test("returns no text or progress when there are no tasks", async () => {
  const runner = fakeRunner(async (input) => {
    assert.deepEqual(input, scope)
    return { ok: true, tasks: [], reports: [] }
  })
  assert.equal(await watchTeamsBackground({ ...scope, runner, progress: noProgress, signal: new AbortController().signal }), "")
})

test("waits for reports, combines results once, and skips aborted tasks", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const reads: string[] = []
  const updates: string[] = []
  let polls = 0
  const runner = fakeRunner(async (input) => {
    assert.deepEqual(input, scope)
    polls++
    return {
      ok: true,
      tasks: [task("a", "completed"), task("b", polls === 1 ? "running" : "completed"), task("c", "aborted")],
      reports: [report("a", "completed"), ...(polls < 3 ? [] : [report("b", "completed")])],
    }
  }, async ({ sessionId, messageId }) => {
    assert.equal(sessionId, scope.sessionId)
    reads.push(messageId)
    return { ok: true, text: ` ${messageId} answer ` }
  })
  const result = watchTeamsBackground({ ...scope, runner, progress: async (text) => { updates.push(text) }, signal: new AbortController().signal })
  await setImmediate()
  assert.equal(polls, 1)
  t.mock.timers.tick(999)
  await setImmediate()
  assert.equal(polls, 1)
  t.mock.timers.tick(1)
  await setImmediate()
  assert.equal(polls, 2)
  t.mock.timers.tick(2_000)
  assert.equal(await result, "report_a answer\n\nreport_b answer")
  assert.deepEqual(reads, ["report_a", "report_b"])
  assert.equal(updates.length, 1)
})

test("retries temporary runner and report failures with a capped delay", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let polls = 0
  let reads = 0
  const retry = { ok: false, retryable: true, error: "temporary", retryAfterMs: 60_000 } as const
  const runner = fakeRunner(async () => {
    if (++polls === 1) return retry
    return { ok: true, tasks: [task("a", "completed")], reports: [report("a", "completed")] }
  }, async () => ++reads === 1 ? retry : { ok: true, text: "Recovered" })
  const result = watchTeamsBackground({ ...scope, runner, progress: async () => {}, signal: new AbortController().signal })
  await setImmediate()
  t.mock.timers.tick(9_999)
  await setImmediate()
  assert.equal(polls, 1)
  t.mock.timers.tick(1)
  await setImmediate()
  assert.equal(polls, 2)
  assert.equal(reads, 1)
  t.mock.timers.tick(10_000)
  assert.equal(await result, "Recovered")
  assert.equal(reads, 2)
})

test("preserves good results and explains failed or unreadable reports", async () => {
  const runner = fakeRunner(async () => ({
    ok: true,
    tasks: [task("a", "completed"), task("b", "failed"), task("c", "completed")],
    reports: [report("a", "completed"), report("b", "failed"), report("c", "completed")],
  }), async ({ messageId }) => {
    assert.notEqual(messageId, "report_b")
    return messageId === "report_a" ? { ok: true, text: "Answer A" } : { ok: false, retryable: false, error: "unavailable" }
  })
  const text = await watchTeamsBackground({ ...scope, runner, progress: noProgress, signal: new AbortController().signal })
  assert.equal(text, "Answer A\n\nI couldn't bring back the result of “Task b”.\n\nI couldn't bring back the result of “Task c”.")
})

test("stops without retrying an unknown session", async () => {
  let polls = 0
  const runner = fakeRunner(async () => {
    polls++
    return { ok: false, retryable: true, error: "unknown_session" }
  })
  assert.match(await watchTeamsBackground({ ...scope, runner, progress: noProgress, signal: new AbortController().signal }), /couldn't check/)
  assert.equal(polls, 1)
})

test("returns available results when the watch deadline expires", async (t) => {
  const deadline = new AbortController()
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    assert.equal(ms, 24 * 60 * 60_000)
    return deadline.signal
  })
  const runner = fakeRunner(async () => ({
    ok: true,
    tasks: [task("a", "completed"), task("b", "running")],
    reports: [report("a", "completed")],
  }), async () => ({ ok: true, text: "Answer A" }))
  const result = watchTeamsBackground({ ...scope, runner, progress: async () => {}, signal: new AbortController().signal })
  await setImmediate()
  deadline.abort()
  assert.equal(await result, "Answer A\n\nI stopped waiting for the remaining background results.")
})

test("pre-abort makes no runner calls", async () => {
  const runner = fakeRunner(async () => { assert.fail("Unexpected background poll") })
  const reason = new Error("Stopped")
  await assert.rejects(watchTeamsBackground({ ...scope, runner, progress: noProgress, signal: AbortSignal.abort(reason) }), (error) => error === reason)
})

test("cancels during an in-flight poll and ignores its late result", async () => {
  const controller = new AbortController()
  let finishPoll!: (result: Awaited<ReturnType<SlackRunner["background"]>>) => void
  const runner = fakeRunner(() => new Promise((resolve) => { finishPoll = resolve }))
  const result = watchTeamsBackground({ ...scope, runner, progress: noProgress, signal: controller.signal })
  await setImmediate()
  assert.equal(typeof finishPoll, "function")
  controller.abort()
  await assert.rejects(result, { name: "AbortError" })
  finishPoll({ ok: true, tasks: [task("a", "completed")], reports: [report("a", "completed")] })
  await setImmediate()
})

test("cancels during the backoff without polling again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const controller = new AbortController()
  let polls = 0
  const runner = fakeRunner(async () => {
    polls++
    return { ok: true, tasks: [task("a", "running")], reports: [] }
  })
  const result = watchTeamsBackground({ ...scope, runner, progress: async () => {}, signal: controller.signal })
  await setImmediate()
  controller.abort()
  await assert.rejects(result, { name: "AbortError" })
  t.mock.timers.tick(10_000)
  assert.equal(polls, 1)
})
