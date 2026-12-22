import assert from "node:assert/strict"
import { after, test } from "node:test"
import { AUTOMATION_CLOUD_DEFAULT_MODEL, AUTOMATION_FREE_MODEL, automationDetailSchema } from "@openwork/types/automations"
import { bootDen, summary } from "./harness.js"

const expectedExpiredError = { error: "automation_once_time_in_past", message: "That time has already passed. Choose a future time for this Automation." }

// Creation checks configuration, but does not contact the runner.
const den = await bootDen({ env: { DEN_HEADLESS_RUNNER_URL: "http://127.0.0.1:9", DEN_HEADLESS_RUNNER_TOKEN: "r".repeat(32) } })
after(() => den.close())

for (const placement of ["desktop", "cloud"]) test(`${placement} one-off saves reject times outside the clock-skew grace period`, async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp(`${placement} Schedule Owner`), "Schedule tests")
  const request = den.as(owner, orgId)
  const schedule = (at: number) => ({ kind: "once", at, timezone: "UTC" })
  const instructions = "Review the draft."
  const definition = {
    name: "One-off reminder",
    ...(placement === "cloud"
      ? { action: { kind: "agent", instructions, model: AUTOMATION_CLOUD_DEFAULT_MODEL } }
      : { instructions, model: AUTOMATION_FREE_MODEL }),
  }
  const collection = placement === "cloud" ? "/v1/cloud-automations" : "/v1/automations"
  const expired = schedule(Date.now() - 120_000)
  const rejectedCreate = await request("POST", collection, { ...definition, schedule: expired })
  const expectedError = { error: "automation_once_time_in_past", message: "That time has already passed. Choose a future time for this Automation." }
  assert.equal(rejectedCreate.status, 400, summary(rejectedCreate))
  assert.deepEqual(rejectedCreate.body, expectedError)

  const future = schedule(Date.now() + 300_000)
  const created = await request("POST", collection, { ...definition, schedule: future })
  assert.equal(created.status, 201, summary(created))
  const original = automationDetailSchema.parse(created.body)
  const path = `/v1/automations/${original.automation.id}`
  assert.equal(original.automation.nextDueAt, future.at)
  const rejectedUpdate = await request("PATCH", path, { schedule: expired })
  assert.equal(rejectedUpdate.status, 400, summary(rejectedUpdate))
  assert.deepEqual(rejectedUpdate.body, expectedError)
  assert.deepEqual((await request("GET", path)).body, created.body)

  const withinGrace = schedule(Date.now() - 5_000)
  const updated = await request("PATCH", path, { schedule: withinGrace })
  assert.equal(updated.status, 200, summary(updated))
  assert.equal(automationDetailSchema.parse(updated.body).automation.nextDueAt, withinGrace.at)
  const graceCreate = await request("POST", collection, { ...definition, schedule: withinGrace })
  assert.equal(graceCreate.status, 201, summary(graceCreate))
  assert.equal(automationDetailSchema.parse(graceCreate.body).automation.nextDueAt, withinGrace.at)
})

test("activating a saved one-off requires a strictly future date, including repeated activation", async (t) => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Activation owner"), "Activation tests")
  const request = den.as(owner, orgId)
  const now = Date.now() + 300_000
  const paths = []
  for (const offset of [-120_000, -1, 0, 1, 300_000]) {
    const created = await request("POST", "/v1/automations", {
      name: "Saved one-off", instructions: "Review the draft.", model: AUTOMATION_FREE_MODEL,
      schedule: { kind: "once", timezone: "UTC", at: now + offset },
    })
    assert.equal(created.status, 201, summary(created))
    const path = `/v1/automations/${automationDetailSchema.parse(created.body).automation.id}`
    assert.equal((await request("POST", `${path}/deactivate`, {})).status, 200)
    paths.push({ path, offset })
  }
  t.mock.method(Date, "now", () => now)
  for (const { path, offset } of paths) {
    const before = await request("GET", path)
    const activated = await request("POST", `${path}/activate`, {})
    if (offset <= 0) {
      assert.equal(activated.status, 400, summary(activated))
      assert.deepEqual(activated.body, expectedExpiredError)
      assert.deepEqual((await request("GET", path)).body, before.body)
      assert.deepEqual((await request("GET", `${path}/runs`)).body, { items: [], nextCursor: null })
    } else {
      assert.equal(activated.status, 200, summary(activated))
      const item = automationDetailSchema.parse(activated.body)
      assert.equal(item.automation.state, "active")
      assert.equal(item.automation.nextDueAt, now + offset)
    }
  }
  const future = paths.at(-1)
  assert.ok(future)
  t.mock.method(Date, "now", () => now + future.offset)
  const before = await request("GET", future.path)
  const repeated = await request("POST", `${future.path}/activate`, {})
  assert.equal(repeated.status, 400, summary(repeated))
  assert.deepEqual(repeated.body, expectedExpiredError)
  assert.deepEqual((await request("GET", future.path)).body, before.body)
})

test("expired attention repair is rejected atomically until a future date is saved", async (t) => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Repair owner"), "Repair tests")
  const request = den.as(owner, orgId)
  const { automationRepository } = await import("../../src/automations/repository.js")
  const at = Date.now() + 300_000
  const created = await request("POST", "/v1/automations", {
    name: "Repair one-off", instructions: "Review the draft.", model: AUTOMATION_FREE_MODEL,
    schedule: { kind: "once", timezone: "UTC", at },
  })
  assert.equal(created.status, 201, summary(created))
  const original = automationDetailSchema.parse(created.body)
  const path = `/v1/automations/${original.automation.id}`
  const now = at + 120_000
  t.mock.method(Date, "now", () => now)
  assert.equal(await automationRepository.markNeedsAttention({
    automationId: original.automation.id, expectedRevisionId: original.revision.id, now,
    reason: { code: "model_access_lost", message: "Choose an available model.", occurredAt: now },
  }), true)
  const before = await request("GET", path)
  assert.equal(automationDetailSchema.parse(before.body).automation.state, "needs_attention")
  for (const changes of [
    { instructions: "Repaired instructions." },
    { instructions: "Repaired instructions.", schedule: { kind: "once", timezone: "UTC", at: now - 5_000 } },
  ]) {
    const rejected = await request("PATCH", path, changes)
    assert.equal(rejected.status, 400, summary(rejected))
    assert.deepEqual(rejected.body, expectedExpiredError)
    assert.deepEqual((await request("GET", path)).body, before.body)
  }
  const repaired = await request("PATCH", path, {
    instructions: "Repaired instructions.", schedule: { kind: "once", timezone: "UTC", at: now + 300_000 },
  })
  assert.equal(repaired.status, 200, summary(repaired))
  const item = automationDetailSchema.parse(repaired.body)
  assert.equal(item.automation.state, "active")
  assert.equal(item.automation.nextDueAt, now + 300_000)
  assert.equal(item.automation.needsAttentionReason, null)
  assert.equal(item.revision.version, 2)
})

test("instructions-only edits cannot rearm an active expired one-off", async (t) => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Saved date owner"), "Saved date tests")
  const request = den.as(owner, orgId)
  const at = Date.now() + 300_000
  const created = await request("POST", "/v1/automations", {
    name: "Saved date", instructions: "Review the draft.", model: AUTOMATION_FREE_MODEL,
    schedule: { kind: "once", timezone: "UTC", at },
  })
  assert.equal(created.status, 201, summary(created))
  const original = automationDetailSchema.parse(created.body)
  assert.equal(original.automation.state, "active")
  const path = `/v1/automations/${original.automation.id}`
  t.mock.method(Date, "now", () => at + 120_000)
  const rejected = await request("PATCH", path, { instructions: "Updated instructions." })
  assert.equal(rejected.status, 400, summary(rejected))
  assert.deepEqual(rejected.body, expectedExpiredError)
  assert.deepEqual((await request("GET", path)).body, created.body)
})

test("a paused expired one-off can be edited but needs a future date before activation", async (t) => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Paused date owner"), "Paused date tests")
  const request = den.as(owner, orgId)
  const schedule = { kind: "once", timezone: "UTC", at: Date.now() + 300_000 }
  const created = await request("POST", "/v1/automations", {
    name: "Paused one-off", instructions: "Review the draft.", model: AUTOMATION_FREE_MODEL, schedule,
  })
  assert.equal(created.status, 201, summary(created))
  const original = automationDetailSchema.parse(created.body)
  const path = `/v1/automations/${original.automation.id}`
  const paused = await request("POST", `${path}/deactivate`, {})
  assert.equal(paused.status, 200, summary(paused))
  assert.equal(automationDetailSchema.parse(paused.body).automation.state, "inactive")
  const now = schedule.at + 120_000
  t.mock.method(Date, "now", () => now)

  let revision = original.revision.version
  for (const changes of [
    { instructions: "Review the introduction." },
    // Older Desktop versions resend the schedule on every Save.
    { instructions: "Review the conclusion.", schedule: original.revision.schedule },
  ]) {
    const updated = await request("PATCH", path, changes)
    assert.equal(updated.status, 200, summary(updated))
    const item = automationDetailSchema.parse(updated.body)
    assert.equal(item.revision.version, ++revision)
    assert.equal(item.revision.instructions, changes.instructions)
    assert.deepEqual(item.revision.schedule, schedule)
    assert.equal(item.automation.state, "inactive")
    assert.equal(item.automation.nextDueAt, null)
    assert.equal(item.automation.needsAttentionReason, null)
  }

  const before = await request("GET", path)
  const expiredUpdate = await request("PATCH", path, { schedule: { ...schedule, at: now - 90_000 } })
  assert.equal(expiredUpdate.status, 400, summary(expiredUpdate))
  assert.deepEqual(expiredUpdate.body, expectedExpiredError)
  assert.deepEqual((await request("GET", path)).body, before.body)

  const expiredActivation = await request("POST", `${path}/activate`, {})
  assert.equal(expiredActivation.status, 400, summary(expiredActivation))
  assert.deepEqual(expiredActivation.body, expectedExpiredError)
  assert.deepEqual((await request("GET", path)).body, before.body)

  const future = { ...schedule, at: now + 300_000 }
  const updated = await request("PATCH", path, { schedule: future })
  assert.equal(updated.status, 200, summary(updated))
  const item = automationDetailSchema.parse(updated.body)
  assert.equal(item.revision.version, revision + 1)
  assert.deepEqual(item.revision.schedule, future)
  assert.equal(item.automation.state, "inactive")
  assert.equal(item.automation.nextDueAt, null)

  const activated = await request("POST", `${path}/activate`, {})
  assert.equal(activated.status, 200, summary(activated))
  assert.equal(automationDetailSchema.parse(activated.body).automation.state, "active")
  assert.equal(automationDetailSchema.parse(activated.body).automation.nextDueAt, future.at)
})
