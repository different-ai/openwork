import assert from "node:assert/strict"
import { test } from "node:test"
import { protocol } from "../contract.mjs"
import { reviewInstallation } from "../install.mjs"
import { functions } from "../examples/blood/schema.mjs"
import policy from "../examples/blood/test-policy.json" with { type: "json" }

// Run the review even on machines without a Blood compiler.
test("the meeting notebook delegates only the two storage readers", () => {
  const descriptor = { protocol, id: "meetings", revision: "test", functions }
  const plan = reviewInstallation(descriptor, policy)
  assert.equal(plan.actions.length, 9)
  assert.deepEqual(plan.grants.map(grant => grant.export), ["getMeeting", "searchMeetings"])
  for (const name of ["askMeeting", "saveMeeting", "exportMeeting"]) {
    assert.throws(() => reviewInstallation(descriptor, { ...policy, tools: [name] }), { code: "unapproved_tool" })
  }
})
