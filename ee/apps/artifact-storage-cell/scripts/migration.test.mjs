import assert from "node:assert/strict"
import test from "node:test"
import { importMode, nextMarker, readOnly } from "../src/migration.ts"

test("a delayed copy or freeze cannot overwrite work after cutover or abort", () => {
  const frozen = nextMarker(undefined, "freeze", 1)
  assert.ok(readOnly(frozen))
  const active = nextMarker(frozen, "activate", 1)
  assert.equal(readOnly(active), false)
  assert.equal(importMode(active, frozen, 1), "reject")
  const released = nextMarker(frozen, "release", 1)
  assert.equal(nextMarker(released, "freeze", 1), null)
  const discarded = nextMarker(frozen, "discard", 1)
  assert.equal(importMode(discarded, frozen, 1), "reject")
  const second = nextMarker(released, "freeze", 2)
  assert.equal(importMode(discarded, second, 2), "replace")
  assert.equal(nextMarker(second, "release", 1), null)
})
