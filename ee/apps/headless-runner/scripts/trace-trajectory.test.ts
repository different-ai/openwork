import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { buildTrajectories, trajectorySchema, type FeedbackEntry } from "../src/trace/trajectory.js"
import { buildFixture, fixtureDir, fixtureNow, scenarioNames } from "./trace-fixtures.js"

function checkStrings(value: unknown) {
  if (typeof value === "string") assert.ok(value.length <= 160)
  else if (value && typeof value === "object") for (const child of Object.values(value)) checkStrings(child)
}

for (const name of scenarioNames) {
  test(`${name}: strict bounded trajectory matches golden without feedback or reward`, () => {
    const rows = buildFixture(name)
    const [ep] = buildTrajectories(rows)
    assert.deepEqual(trajectorySchema.parse(ep), ep)
    assert.deepEqual([ep], JSON.parse(readFileSync(join(fixtureDir, `${name}.trajectory.json`), "utf8")))
    assert.deepEqual(ep.feedback, [])
    assert.equal(ep.reward, null)
    assert.equal(ep.provenance.eventCount, new Set(rows.map(e => e.seq)).size)
    checkStrings(ep)
  })
}

test("episode holds related turns, numbered attempts and restricted references only", () => {
  const [ep] = buildTrajectories(buildFixture("persistence-fault"))
  assert.deepEqual(ep.turns.map(t => t.kind), ["message", "task", "report"])
  const t = ep.turns[1]
  assert.equal(t.parentMessageId, ep.episode.rootMessageId)
  assert.equal(ep.turns[2].parentMessageId, t.messageId)
  const [first, retry] = t.steps[0].attempts
  assert.equal(first.attempt, 1)
  assert.equal(retry.attempt, 2)
  assert.equal(first.outcome, "error")
  assert.equal(retry.outcome, "ok")
  assert.ok(first.action)
  assert.deepEqual(first.action.contentRef, first.observation.ref)
  assert.deepEqual(first.toolResults[0].contentRef, { ...first.observation.ref, callId: "call_0001" })
  assert.equal(first.observation.ref.access, "restricted")
  assert.equal(retry.action, null)
  assert.equal(ep.policy.model, first.action.model)
  assert.equal(ep.policy.modelSource, "answered")
  assert.equal(buildTrajectories(buildFixture("stalled-model-request"))[0].policy.modelSource, "unknown")
  assert.equal(trajectorySchema.safeParse({ ...ep, policy: { ...ep.policy, prompt: "synthetic" } }).success, false)
  assert.equal(trajectorySchema.safeParse({ ...ep, turns: [{ ...t, steps: [{ step: 0, attempts: [{ ...first, text: "synthetic" }] }] }] }).success, false)
})

test("only separately supplied, episode-scoped feedback enters the trajectory", () => {
  const rows = buildFixture("completed-delivered")
  const other = rows.map(e => ({ ...e, sessionId: `hs_wb_${"b2".repeat(20)}` }))
  const [target] = buildTrajectories(rows)
  const review: FeedbackEntry = { source: "synthetic_reviewer", sourceVersion: "v1", kind: "rating", value: 4, at: fixtureNow, appliesTo: target.episode.episodeId }
  const reward = { ...review, kind: "reward", value: 0.25, at: fixtureNow + 1 }
  assert.equal(buildTrajectories(rows, { feedback: [review] })[0].reward, null)
  const [first, second] = buildTrajectories([...rows, ...other], { feedback: [reward, review] })
  assert.deepEqual(first.feedback, [review, reward])
  assert.equal(first.reward, 0.25)
  assert.deepEqual(second.feedback, [])
  assert.equal(second.reward, null)
})

test("no invented turns for missing parents, no throws on empty or cycle", () => {
  assert.deepEqual(buildTrajectories([]), [])
  const row = buildFixture("stalled-model-request").at(-1)
  assert.ok(row)
  const [orphan] = buildTrajectories([row])
  assert.equal(orphan.turns.length, 1)
  assert.ok(orphan.provenance.anomalies.includes("missing_parent"))
  assert.deepEqual(orphan.policy.config, {})
  const [cycle] = buildTrajectories([{ ...row, parentMessageId: row.messageId }])
  assert.ok(cycle.provenance.anomalies.includes("parent_cycle"))
})
