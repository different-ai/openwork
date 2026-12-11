import assert from "node:assert/strict"
import { test } from "node:test"
import { classifyUnchangedSessionReport } from "../src/remote-sessions/report-result.js"

const input = { runnerId: "runner-1", observedAt: 100 }
const row = (status: string, runnerId: string | null, at: number | null = null) => ({
  status,
  claimed_by_runner_id: runnerId,
  session_observed_at: at === null ? null : new Date(at),
})

test("an update miss with no org/member-scoped row is not found", () => {
  assert.equal(classifyUnchangedSessionReport(undefined, input), "not_found")
})

test("only the claiming runner can see retirement, stale floors, or equal timestamp replay", () => {
  assert.equal(classifyUnchangedSessionReport(row("failed", "runner-1"), input), "retired")
  assert.deepEqual(classifyUnchangedSessionReport(row("delivered", "runner-1", 101), input), { lastObservedAt: 101 })
  assert.equal(classifyUnchangedSessionReport(row("delivered", "runner-1", 100), input), "reported")
  for (const runnerId of [null, "runner-2"]) {
    for (const candidate of [row("failed", runnerId), row("delivered", runnerId, 101), row("delivered", runnerId, 100)]) {
      assert.equal(classifyUnchangedSessionReport(candidate, input), "conflict")
    }
  }
})

test("pending, claimed, expired, and unexplained update misses stay generic conflicts", () => {
  for (const status of ["pending", "claimed", "expired"]) {
    assert.equal(classifyUnchangedSessionReport(row(status, "runner-1", 101), input), "conflict")
  }
  assert.equal(classifyUnchangedSessionReport(row("delivered", "runner-1"), input), "conflict")
  assert.equal(classifyUnchangedSessionReport(row("delivered", "runner-1", 99), input), "conflict")
})
