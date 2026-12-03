import assert from "node:assert/strict"
import { test } from "node:test"
import { normalizeDesktopConfig } from "../src/den/desktop-policies.ts"

test("desktop config normalization does not invent an update policy for older Den or unknown modes", () => {
  assert.equal(Object.hasOwn(normalizeDesktopConfig({}), "desktopUpdatePolicy"), false)
  assert.equal(Object.hasOwn(normalizeDesktopConfig({ desktopUpdatePolicy: { organizationId: "org", memberId: "member", mode: "unknown" } }), "desktopUpdatePolicy"), false)
  const policy = { organizationId: "org", memberId: "member", mode: "managed" }
  assert.deepEqual(normalizeDesktopConfig({ desktopUpdatePolicy: policy }).desktopUpdatePolicy, policy)
})
