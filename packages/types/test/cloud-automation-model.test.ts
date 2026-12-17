import assert from "node:assert/strict"
import { test } from "node:test"
import { AUTOMATION_CLOUD_DEFAULT_MODEL, createCloudAutomationSchema } from "../src/automations.ts"

const schedule = { kind: "daily", hour: 8, minute: 0, timezone: "UTC" }

test("a cloud Automation created without a model runs on the organization's cloud model", () => {
  const parsed = createCloudAutomationSchema.parse({ name: "Report", schedule, action: { kind: "agent", instructions: "Prepare a report." } })
  assert.equal(parsed.executionTarget, "cloud")
  assert.equal(parsed.action.kind, "agent")
  assert.deepEqual(parsed.action.kind === "agent" && parsed.action.model, {
    providerId: AUTOMATION_CLOUD_DEFAULT_MODEL.providerId, modelId: AUTOMATION_CLOUD_DEFAULT_MODEL.modelId, variant: null,
  })
})

test("a named model is kept as given", () => {
  const model = { providerId: "lpr_example", modelId: "example-model" }
  const parsed = createCloudAutomationSchema.parse({ name: "Report", schedule, action: { kind: "agent", instructions: "Prepare a report.", model } })
  assert.deepEqual(parsed.action.kind === "agent" && parsed.action.model, model)
})
