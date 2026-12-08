import assert from "node:assert/strict"
import test from "node:test"
import { assess } from "./workerd-fleet-health.mjs"
const lease = (id, expires, draining = false) => ({ id, expires, draining, fresh: true })
const good = {
  before: [lease("a", 99), lease("b", 99)],
  after: [lease("a", 20000), lease("b", 20000)],
  now: 100,
  elapsed: 8100,
  stop: 8000,
  memory: [{ id: "a", memoryBytes: 50 }],
  limit: 100,
  restarts: 0,
  healthy: true,
}
test("renewed leases are healthy; abandoned old records are counted, not alarms", () => {
  assert.deepEqual(assess({ ...good, after: [...good.after, lease("retired", 1)] }), {
    fresh: 2,
    expired: 1,
    draining: 0,
    restarts: 0,
    alerts: [],
  })
})
test("a stalled renewal and a prolonged drain are distinct from old records", () => {
  const input = {
    ...good,
    before: [lease("a", 1000), lease("b", 1000, true)],
    after: [lease("a", 1000), lease("b", 20000, true)],
  }
  const a = assess(input)
  assert.equal(a.draining, 1)
  assert.equal(a.fresh, 2)
  assert.deepEqual(a.alerts, [
    "fewer than two fresh serving nodes",
    "lease nearing or past expiry without renewal",
    "draining longer than the stop timeout",
  ])
  assert.equal(assess({ ...input, elapsed: 200 }).alerts.length, 2)
})
test("host-independent metrics and public app health are separate checks", () => {
  assert.equal(
    assess({ ...good, healthy: false, memory: [{ id: "b", memoryBytes: 85 }], restarts: 1 }).alerts.length,
    3,
  )
  for (const input of [{ limit: 0 }, { memory: [] }, { restarts: null }, { after: null }])
    assert.throws(() => assess({ ...good, ...input }))
})
