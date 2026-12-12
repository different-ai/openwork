import assert from "node:assert/strict"
import { after, test } from "node:test"
import { parseFeatureEnvironment, resolveFeature } from "@openwork/features"
import { bootDen, field, list, text } from "./harness.js"

const key = "remoteDesktopDeviceLogin"
const rolloutPath = `/v1/admin/features/${key}`
const clientId = "openwork-desktop-device"
const den = await bootDen({ env: { DEN_DEPLOYMENT: "self_hosted", DEN_FEATURE_REMOTE_DESKTOP_DEVICE_LOGIN: "" } })
after(() => den.close())

const start = (client = clientId) => den.request(null, "POST", "/api/auth/device/code", { body: { client_id: client } })
const discover = async () => {
  const result = await den.request(null, "GET", "/v1/features")
  assert.equal(result.status, 200)
  return field(result.body, "features", key)
}

async function assertStartOff() {
  const result = await start()
  assert.equal(result.status, 400)
  assert.equal(field(result.body, "error"), "invalid_client")
}

test("the self-hosted operator's explicit false wins over organization opt-in", () => {
  const { problems, ...environment } = parseFeatureEnvironment({
    DEN_DEPLOYMENT: "self_hosted",
    DEN_FEATURE_REMOTE_DESKTOP_DEVICE_LOGIN: "false",
  })
  assert.deepEqual(problems, [])
  const state = resolveFeature(key, { ...environment, rollouts: {}, overrides: { [key]: true } })
  assert.equal(state.enabled, false)
  assert.equal(state.source, "lock")
})

test("self-hosted device sign-in defaults on and retains deployment opt-out and kill-switch policy", async () => {
  assert.equal(await discover(), true)
  assert.equal((await start()).status, 200)
  const catalog = await den.asPlatformAdmin("GET", "/v1/admin/features")
  assert.equal(catalog.status, 200)
  assert.equal(field(catalog.body, "deployment"), "self_hosted")
  assert.ok(list(field(catalog.body, "features")).some((feature) => feature.key === key))

  const disabled = await den.asPlatformAdmin("PUT", rolloutPath, { enabled: false, killed: false })
  assert.equal(disabled.status, 200)
  assert.equal(await discover(), false)
  await assertStartOff()

  const approver = await den.signUp("Device Approver")
  const { orgId } = await den.createOrg(approver, "Private organization")
  assert.equal((await den.setFeature(orgId, key, true)).status, 200)
  assert.equal(await discover(), false)
  await assertStartOff()

  const enabled = await den.asPlatformAdmin("PUT", rolloutPath, { enabled: true, killed: false })
  assert.equal(enabled.status, 200)
  assert.equal(await discover(), true)
  const pending = await start()
  const approved = await start()
  assert.equal(pending.status, 200)
  assert.equal(approved.status, 200)
  const approve = (body: unknown) => den.request(approver.token, "POST", "/v1/auth/device/decision", {
    body: { userCode: text(field(body, "user_code"), "user code"), decision: "approve", organizationId: orgId },
  })
  assert.equal((await approve(approved.body)).status, 200)

  const killed = await den.asPlatformAdmin("PUT", rolloutPath, { killed: true })
  assert.equal(killed.status, 200)
  assert.equal(await discover(), false)
  await assertStartOff()
  const denied = await approve(pending.body)
  assert.equal(denied.status, 403)
  assert.equal(field(denied.body, "error"), "access_denied")
  const redemption = await den.request(null, "POST", "/api/auth/device/token", { body: {
    client_id: clientId,
    device_code: text(field(approved.body, "device_code"), "device code"),
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
  } })
  assert.equal(redemption.status, 403)
  assert.equal(field(redemption.body, "error"), "access_denied")
  assert.equal(field(redemption.body, "access_token"), undefined)

  for (const unaffectedClient of ["openwork-cli", "openwork-opencode-plugin"]) {
    assert.equal((await start(unaffectedClient)).status, 200)
  }
})
