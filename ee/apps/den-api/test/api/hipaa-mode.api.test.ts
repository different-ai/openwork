import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field } from "./harness.js"

const origin = "https://gateway.example.test"
const den = await bootDen({ env: {
  DEN_DEPLOYMENT: "cloud", GATEWAY_ENABLED: "true", GATEWAY_PUBLIC_BASE_URL: origin,
  GATEWAY_PROXY_BASE_URL: origin, OPENWORK_RESTRICTED_GATEWAY_ORIGIN: origin,
} })
after(() => den.close())

test("admin policy requires a dedicated Enterprise organization and survives downgrade", async () => {
  const admin = await den.signUp("Platform Admin", `platform-admin+${den.stamp}@example.test`)
  const org = await den.createOrg(await den.signUp("Owner"), "Policy workspace")
  const path = `/v1/admin/organizations/${org.orgId}`
  const change = (hipaaMode: boolean, actor = admin.token) => den.request(actor, "PATCH", `${path}/hipaa`, { body: { hipaaMode, expected: !hipaaMode } })
  async function plan(tier: string) {
    const result = await den.request(admin.token, "PATCH", `${path}/plan`, { body: { tier, seatLimit: 10 } })
    assert.equal(result.status, 200, result.text)
  }
  async function check(eligible: boolean, enabled: boolean) {
    const result = await den.request(admin.token, "GET", `${path}/capabilities`)
    assert.equal(result.status, 200, result.text)
    assert.equal(field(result.body, "hipaaEligible"), eligible)
    assert.equal(field(result.body, "hipaaMode"), enabled)
  }
  assert.equal((await change(true)).status, 409)
  process.env.OPENWORK_RESTRICTED_ORGANIZATION_ID = org.orgId
  try {
    for (const tier of ["free", "team"]) {
      await plan(tier)
      await check(false, false)
      assert.equal((await change(true)).status, 403)
    }
    await plan("enterprise")
    await check(true, false)
    assert.equal((await change(true, org.owner.token)).status, 403)
    const enabled = await change(true)
    assert.equal(enabled.status, 200, enabled.text)
    assert.equal((await change(true)).status, 409)
    await check(true, true)
    await plan("team")
    assert.equal((await change(false)).status, 403)
    await check(false, true)
    await plan("enterprise")
    assert.equal((await change(false)).status, 200)
    await check(true, false)
  } finally {
    delete process.env.OPENWORK_RESTRICTED_ORGANIZATION_ID
  }
})
