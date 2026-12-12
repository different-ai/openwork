import assert from "node:assert/strict"
import { after, test } from "node:test"
import { AUTOMATION_CLOUD_DEFAULT_MODEL, automationDetailSchema } from "@openwork/types/automations"
import { bootDen, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "self_hosted", DEN_HEADLESS_RUNNER_URL: "http://127.0.0.1:9", DEN_HEADLESS_RUNNER_TOKEN: "r".repeat(32) } })
after(() => den.close())

test("self-hosted runtime edits still need the feature enabled", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Runtime Owner"), "Self-hosted runtime fixture")
  const request = den.as(owner, orgId)
  const created = await request("POST", "/v1/cloud-automations", {
    name: "Prepare a report",
    schedule: { kind: "once", at: Date.now() + 86_400_000, timezone: "UTC" },
    action: { kind: "agent", instructions: "Prepare the report.", model: AUTOMATION_CLOUD_DEFAULT_MODEL },
  })
  assert.equal(created.status, 201, summary(created))
  const original = automationDetailSchema.parse(created.body)
  assert.equal(original.revision.maximumRuntimeMs, 900_000)
  const path = `/v1/automations/${original.automation.id}`
  const denied = await request("PATCH", path, { maximumRuntimeMs: 3_600_000 })
  assert.equal(denied.status, 404, summary(denied))
  assert.deepEqual(denied.body, { error: "feature_disabled", feature: "automationHourRuntime" })
  assert.deepEqual((await request("GET", path)).body, created.body)

  const enabled = await den.setFeature(orgId, "automationHourRuntime", true)
  assert.equal(enabled.status, 200, summary(enabled))
  const updated = await request("PATCH", path, { maximumRuntimeMs: 3_600_000 })
  assert.equal(updated.status, 200, summary(updated))
  assert.equal(automationDetailSchema.parse(updated.body).revision.maximumRuntimeMs, 3_600_000)

  const disabled = await den.setFeature(orgId, "automationHourRuntime", false)
  assert.equal(disabled.status, 200, summary(disabled))
  const refused = await request("PATCH", path, { maximumRuntimeMs: 900_000 })
  assert.equal(refused.status, 404, summary(refused))
  assert.deepEqual(refused.body, denied.body)
  assert.deepEqual((await request("GET", path)).body, updated.body)
  const renamed = await request("PATCH", path, { name: "Renamed report" })
  assert.equal(renamed.status, 200, summary(renamed))
  assert.equal(automationDetailSchema.parse(renamed.body).revision.maximumRuntimeMs, 3_600_000)
})
