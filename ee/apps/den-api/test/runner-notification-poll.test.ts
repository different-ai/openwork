import assert from "node:assert/strict"
import test from "node:test"
import { RunnerNotificationPoll } from "../src/automations/runner-notification-poll.js"
import { onRunnerNotification, signalRunnerNotification } from "../src/remote-sessions/work-signal.js"

test("idle streams keep waking for keepalives without reading the queue each time", () => {
  const poll = new RunnerNotificationPoll()
  assert.equal(poll.remaining(0, true), 0)
  let now = 0
  for (let i = 0; i < 7; i++) {
    poll.recordRead(now, false)
    now += poll.remaining(now, true)
  }
  poll.recordRead(now, false)
  assert.equal(poll.remaining(now + 15_000, true), 45_000)
  assert.equal(poll.remaining(now + 15_000, false), 0)
  poll.recordRead(now + 15_000, true)
  assert.equal(poll.remaining(now + 15_000, true), 1_000)
})

test("runner notification signals only wake streams for the same organization and owner", () => {
  let reads = 0
  const stop = onRunnerNotification("org_a", "mem_a", () => { reads++ })
  try {
    signalRunnerNotification("org_b", "mem_a")
    signalRunnerNotification("org_a", "mem_b")
    assert.equal(reads, 0)
    signalRunnerNotification("org_a", "mem_a")
    assert.equal(reads, 1)
  } finally {
    stop()
  }
  signalRunnerNotification("org_a", "mem_a")
  assert.equal(reads, 1)
})
