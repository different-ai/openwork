import assert from "node:assert/strict"
import { test } from "node:test"
import { groupAutomationRunsByDay } from "../src/automation-run-groups.ts"

function run(runId: string, at: string | number, automationId = "digest", settled = true) {
  return { runId, automationId, at: typeof at === "string" ? Date.parse(at) : at, settled }
}

test("each routine gets its own stack, placed at its newest settled run", () => {
  const oldest = run("oldest", "2026-01-02T08:00:00Z")
  const middle = run("middle", "2026-01-02T09:00:00Z")
  const newest = run("newest", "2026-01-02T12:00:00Z")
  const other = run("other", "2026-01-02T10:00:00Z", "report")
  const firstGroups = groupAutomationRunsByDay([middle, oldest], "UTC")
  const groups = groupAutomationRunsByDay([newest, oldest, other, middle], "UTC")

  assert.deepEqual(groups.map(({ automationId, latest, earlier }) => ({ automationId, latest, earlier })), [
    { automationId: "report", latest: other, earlier: [] },
    { automationId: "digest", latest: newest, earlier: [middle, oldest] },
  ])
  assert.equal(groups[1]?.key, firstGroups[0]?.key)
  assert.notEqual(groups[0]?.key, groups[1]?.key)
})

test("live runs stay visible in their own groups even when duplicated", () => {
  const early = run("early", "2026-01-02T08:00:00Z")
  const live = run("live", "2026-01-02T09:00:00Z", "digest", false)
  const latest = run("latest", "2026-01-02T10:00:00Z")
  const otherLive = run("other-live", "2026-01-02T11:00:00Z", "digest", false)
  const groups = groupAutomationRunsByDay([{ ...live, settled: true }, live, latest, early, { ...early }, otherLive, { ...live }], "UTC")

  assert.deepEqual(groups.map(({ latest, earlier }) => ({ latest, earlier })), [
    { latest: live, earlier: [] },
    { latest, earlier: [early] },
    { latest: otherLive, earlier: [] },
  ])
  assert.equal(groups[0]?.key, groupAutomationRunsByDay([live], "Asia/Tokyo")[0]?.key)
  assert.equal(new Set(groups.map(({ key }) => key)).size, groups.length)
})

test("equal timestamps are ordered deterministically by run ID, even inside a stack", () => {
  const at = "2026-01-02T10:00:00Z"
  const a = run("a", at, "report")
  const b = run("b", at)
  const c = run("c", at)
  const d = run("d", at)
  const items = [d, c, b, a]
  const groups = groupAutomationRunsByDay(items, "UTC")

  assert.deepEqual(groups.map(({ latest }) => latest), [a, b])
  assert.deepEqual(groups[1]?.earlier, [c, d])
  assert.deepEqual(groupAutomationRunsByDay(items.reverse(), "UTC"), groups)
})

test("23:59 and 00:01 belong to separate days in the requested zone", () => {
  const boundaries = [
    { timeZone: "America/Los_Angeles", otherZone: "Asia/Tokyo", before: "2026-01-02T07:59:00Z", after: "2026-01-02T08:01:00Z" },
    { timeZone: "Asia/Tokyo", otherZone: "America/Los_Angeles", before: "2026-01-01T14:59:00Z", after: "2026-01-01T15:01:00Z" },
  ]
  for (const { timeZone, otherZone, before, after } of boundaries) {
    const early = run("before-midnight", before)
    const late = run("after-midnight", after)
    const groups = groupAutomationRunsByDay([late, early], timeZone)
    assert.deepEqual(groups.map(({ latest, earlier }) => ({ latest, earlier })), [
      { latest: early, earlier: [] },
      { latest: late, earlier: [] },
    ])
    assert.notEqual(groups[0]?.key, groups[1]?.key)
    assert.deepEqual(groupAutomationRunsByDay([late, early], otherZone).map(({ earlier }) => earlier), [[early]])
  }
})

test("the spring daylight saving change shortens the local day, not the stack", () => {
  const previousDay = run("previous-day", "2026-03-08T04:59:00Z")
  const start = run("start", "2026-03-08T05:01:00Z")
  const end = run("end", "2026-03-09T03:59:00Z")
  const nextDay = run("next-day", "2026-03-09T04:01:00Z")
  const groups = groupAutomationRunsByDay([end, nextDay, start, previousDay], "America/New_York")

  assert.deepEqual(groups.map(({ latest, earlier }) => ({ latest, earlier })), [
    { latest: previousDay, earlier: [] },
    { latest: end, earlier: [start] },
    { latest: nextDay, earlier: [] },
  ])
})

test("both occurrences of a repeated fall hour belong to the same stack", () => {
  const first = run("first", "2026-11-01T05:30:00Z")
  const second = run("second", "2026-11-01T06:30:00Z")
  const groups = groupAutomationRunsByDay([first, second], "America/New_York")

  assert.deepEqual(groups.map(({ latest, earlier }) => ({ latest, earlier })), [{ latest: second, earlier: [first] }])
})

test("default and invalid zones both use the runtime's calendar day", () => {
  const before = run("before", new Date(2026, 0, 2, 23, 59).getTime())
  const after = run("after", new Date(2026, 0, 3, 0, 1).getTime())
  const items = [after, before]
  const groups = groupAutomationRunsByDay(items)

  assert.deepEqual(groups.map(({ latest }) => latest), [before, after])
  assert.deepEqual(groupAutomationRunsByDay(items, "Invalid/Zone"), groups)
})
