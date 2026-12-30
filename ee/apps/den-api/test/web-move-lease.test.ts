import assert from "node:assert/strict"
import test from "node:test"
import { withMoveLease, type Transition } from "../src/web-move/lease.js"

test("a stopped computer can only be held by one move or wake at a time", async () => {
  const initial = new Date(1)
  let current = { status: "stopped", stamp: initial }
  const transition: Transition = async (from, to) => {
    if (current.status !== from.status || current.stamp.getTime() !== from.stamp.getTime()) return false
    current = to
    return true
  }
  await assert.rejects(withMoveLease(transition, initial, async check => {
    assert.equal(current.status, "provisioning")
    await assert.rejects(withMoveLease(transition, initial, async () => assert.fail()), /computer_busy/)
    await check()
    throw new Error("incomplete")
  }), /incomplete/)
  assert.deepEqual(current, { status: "stopped", stamp: initial })
})

test("a recovery changing the lease prevents both further work and an unowned release", async () => {
  let owned = true
  let released = false
  await assert.rejects(withMoveLease(async (_from, to) => {
    if (!owned) return false
    if (to.status === "stopped") released = true
    return true
  }, new Date(1), async check => {
    owned = false
    await check()
    assert.fail()
  }), /lease_lost/)
  assert.equal(released, false)
})
