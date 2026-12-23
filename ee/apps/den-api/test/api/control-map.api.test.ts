import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field } from "./harness.js"

import { createServer } from "node:http"
import { once } from "node:events"

const probes: string[] = []
const gateway = createServer((request, response) => {
  probes.push(request.url ?? "")
  response.setHeader("Content-Type", "application/json")
  response.end(JSON.stringify({ ok: true, service: "gateway", checks: { database: "ok" } }))
})
gateway.listen(0, "127.0.0.1")
await once(gateway, "listening")
after(() => { gateway.close() })
const address = gateway.address()
if (!address || typeof address === "string") throw new Error("No Gateway test port")
const origin = `http://127.0.0.1:${address.port}`
const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_AUTOMATIONS_ENABLED: "false", DEN_AUTOMATIONS_RUNTIME_ENABLED: "true",
  GATEWAY_ENABLED: "true", GATEWAY_PROXY_BASE_URL: origin, GATEWAY_PUBLIC_BASE_URL: origin,
} })
after(() => den.close())

test("Control map only discloses scoped setup facts to authorized admins during rollout", async () => {
  const admin = await den.signUp("Platform Admin", `platform-admin+${den.stamp}@example.test`)
  const platform = await den.createOrg(admin, "Admin workspace")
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
    canCheckServices: false, computerSizesConfigured: false, automationRuntime: true, desktopEnabled: false, runnerConfigured: false, policy: { desktop: true, cloud: true },
  })
  assert.equal((await den.request(owner.token, "POST", "/v1/admin/services/check", { orgId })).status, 403)
  const rollout = await den.request(admin.token, "PUT", `/v1/admin/organizations/${platform.orgId}/capabilities`, { body: { capabilities: { deploymentCapabilitiesView: true } } })
  assert.equal(rollout.status, 200)
  assert.equal(field(await read(admin.token, platform.orgId), "canCheckServices"), true)
  assert.deepEqual(probes, [])
  const check = await den.request(admin.token, "POST", "/v1/admin/services/check", { orgId: platform.orgId })
  assert.equal(check.status, 202)
  const { serviceReadiness } = await import("../../src/service-readiness-runtime.js")
  await serviceReadiness.idle()
  assert.deepEqual(probes, ["/health", "/ready"])
  const result = await den.request(owner.token, "GET", "/v1/org/service-readiness", { orgId })
  assert.equal(result.status, 200)
  assert.ok(!result.text.includes(origin))
  const services = field(result.body, "services")
  assert.ok(Array.isArray(services))
  assert.equal(field(services.find(service => field(service, "id") === "gateway"), "state"), "ready")
  assert.equal(await read(member.token), undefined)
  assert.equal(await read(owner.token, other.orgId), undefined)
  const saved = await den.request(owner.token, "PUT", "/v1/org/automation-settings", { orgId, body: { cloud: false } })
  assert.equal(saved.status, 200)
  assert.equal(field(await read(owner.token), "policy", "cloud"), false)
  await enable(false)
  assert.equal(await read(owner.token), undefined)
})
