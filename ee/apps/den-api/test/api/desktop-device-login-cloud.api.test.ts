import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, list, text } from "./harness.js"

const key = "remoteDesktopDeviceLogin"
const clientId = "openwork-desktop-device"
const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_FEATURE_REMOTE_DESKTOP_DEVICE_LOGIN: "false" } })
after(() => den.close())

test("Cloud advertises and completes desktop device sign-in without a rollout", async () => {
  const features = await den.request(null, "GET", "/v1/features")
  assert.equal(features.status, 200)
  assert.equal(field(features.body, "features", key), true)

  const catalog = await den.asPlatformAdmin("GET", "/v1/admin/features")
  assert.equal(catalog.status, 200)
  assert.equal(field(catalog.body, "deployment"), "cloud")
  assert.ok(!list(field(catalog.body, "features")).some((feature) => feature.key === key))

  const approver = await den.signUp("Device Approver")
  await den.createOrg(approver, "First organization")
  const { orgId } = await den.createOrg(approver, "Chosen organization")
  const outsider = await den.signUp("Nonmember")
  const started = await den.request(null, "POST", "/api/auth/device/code", { body: { client_id: clientId } })
  assert.equal(started.status, 200)
  const userCode = text(field(started.body, "user_code"), "user code")
  const approve = (token: string, organizationId?: string) => den.request(token, "POST", "/v1/auth/device/decision", {
    body: { userCode, decision: "approve", organizationId },
  })
  const missingOrg = await approve(approver.token)
  assert.equal(missingOrg.status, 400)
  assert.equal(field(missingOrg.body, "error"), "organization_required")
  assert.equal((await approve(outsider.token, orgId)).status, 403)
  assert.equal((await approve(approver.token, orgId)).status, 200)

  const redeemed = await den.request(null, "POST", "/api/auth/device/token", { body: {
    client_id: clientId,
    device_code: text(field(started.body, "device_code"), "device code"),
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
  } })
  assert.equal(redeemed.status, 200)
  const token = text(field(redeemed.body, "access_token"), "device access token")
  assert.ok(token !== approver.token, "redemption must issue a fresh session")
  const me = await den.request(token, "GET", "/v1/me")
  assert.equal(me.status, 200)
  assert.equal(field(me.body, "user", "id"), approver.userId)
  assert.equal(field(me.body, "session", "activeOrganizationId"), orgId)
})
