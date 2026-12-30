import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuthVerificationTable, RemoteDeviceTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, text } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")

test("pairing is atomic and a Windows host credential has no account or viewer authority", async () => {
  const { owner, orgId } = await den.createOrg(await den.signUp("Terminal Owner"), "Terminal Lab")
  const member = den.as(owner, orgId)
  const path = "/v1/computer-terminals"
  const post = (route: string, authorization: string, body: unknown) =>
    den.request(null, "POST", `${path}/${route}`, { headers: { authorization }, body })
  assert.equal((await den.setFeature(orgId, "computerTerminals", true)).status, 200)
  assert.equal((await member("PATCH", "/v1/org/computer-rules", { runCode: true, nativeTerminals: true })).status, 200)
  const pair = await member("POST", `${path}/pair`, { label: "Windows PC" })
  assert.equal(pair.status, 200)
  const code = text(field(pair.body, "code"), "pair code")
  const redeem = () => den.request(null, "POST", `${path}/enroll`, {
    headers: { authorization: `Pair ${code}`, "X-OpenWork-Terminal-Lifetime": "while-running" }, body: { platform: "win32" },
  })
  const results = await Promise.all([redeem(), redeem()])
  assert.deepEqual(results.map(r => r.status).sort(), [200, 401])
  const grant = results.find(r => r.status === 200)?.body
  assert.ok(grant)
  assert.equal(field(grant, "renewWhileRunning"), true)
  const token = text(field(grant, "token"), "machine credential")
  const computerId = text(field(grant, "computerId"), "computer ID")
  assert.equal(field(pair.body, "computerId"), computerId)
  const status = async () => (await member("GET", path, undefined, { "X-OpenWork-Pairing-Device": computerId })).body
  assert.deepEqual(await status(), { connected: false })
  const machine = `Machine ${token}`
  const host = { ack: 0, code: "a".repeat(32) }
  for (const secret of [code, token]) assert.equal((await den.request(secret, "GET", "/v1/me")).status, 401)
  assert.equal((await post("host", machine, host)).status, 401)
  assert.equal((await post("machine", machine, host)).status, 200)
  assert.deepEqual(await status(), { connected: true, computerId, sourceId: null })
  const ticket = eq(AuthVerificationTable.identifier, "computer-terminal:host")
  const almostExpired = new Date(Date.now() + 60_000)
  await db.update(AuthVerificationTable).set({ createdAt: new Date(Date.now() - 9 * 3600_000), expiresAt: almostExpired }).where(ticket)
  await db.update(RemoteDeviceTable).set({ lastSeenAt: new Date(Date.now() - 60_000) })
    .where(eq(RemoteDeviceTable.id, normalizeDenTypeId("remoteDevice", computerId)))
  assert.equal((await post("machine", machine, host)).status, 200)
  const [renewed] = await db.select({ expiresAt: AuthVerificationTable.expiresAt }).from(AuthVerificationTable).where(ticket)
  assert.ok(renewed && renewed.expiresAt > almostExpired)
  const viewer = { computerId, code: host.code, after: 0, action: "open" }
  assert.equal((await post("client", machine, viewer)).status, 401)
  assert.equal((await member("POST", `${path}/client`, viewer)).status, 200)
  assert.equal((await member("POST", `/v1/remote-devices/${computerId}/disconnect`)).status, 200)
  assert.deepEqual(await status(), { connected: false })
  assert.equal((await post("machine", machine, host)).status, 403)
  assert.equal((await member("GET", "/v1/me")).status, 200)
})
