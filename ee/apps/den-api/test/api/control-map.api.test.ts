import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_AUTOMATIONS_ENABLED: "false", DEN_AUTOMATIONS_RUNTIME_ENABLED: "true" } })
after(() => den.close())

test("Control map only discloses scoped setup facts to authorized admins during rollout", async () => {
  const admin = await den.signUp("Platform Admin", `platform-admin+${den.stamp}@example.test`)
  await den.createOrg(admin, "Admin workspace")
  const owner = await den.signUp("Owner")
  const { orgId } = await den.createOrg(owner, "Pilot")
  const member = await den.newMember(owner, orgId, "Member")
  const other = await den.createOrg(owner, "Other workspace")
  async function read(token: string, id = orgId) {
    const result = await den.request(token, "GET", "/v1/org", { orgId: id })
    assert.equal(result.status, 200)
    return field(result.body, "deploymentCapabilities", "controlMap")
  }
  async function enable(enabled: boolean) {
    const result = await den.request(admin.token, "PUT", `/v1/admin/organizations/${orgId}/capabilities`, { body: { capabilities: { deploymentCapabilitiesView: enabled } } })
    assert.equal(result.status, 200)
  }
  assert.equal(await read(owner.token), undefined)
  await enable(true)
  assert.deepEqual(await read(owner.token), {
    automationRuntime: true, desktopEnabled: false, runnerConfigured: false, policy: { desktop: true, cloud: true },
  })
  assert.equal(await read(member.token), undefined)
  assert.equal(await read(owner.token, other.orgId), undefined)
  const saved = await den.request(owner.token, "PUT", "/v1/org/automation-settings", { orgId, body: { cloud: false } })
  assert.equal(saved.status, 200)
  assert.equal(field(await read(owner.token), "policy", "cloud"), false)
  await enable(false)
  assert.equal(await read(owner.token), undefined)
})
