import assert from "node:assert/strict"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuthVerificationTable, AutomationRunnerTable, RemoteDeviceTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, text } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { automationRepository } = await import("../../src/automations/repository.js")

test("a long-offline host reconnects as the same device after runner cleanup, but cannot undo disconnection", async () => {
  const { owner, orgId } = await den.createOrg(await den.signUp("Offline Owner"), "Offline Lab")
  const member = den.as(owner, orgId)
  for (const flag of ["computerTerminals", "cloudChats"] as const) await den.setFeature(orgId, flag, true)
  await member("PATCH", "/v1/org/computer-rules", { runCode: true, nativeTerminals: true })
  const path = "/v1/computer-terminals"
  const proof = randomBytes(32).toString("hex")
  const challenge = createHash("sha256").update(proof).digest("hex")
  const refresh = (activate = false) => den.request(null, "POST", `${path}/refresh`, {
    headers: { authorization: `Enrollment ${proof}`, "x-openwork-activate": activate ? "yes" : "no" },
  })
  assert.equal((await member("POST", `${path}/approve`, {
    challenge, label: "Offline", platform: "linux", sources: ["cloud"], temporary: false, sandbox: true,
  })).status, 200)
  const id = text(field((await refresh(true)).body, "computerId"), "computer ID")
  const d = RemoteDeviceTable
  const [device] = await db.select().from(d).where(eq(d.id, normalizeDenTypeId("remoteDevice", id)))
  assert.ok(device)
  const day = 86_400_000
  await db.update(AutomationRunnerTable).set({ last_seen_at: new Date(Date.now() - 35 * day) })
    .where(eq(AutomationRunnerTable.id, device.externalId))
  const removed = await automationRepository.pruneRunnerState({ runnersSeenBefore: Date.now() - 30 * day, notificationsBefore: 0, limit: 10 })
  assert.equal(removed.runners, 1)
  const restored = await Promise.all([refresh(), refresh()])
  assert.deepEqual(restored.map(result => field(result.body, "computerId")), [id, id])
  assert.equal((await db.select().from(d).where(eq(d.externalId, device.externalId))).length, 1)
  assert.equal((await member("PATCH", `/v1/remote-devices/${id}`, { label: "Renamed" })).status, 200)
  const list = async () => field((await member("GET", `${path}/registrations`)).body, "computers")
  const hosts = await list()
  assert.ok(Array.isArray(hosts))
  assert.deepEqual(hosts.map(host => field(host, "label")), ["Renamed"])
  assert.equal((await member("POST", `/v1/remote-devices/${id}/disconnect`)).status, 200)
  assert.equal((await refresh()).status, 401)
  assert.deepEqual(await list(), [])
  assert.equal((await db.select().from(AutomationRunnerTable).where(eq(AutomationRunnerTable.id, device.externalId))).length, 0)
})

test("headless approval is owner-scoped, survives restart, includes future desktops and can be revoked", async () => {
  const { owner, orgId } = await den.createOrg(await den.signUp("Computer Owner"), "Computer Lab")
  const member = den.as(owner, orgId)
  const other = await den.createOrg(await den.signUp("Separate Owner"), "Separate Lab")
  const outsider = den.as(other.owner, other.orgId)
  const path = "/v1/computer-terminals"
  const proof = randomBytes(32).toString("hex")
  const challenge = createHash("sha256").update(proof).digest("hex")
  const headers = { authorization: `Enrollment ${proof}` }
  const refresh = (activate = false) => den.request(null, "POST", `${path}/refresh`, {
    headers: { ...headers, "x-openwork-activate": activate ? "yes" : "no" },
  })
  const approval = { challenge, label: "Build machine", platform: "darwin", sources: ["all"], temporary: false, sandbox: false }
  assert.equal((await refresh()).status, 401)
  assert.equal((await member("POST", `${path}/approve`, approval)).status, 403)
  for (const flag of ["computerTerminals", "cloudChats"] as const) assert.equal((await den.setFeature(orgId, flag, true)).status, 200)
  assert.equal((await member("PATCH", "/v1/org/computer-rules", { runCode: true, nativeTerminals: true })).status, 200)
  assert.equal((await member("POST", `${path}/approve`, approval)).status, 200)
  assert.equal((await member("POST", `${path}/approve`, approval)).status, 403)
  assert.equal(field((await refresh()).body, "pending"), true)
  assert.equal((await den.request(null, "GET", "/v1/me", { headers })).status, 401)
  const attempts = await Promise.all([refresh(true), refresh(true)])
  assert.deepEqual(attempts.map(attempt => attempt.status).sort(), [200, 403])
  const first = attempts.find(attempt => attempt.status === 200)
  assert.ok(first)
  const deviceId = text(field(first.body, "computerId"), "registered computer")
  const listing = await member("GET", `${path}/registrations`)
  const hosts = field(listing.body, "computers")
  assert.ok(Array.isArray(hosts))
  assert.deepEqual(hosts.map(host => field(host, "id")), [deviceId])
  assert.deepEqual(field(first.body, "native"), [])
  assert.deepEqual(field(first.body, "sandbox"), ["rdv_00000000000000000000000000"])
  assert.equal(field((await refresh()).body, "computerId"), deviceId)
  assert.equal((await refresh(true)).status, 403)
  assert.equal((await den.request(null, "GET", "/v1/computer-runners/commands", { headers })).status, 200)
  assert.equal((await den.request(null, "PUT", "/v1/computer-runners/access", { headers, body: { choice: "off", grants: [] } })).status, 403)
  const runnerId = randomUUID()
  const minted = await member("POST", "/v1/session-runners/token", {
    runnerId, protocolVersion: 1, supportedExecutionTargets: ["desktop"], appVersion: "1.0.0", platform: "darwin", concurrency: 1, capabilities: [],
  })
  const runnerToken = text(field(minted.body, "token"), "runner token")
  const desktop = await member("PUT", "/v1/remote-devices/this-computer", {
    installId: runnerId, label: "Laptop", platform: "darwin", appVersion: "1.0.0",
  })
  const source = text(field(desktop.body, "device", "id"), "source")
  assert.deepEqual(field((await refresh()).body, "native"), [source])
  const chat = { sourceId: source, grantId: randomUUID() }
  const channel = (sourceId: string) => den.request(null, "POST", `${path}/channel`, {
    headers, body: { code: "a".repeat(32), ack: 0, chat: { ...chat, sourceId } },
  })
  assert.equal((await channel("rdv_00000000000000000000000000")).status, 403)
  assert.equal((await channel(source)).status, 200)
  const routes = async () => field((await den.request(runnerToken, "GET", `${path}/chat`)).body, "computers")
  assert.deepEqual(await routes(), [{ id: deviceId, label: "Build machine", platform: "darwin", grantId: chat.grantId }])
  const change = { deviceId, action: "revoke", source }
  assert.equal((await outsider("POST", `${path}/manage`, change)).status, 403)
  assert.equal((await member("POST", `${path}/manage`, change)).status, 200)
  assert.deepEqual(field((await refresh()).body, "native"), [])
  assert.equal((await channel(source)).status, 403)
  assert.deepEqual(await routes(), [])
  assert.equal((await member("POST", `${path}/manage`, { ...change, action: "allow" })).status, 200)
  assert.deepEqual(field((await refresh()).body, "native"), [source])
  assert.equal((await member("POST", `${path}/manage`, { deviceId, action: "unenroll" })).status, 200)
  assert.equal((await refresh()).status, 401)
  assert.equal((await member("POST", `${path}/approve`, approval)).status, 403)
  assert.equal((await den.request(null, "GET", "/v1/computer-runners/commands", { headers })).status, 401)
})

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
