import assert from "node:assert/strict"
import { test } from "node:test"
import { isDraining, markDraining, onDraining } from "../src/drain-state.js"

test("drain listeners fire once and late listeners fire immediately", () => {
  const seen: string[] = []
  onDraining(() => {
    seen.push("throwing")
    throw new Error("test listener")
  })
  onDraining(() => {
    assert.equal(isDraining(), true)
    seen.push("registered")
  })
  const unsubscribe = onDraining(() => { seen.push("unsubscribed") })
  unsubscribe()
  assert.equal(isDraining(), false)
  assert.deepEqual(seen, [])

  markDraining()
  markDraining()
  assert.deepEqual(seen, ["throwing", "registered"])

  const unsubscribeLate = onDraining(() => { seen.push("late") })
  assert.deepEqual(seen, ["throwing", "registered", "late"])
  assert.doesNotThrow(() => onDraining(() => { throw new Error("late listener") }))
  unsubscribeLate()
  markDraining()
  assert.deepEqual(seen, ["throwing", "registered", "late"])
})
