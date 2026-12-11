import assert from "node:assert/strict"
import { test } from "node:test"
import { decideSandboxBackend, SANDBOX_USES, SANDBOX_USE_SUPPORT } from "../src/den/sandbox-link.ts"

const decide = (use: (typeof SANDBOX_USES)[number], organizationLink: boolean, deploymentLink: boolean, gateOn = true) =>
  decideSandboxBackend({ use, organizationLink, deploymentLink, gateOn })

test("an organization's own link wins over the deployment default, which wins over the built-in provider", () => {
  for (const use of ["workbot_computer", "agent_computer"] as const) {
    assert.deepEqual(decide(use, true, true), { use, backend: "differently", enabled: true, source: "organization", reason: null, missing: [] })
    assert.deepEqual(decide(use, true, false), { use, backend: "differently", enabled: true, source: "organization", reason: null, missing: [] })
    assert.deepEqual(decide(use, false, true), { use, backend: "differently", enabled: true, source: "deployment", reason: null, missing: [] })
    assert.deepEqual(decide(use, false, false), { use, backend: "builtin", enabled: false, source: "none", reason: "not_configured", missing: [] })
  }
})

test("a consumer whose feature is off keeps the link as its source but opens nothing new there", () => {
  assert.deepEqual(decide("workbot_computer", true, true, false), {
    use: "workbot_computer", backend: "builtin", enabled: false, source: "organization", reason: "feature_off", missing: [],
  })
  assert.equal(decide("agent_computer", false, false, false).reason, "not_configured")
})

test("uses Differently cannot serve yet stay on the built-in provider and say what is missing", () => {
  for (const use of ["cloud_computer", "registered_tool"] as const) {
    for (const [organizationLink, deploymentLink] of [[true, true], [true, false], [false, true], [false, false]] as const) {
      const decision = decide(use, organizationLink, deploymentLink)
      assert.equal(decision.backend, "builtin")
      assert.equal(decision.enabled, false)
      assert.equal(decision.reason, "not_supported")
      assert.deepEqual(decision.missing, SANDBOX_USE_SUPPORT[use].missing)
      assert.ok(decision.missing.length > 0)
    }
  }
  assert.deepEqual(SANDBOX_USE_SUPPORT.cloud_computer.missing, ["volumes", "detached_exec", "lifecycle_auto_pause"])
})

test("every use has a support entry", () => {
  assert.deepEqual(Object.keys(SANDBOX_USE_SUPPORT).sort(), [...SANDBOX_USES].sort())
})
