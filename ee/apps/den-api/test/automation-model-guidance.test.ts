import assert from "node:assert/strict"
import { after, test } from "node:test"
import { AUTOMATION_CLOUD_DEFAULT_MODEL } from "@openwork/types/automations"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import type { AutomationModelAuthorityStore } from "../src/automations/authority.js"

process.env.BETTER_AUTH_URL ??= "http://localhost:3000"
process.env.DATABASE_URL ??= "mysql://test@localhost/fixture"
process.env.BETTER_AUTH_SECRET ??= crypto.randomUUID()
process.env.DEN_DB_ENCRYPTION_KEY ??= crypto.randomUUID()
const { resolveAutomationModelAccessWithStore } = await import("../src/automations/authority.js")
const { client } = await import("../src/db.js")
after(async () => {
  if ("end" in client) await client.end()
})

test("a desktop gateway selection points to a usable cloud model pair", async () => {
  const store: AutomationModelAuthorityStore = {
    findActiveMember: async () => ({ id: createDenTypeId("member") }),
    findOpenWorkProvider: async () => null,
    findProvider: async () => null,
    findModel: async () => null,
    canAccessProvider: async () => false,
  }
  const input = { organizationId: "fixture", ownerMemberId: "member", providerId: "ipr_example", modelId: "example" }
  const result = await resolveAutomationModelAccessWithStore({ ...input, executionTarget: "cloud" }, store)
  assert.equal(result.ok, false)
  assert.equal(result.code, "provider_unavailable")
  const { providerId, modelId } = AUTOMATION_CLOUD_DEFAULT_MODEL
  assert.ok(result.message.includes(JSON.stringify({ providerId, modelId })), result.message)
  const fallback = await resolveAutomationModelAccessWithStore({ ...input, executionTarget: "cloud", providerId, modelId }, store)
  assert.equal(fallback.ok, true)
  const desktop = await resolveAutomationModelAccessWithStore({ ...input, executionTarget: "desktop" }, store)
  assert.equal(desktop.ok, true)
})
