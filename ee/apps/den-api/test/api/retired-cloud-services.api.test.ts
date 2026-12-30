import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "self_hosted" } })
after(() => den.close())
const { orgId, owner } = await den.createOrg(await den.signUp("Workspace Owner"), "Self-hosted workspace")
const asOwner = den.as(owner, orgId)

test("old clients see Cloud-only services as unavailable on self-hosted", async () => {
  const signedOut = await den.request(null, "GET", "/v1/features")
  const signedIn = await asOwner("GET", "/v1/org")
  for (const result of [signedOut, signedIn]) {
    assert.equal(result.status, 200, summary(result))
    for (const key of [
      "adminComputerSetup", "agentSlackDm", "browserToolApprovals", "clientAccessControls",
      "computerGrants", "durableDesktopAnalytics", "gatewayIpNotifications", "toolActivityHistory",
    ]) assert.equal(field(result.body, "features", key), false, key)
  }
  const profile = await den.request(owner.token, "GET", `/v1/oauth/consent-profile?client_id=example&organization_id=${orgId}`, {
    headers: { cookie: owner.cookie },
  })
  assert.equal(profile.status, 200, summary(profile))
  assert.deepEqual(profile.body, { partialScopes: false })
})

test("Cloud services still refuse self-hosted requests before looking up resources", async () => {
  const shared = "/v1/org/computers/shared"
  const computer = `${shared}/wrk_00000000000000000000000000`
  const teamId = "team_00000000000000000000000000"
  const calls = {
    adminComputerSetup: [
      await asOwner("GET", "/v1/org/computers/sizes"),
      await asOwner("POST", "/v1/org/computers", { memberIds: [owner.memberId], size: "large" }),
    ],
    computerGrants: [
      await asOwner("POST", shared, { name: "build-box" }),
      await asOwner("GET", shared),
      await asOwner("GET", `${shared}/granted`),
      await asOwner("GET", `${computer}/grants`),
      await asOwner("POST", `${computer}/grants`, { memberId: owner.memberId }),
      await asOwner("DELETE", `${computer}/grants/${owner.memberId}`),
      await asOwner("POST", `${computer}/team-grants`, { teamId }),
      await asOwner("DELETE", `${computer}/team-grants/${teamId}`),
    ],
    gatewayIpNotifications: [
      await asOwner("GET", "/v1/org/gateway-ip-notifications"),
      await asOwner("PUT", "/v1/org/gateway-ip-notifications", { contacts: [], notifyAdmins: true }),
    ],
    toolActivityHistory: [await asOwner("GET", "/v1/tool-activity/me")],
  }
  for (const [key, results] of Object.entries(calls)) {
    for (const call of results) {
      assert.deepEqual([call.status, field(call.body, "error"), field(call.body, "feature")], [404, "feature_disabled", key], summary(call))
    }
  }
})
