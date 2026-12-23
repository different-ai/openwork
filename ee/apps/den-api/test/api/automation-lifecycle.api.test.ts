import assert from "node:assert/strict"
import { after, test } from "node:test"
import { nextAutomationOccurrence } from "@openwork/automations"
import { automationDetailSchema, type UpdateAutomation } from "@openwork/types/automations"
import { bootDen, field, summary, text, type Call } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { automationRepository } = await import("../../src/automations/repository.js")

function detail(call: Call, status = 200) {
  assert.equal(call.status, status, summary(call))
  return automationDetailSchema.parse(call.body)
}

test("definition edits preserve deliberate pauses, repair attention, and reschedule active items", async (t) => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Lifecycle owner"), "Lifecycle tests")
  const request = den.as(owner, orgId)
  const provider = await request("POST", "/v1/llm-providers", {
    name: "Lifecycle provider", source: "custom", allMembers: true, memberIds: [], teamIds: [],
    apiKey: "synthetic-lifecycle-key",
    customConfig: {
      id: "lifecycle-provider", name: "Lifecycle provider", npm: "@ai-sdk/openai-compatible",
      options: { baseURL: "http://127.0.0.1:9/v1" }, env: ["LIFECYCLE_FIXTURE_KEY"],
      models: [{ id: "first", name: "First", tool_call: true }, { id: "second", name: "Second", tool_call: true }],
    },
  })
  assert.equal(provider.status, 201, summary(provider))
  const model = { providerId: text(field(provider.body, "llmProvider", "id"), "provider"), modelId: "first", variant: null }
  const schedule = { kind: "weekly", timezone: "UTC", hour: 10, minute: 30, daysOfWeek: [1, 3, 5] } satisfies UpdateAutomation["schedule"]
  const edits: Record<string, UpdateAutomation> = {
    "name only": { name: "Renamed" },
    instructions: { instructions: "Updated instructions." },
    model: { model: { ...model, modelId: "second" } },
    "thinking level": { model: { ...model, variant: "high" } },
    time: { schedule: { ...schedule, hour: 12 } },
    days: { schedule: { ...schedule, daysOfWeek: [2, 4] } },
    "time zone": { schedule: { ...schedule, timezone: "America/New_York" } },
    "one-time date": { schedule: { kind: "once", timezone: "UTC", at: Date.now() + 86_400_000 } },
    "workspace pin": { workspaceId: "another-synthetic-workspace" },
  }
  for (const state of ["inactive", "needs_attention", "active"] as const) {
    for (const [label, changes] of Object.entries(edits)) await t.test(`${state}: ${label}`, async () => {
      const created = detail(await request("POST", "/v1/automations", {
        name: "Lifecycle", instructions: "Original instructions.", model, schedule,
      }), 201)
      const id = created.automation.id
      const path = `/v1/automations/${id}`
      if (state === "inactive") detail(await request("POST", `${path}/deactivate`, {}))
      if (state === "needs_attention") assert.equal(await automationRepository.markNeedsAttention({
        automationId: id, expectedRevisionId: created.revision.id,
        reason: { code: "model_access_lost", message: "Choose an available model.", occurredAt: Date.now() }, now: Date.now(),
      }), true)
      const before = detail(await request("GET", path))
      const start = Date.now()
      const updated = detail(await request("PATCH", path, changes))
      const unchanged = label === "name only"
      assert.equal(updated.automation.state, unchanged ? state : state === "inactive" ? "inactive" : "active")
      assert.equal(updated.revision.version, unchanged ? 1 : 2)
      if (unchanged) {
        assert.equal(updated.automation.nextDueAt, before.automation.nextDueAt)
        assert.deepEqual(updated.automation.needsAttentionReason, before.automation.needsAttentionReason)
      } else if (state === "inactive") {
        assert.equal(updated.automation.nextDueAt, null)
      } else {
        assert.equal(updated.automation.nextDueAt, nextAutomationOccurrence(updated.revision.schedule, start))
        assert.equal(updated.automation.needsAttentionReason, null)
      }
      assert.deepEqual(field((await request("GET", `${path}/runs`)).body, "items"), [])
      if (state === "inactive") {
        const activatedAt = Date.now()
        const activated = detail(await request("POST", `${path}/activate`, {}))
        assert.equal(activated.automation.state, "active")
        assert.equal(activated.automation.nextDueAt, nextAutomationOccurrence(updated.revision.schedule, activatedAt))
      }
    })
  }
})
