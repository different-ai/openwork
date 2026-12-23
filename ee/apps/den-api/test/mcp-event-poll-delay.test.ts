import assert from "node:assert/strict"
import test from "node:test"
import { nextPollDelay } from "../src/mcp-events/protocol.js"

test("a polled watch waits at least a minute and at most five", () => {
  assert.equal(nextPollDelay(undefined), 60_000)
  assert.equal(nextPollDelay(1_000), 60_000)
  assert.equal(nextPollDelay(90_000), 90_000)
  assert.equal(nextPollDelay(3_600_000), 300_000)
})

test("empty polls double the wait until events arrive again", () => {
  assert.equal(nextPollDelay(undefined, 60_000, true), 120_000)
  assert.equal(nextPollDelay(undefined, 120_000, true), 240_000)
  assert.equal(nextPollDelay(undefined, 240_000, true), 300_000)
  assert.equal(nextPollDelay(undefined, 300_000, false), 60_000)
  assert.equal(nextPollDelay(undefined, null, true), 60_000)
})

test("the server's own interval is a floor while backing off", () => {
  assert.equal(nextPollDelay(200_000, 60_000, true), 200_000)
})
