import assert from "node:assert/strict"
import { test } from "node:test"
import { openWorkConnectionTools, personalAgentOperationAlwaysRefused, widensAgentAccess } from "../src/personal-agents/openwork-operation-policy.js"

const op = (name: string, method: string, path: string, summary = name) => ({
  name,
  method,
  path,
  operation: { summary },
})

test("personalAgentOperationAlwaysRefused identifies every unconditionally blocked OpenWork operation", () => {
  const blocked = [
    op("archiveAutomation", "delete", "/v1/automations/{id}", "Archive an Automation"),
    op("deactivateAutomation", "post", "/v1/automations/{id}/deactivate", "Deactivate an Automation"),
    op("activateAutomation", "post", "/v1/automations/{id}/activate", "Activate an Automation"),
    op("updateAutomation", "patch", "/v1/automations/{id}", "Update an Automation"),
    op("createCloudAutomation", "post", "/v1/cloud-automations", "Create a Cloud Automation"),
    op("copySharedAutomation", "post", "/v1/shared-automations/{id}/copy", "Copy a shared Automation"),
    op("runAutomationNow", "post", "/v1/automations/{id}/run", "Run an Automation now"),
    op("createPersonalAgent", "post", "/v1/personal-agents", "Create an agent"),
    op("duplicatePersonalAgent", "post", "/v1/personal-agents/{id}/duplicate", "Duplicate an agent"),
    op("sharePersonalAgent", "put", "/v1/personal-agents/{id}/shares/{memberId}", "Share an agent"),
    op("unsharePersonalAgent", "delete", "/v1/personal-agents/{id}/shares/{memberId}", "Unshare an agent"),
    op("getPersonalAgentStandingChat", "get", "/v1/personal-agents/{id}/standing-chat", "Read your private chat with an agent"),
    op("sendPersonalAgentStandingChatMessage", "post", "/v1/personal-agents/{id}/standing-chat", "Send a message in your private chat with an agent"),
    op("putOrgPersonalAgentPolicy", "put", "/v1/org/personal-agent-policy", "Update organization agent policy"),
    op("pauseOrgPersonalAgent", "post", "/v1/org/personal-agents/{id}/pause", "Pause an agent"),
  ]

  for (const operation of blocked) {
    assert.ok(personalAgentOperationAlwaysRefused(operation), `expected ${operation.name} to be refused`)
  }

  const allowed = [
    op("listAutomations", "get", "/v1/automations", "List Automations"),
    op("getAutomation", "get", "/v1/automations/{id}", "Get an Automation"),
    op("listSharedAutomations", "get", "/v1/shared-automations", "List shared Automations"),
    op("listPersonalAgents", "get", "/v1/personal-agents", "List your agents"),
    op("getPersonalAgent", "get", "/v1/personal-agents/{id}", "Get an agent"),
    op("updatePersonalAgent", "patch", "/v1/personal-agents/{id}", "Change an agent"),
    op("listPersonalAgentRoutines", "get", "/v1/personal-agents/{id}/routines", "List an agent's routines"),
    op("createPersonalAgentRoutine", "post", "/v1/personal-agents/{id}/routines", "Give an agent a routine"),
    op("updatePersonalAgentRoutine", "patch", "/v1/personal-agents/{id}/routines/{routineId}", "Change or pause an agent's routine"),
    op("rememberForPersonalAgent", "post", "/v1/personal-agents/{id}/memory/notes", "Remember one thing for an agent"),
    op("requestPersonalAgentChange", "post", "/v1/personal-agents/{id}/requests", "Ask for a change to an agent"),
    op("listPersonalAgentShares", "get", "/v1/personal-agents/{id}/shares", "See who can use an agent"),
  ]

  for (const operation of allowed) {
    assert.equal(personalAgentOperationAlwaysRefused(operation), null, `expected ${operation.name} to stay available`)
  }

  assert.deepEqual(
    openWorkConnectionTools([...blocked, ...allowed]).map((tool) => tool.name),
    allowed.map((operation) => operation.name),
  )

  const updateSelf = op("updatePersonalAgent", "patch", "/v1/personal-agents/{id}", "Change an agent")
  assert.equal(widensAgentAccess(updateSelf, { path: { id: "pga_self" }, body: { brief: "Updated" } }, "pga_self"), null)
  assert.match(widensAgentAccess(updateSelf, { path: { id: "pga_other" }, body: { brief: "Updated" } }, "pga_self") ?? "", /only change itself/)
  assert.match(widensAgentAccess(updateSelf, { path: { id: "pga_self" }, body: { toolPolicy: {} } }, "pga_self") ?? "", /allowed to use or spend/)
})
