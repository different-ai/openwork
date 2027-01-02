import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuditEventTable, ComputerCommandTable, MemberTable, RemoteDeviceTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import {
  CLOUD_CHAT_SOURCE_ID, COMPUTER_SHELL_RUNNER_CAPABILITY, computerCommandClaimResponseSchema,
  computerCommandListResponseSchema, computerRunnerAccessResponseSchema, type ComputerAccessReport, type ComputerToolCall,
} from "@openwork/types/den/computers"
import { remoteDeviceResponseSchema } from "@openwork/types/den/remote-devices"
import { cloudChatComputersSchema } from "@openwork/types/den/remote-sessions"
import { bootDen, field, summary, text, type Call, type Json, type Member, type Method } from "./harness.js"

const serviceToken = randomBytes(32).toString("hex")
const den = await bootDen({ http: true, env: {
  DEN_DEPLOYMENT: "cloud", DEN_OPENWORK_WEB_ENABLED: "true", OPENWORK_CHAT_DEN_TOKEN: serviceToken,
  DEN_AUDIT_CAPTURE_ENABLED: "true", DEN_AUDIT_SELF_HOSTED_ENABLED: "true",
} })
after(() => den.close())
const { db } = await import("../../src/db.js")

const directory = "/v1/internal/cloud-chats/computers"
const execute = "/v1/internal/cloud-chats/execute"
const runnerAccess = "/v1/computer-runners/access"
const pending = "/v1/computer-runners/commands"
const claimPath = (id: string) => `/v1/computer-commands/${id}/claim`
const completePath = (id: string) => `/v1/computer-commands/${id}/complete`
const sendFile = (token: string, id: string, bytes: Uint8Array<ArrayBuffer>) => den.app.request(`/v1/computer-commands/${id}/file`, {
  method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" }, body: bytes,
})
const sourceFollowPath = (id: string) => `/v1/computer-sources/commands/${id}?waitMs=0`
const folder = "/fixture-notes"
const sessionId = `ses_${randomBytes(16).toString("hex")}`
const revision = randomUUID()
const read = { tool: "read", input: { path: "/shared/marker.txt", offset: 1, limit: 1 } } satisfies ComputerToolCall
const write = { tool: "write", input: { path: "/shared/marker.txt", content: "would change the fixture" } } satisfies ComputerToolCall
const completion = { status: "done", exitCode: 0, output: `${folder}/marker.txt: registered runner fixture marker`, truncated: false }
const cloudGrant = { source: { kind: "computer", id: CLOUD_CHAT_SOURCE_ID }, folders: [folder], writableFolders: [] } satisfies ComputerAccessReport["grants"][number]
const workbotGrant = { ...cloudGrant, source: { kind: "workbot" } } satisfies ComputerAccessReport["grants"][number]

function ok(call: Call, status = 200) {
  assert.equal(call.status, status, summary(call))
  return call.body
}

const { orgId, owner: admin } = await den.createOrg(await den.signUp("Fixture Admin"), "Registered computer fixtures")
const member = await den.newMember(admin, orgId, "Fixture Member", "member")
const unseated = await den.newMember(admin, orgId, "Fixture Unseated Member", "member")
const asAdmin = den.as(admin, orgId)
const asMember = den.as(member, orgId)
const foreign = await den.createOrg(await den.signUp("Fixture Outsider"), "Separate computer fixtures")
const setFeature = async (feature: "cloudChats" | "computers", enabled: boolean) => ok(await den.setFeature(orgId, feature, enabled))
const grantSeat = async (person: Member, enabled: boolean) => ok(await asAdmin("POST", `/v1/members/${person.memberId}/openwork-web`, { enabled }))

await setFeature("cloudChats", true)
ok(await den.asPlatformAdmin("PUT", `/v1/admin/organizations/${orgId}/openwork-web-access`, {
  enabled: true, reason: "Registered computer API fixture",
}))
await grantSeat(admin, true)
await grantSeat(member, true)
await grantSeat(unseated, false)
ok(await asAdmin("PATCH", "/v1/org/computer-rules", { runCode: true }))

async function desktop(person: Member, label: string) {
  const runnerId = randomUUID()
  const request = den.as(person, orgId)
  const { device } = remoteDeviceResponseSchema.parse(ok(await request("PUT", "/v1/remote-devices/this-computer", {
    installId: runnerId, label, platform: "darwin", appVersion: "1.7.0",
  })))
  const token = text(field(ok(await request("POST", "/v1/session-runners/token", {
    runnerId, protocolVersion: 1, supportedExecutionTargets: ["desktop"], appVersion: "1.7.0", platform: "darwin", concurrency: 1,
    capabilities: [COMPUTER_SHELL_RUNNER_CAPABILITY],
  })), "token"), "runner token")
  return {
    id: normalizeDenTypeId("remoteDevice", device.id), label, token,
    request: (method: Method, path: string, body?: unknown) => den.request(token, method, path, { body }),
  }
}

const target = await desktop(member, "Fixture Desk")
const other = await desktop(admin, "Fixture Admin Desk")
const report = async (...grants: ComputerAccessReport["grants"]) => ok(await target.request("PUT", runnerAccess, { choice: "allow", grants }))
const visibleAccess = async () => computerRunnerAccessResponseSchema.parse(ok(await target.request("GET", runnerAccess)))
const grantPath = `/v1/computers/${target.id}/sources/${CLOUD_CHAT_SOURCE_ID}`

test("runner access waits for required audit intent before reading or replacing grants", async () => {
  const { client } = await import("../../src/db.js")
  if (!("getConnection" in client)) throw new Error("Runner audit fixture requires MySQL")
  const before = await visibleAccess()
  await client.query(`CREATE TRIGGER reject_runner_intent BEFORE INSERT ON audit_event FOR EACH ROW
    BEGIN IF NEW.action IN ('computer.access.read.requested', 'computer.access.report.requested')
      THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture intent unavailable'; END IF; END`)
  try {
    ok(await target.request("GET", runnerAccess), 503)
    ok(await target.request("PUT", runnerAccess, { choice: "allow", grants: [cloudGrant] }), 503)
  } finally {
    await client.query("DROP TRIGGER reject_runner_intent")
  }
  assert.deepEqual(await visibleAccess(), before)
  const events = await db.$primary.select({ action: AuditEventTable.action, operation: AuditEventTable.operation_id })
    .from(AuditEventTable).where(eq(AuditEventTable.org_id, orgId))
  const served = events.filter(row => row.action === "computer.access.read.served")
  assert.equal(served.length, 2)
  for (const row of served) assert.ok(events.some(event => event.operation === row.operation && event.action === "computer.access.read.requested"))
})

const unusedFolder = `/shared/${"0".repeat(64)}`

function payload(computerId = target.id, call: ComputerToolCall = read, folderBinding = unusedFolder) {
  return { sessionId, computerId, revision, call, folder: folderBinding, callId: randomBytes(32).toString("hex") }
}

async function internal(method: Method, path: string, body?: unknown, owner: string | null = `${orgId}:${member.userId}`, token: string | null = serviceToken): Promise<Call> {
  const headers = new Headers()
  if (token) headers.set("authorization", `Bearer ${token}`)
  if (owner !== null) headers.set("x-openwork-chat-owner", owner)
  if (body !== undefined) headers.set("content-type", "application/json")
  const response = await den.app.request(path, { method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(8_000) })
  const raw = await response.text()
  let parsed: Json = raw
  try { parsed = JSON.parse(raw) } catch {}
  return { status: response.status, body: parsed, text: raw, headers: response.headers }
}

async function computers(person = member) {
  return cloudChatComputersSchema.parse(ok(await internal("GET", directory, undefined, `${orgId}:${person.userId}`))).computers
}

async function bindingFolder() {
  const bound = (await computers()).find(({ id }) => id === target.id)
  return text(bound?.folder, "target folder binding")
}

function commandRows() {
  return db.$primary.select({
    id: ComputerCommandTable.id, status: ComputerCommandTable.status, source: ComputerCommandTable.sourceDeviceId,
    actor: ComputerCommandTable.createdByUserId, organization: ComputerCommandTable.organizationId,
  }).from(ComputerCommandTable).where(eq(ComputerCommandTable.targetDeviceId, target.id)).orderBy(ComputerCommandTable.id)
}

async function takePending() {
  const { items } = computerCommandListResponseSchema.parse(ok(await target.request("GET", `${pending}?waitMs=5000`)))
  assert.equal(items.length, 1, "exactly one command must reach the intended runner")
  return text(items[0]?.id, "pending command id")
}

function begin(folderBinding = unusedFolder) {
  return internal("POST", execute, payload(target.id, read, folderBinding))
}

test("internal computer routes require the dedicated service credential and a seated, active member in the exact organization", async () => {
  await report(cloudGrant)
  const before = await commandRows()
  const bodyForExecute = payload(target.id, read, await bindingFolder())
  for (const [method, path, body] of [["GET", directory, undefined], ["POST", execute, bodyForExecute]] as const) {
    for (const token of [null, `${serviceToken}x`, member.token, target.token]) {
      ok(await internal(method, path, body, undefined, token), 401)
    }
    ok(await den.request(serviceToken, method, path, { body, headers: { "x-openwork-chat-owner": `${orgId}:${member.userId}` } }), 401)
    ok(await internal(method, path, body, null), 400)
    ok(await internal(method, path, body, `${orgId}:${member.userId}:extra`), 400)
    ok(await internal(method, path, body, `${orgId}:${foreign.owner.userId}`), 404)
    ok(await internal(method, path, body, `${foreign.orgId}:${member.userId}`), 404)
    assert.equal(field(ok(await internal(method, path, body, `${orgId}:${unseated.userId}`), 403), "error"), "openwork_web_access_required")
  }
  await grantSeat(unseated, true)
  assert.deepEqual(await computers(unseated), [])
  await db.update(MemberTable).set({ removedAt: new Date() }).where(eq(MemberTable.id, normalizeDenTypeId("member", unseated.memberId)))
  ok(await internal("GET", directory, undefined, `${orgId}:${unseated.userId}`), 404)
  ok(await internal("POST", execute, bodyForExecute, `${orgId}:${unseated.userId}`), 404)
  assert.deepEqual(await commandRows(), before)
})

test("private VM requires owner consent and provider verification; revocation prevents wake", async () => {
  const { createFakeProvider } = await import("@openwork/sandbox/testing")
  const { registered, sandboxDirectory } = await import("../../src/computers/chat-sandboxes.js")
  const provider = createFakeProvider()
  const actor = (person: Member) => ({
    organizationId: normalizeDenTypeId("organization", orgId), memberId: normalizeDenTypeId("member", person.memberId),
    userId: normalizeDenTypeId("user", person.userId),
  })
  const vms = sandboxDirectory((owner, id) => registered(owner, id, () => provider))
  const externalId = "private-linux"
  const { device } = remoteDeviceResponseSchema.parse(ok(await asMember("POST", "/v1/remote-devices", {
    label: "Private build", provider: "daytona", platform: "linux", externalId,
  }), 201))
  const access = `/v1/computers/${device.id}/access`
  assert.deepEqual(await vms.entries(actor(member)), [])
  ok(await asMember("PUT", access, { choice: "allow", scope: "whole_vm", folders: [folder] }))
  assert.deepEqual(await vms.entries(actor(member)), [])
  provider.fake.seed({ idempotencyKey: externalId, state: "stopped", labels: { "openwork-cloud-chat": device.id } })
  const [entry] = await vms.entries(actor(member))
  assert.equal(entry.startsWhenNeeded, true)
  assert.deepEqual(await vms.entries(actor(admin)), [])
  await assert.rejects(vms.execute(actor(member), entry.id, write, AbortSignal.abort()))
  ok(await asMember("PUT", access, { choice: "off" }))
  await assert.rejects(vms.execute(actor(member), entry.id, write, new AbortController().signal))
  assert.equal(provider.fake.count("start"), 0)
})

test("only the member's explicit Cloud chats grant lists and authorizes their registered machine", async () => {
  const before = await commandRows()
  ok(await asAdmin("PUT", runnerAccess, { choice: "allow", grants: [cloudGrant] }), 401)
  for (const grants of [[], [workbotGrant]]) {
    await report(...grants)
    assert.deepEqual(await computers(), [])
    assert.equal(field(ok(await begin(), 403), "error"), "computer_not_allowed")
  }
  const self = { ...cloudGrant, source: { kind: "computer", id: target.id } } as const
  await report(self, cloudGrant)
  assert.deepEqual((await visibleAccess()).grants, [{ ...cloudGrant, revokedAt: null }])
  const listed = await computers()
  assert.deepEqual(listed.map(({ id, label, online, kind }) => ({ id, label, online, kind })), [
    { id: target.id, label: target.label, online: true, kind: "member_machine" },
  ])
  const folderBinding = await bindingFolder()
  assert.match(folderBinding, /^\/shared\/[a-f0-9]{64}$/)
  assert.deepEqual(await computers(admin), [])
  ok(await internal("POST", execute, payload(target.id, read, folderBinding), `${orgId}:${admin.userId}`), 403)
  ok(await internal("POST", execute, { ...payload(target.id, read, folderBinding), owner: `${orgId}:${member.userId}` }, `${orgId}:${admin.userId}`), 400)
  ok(await internal("POST", execute, payload(other.id, read, folderBinding)), 403)
  assert.equal(field(ok(await internal("POST", execute, payload(target.id, write, folderBinding)), 403), "error"), "folder_read_only")
  await report({ ...cloudGrant, folders: ["/different-fixture-notes"] })
  try {
    assert.notEqual(await bindingFolder(), folderBinding)
    assert.equal(field(ok(await begin(folderBinding), 409), "error"), "binding_changed")
  } finally {
    await report(cloudGrant)
  }
  assert.deepEqual(await commandRows(), before)
})

test("a member without paid compute can use only their explicitly shared desktop", async (t) => {
  const access = `/v1/admin/organizations/${orgId}/openwork-web-access`
  const set = async (enabled: boolean) => ok(await den.asPlatformAdmin("PUT", access, { enabled, reason: "Chat access test" }))
  await set(false)
  t.after(() => set(true))
  const web = ok(await asMember("GET", "/v1/billing/web"))
  assert.equal(field(web, "billing", "stripe", "web", "memberHasAccess"), false)
  assert.equal(field(web, "billing", "stripe", "web", "memberCanChat"), true)
  for (const computerId of ["managed", `sandbox_${"a".repeat(64)}`]) {
    const result = await internal("POST", execute, { ...payload(target.id, read, unusedFolder), computerId, folder: "/shared" })
    assert.equal(field(ok(result, 403), "error"), "openwork_web_access_required")
  }
  await report(cloudGrant)
  const request = begin(await bindingFolder())
  const id = await takePending()
  ok(await other.request("POST", claimPath(id)), 404)
  ok(await other.request("POST", completePath(id), completion), 404)
  ok(await target.request("GET", sourceFollowPath(id)), 404)
  const { assignment } = computerCommandClaimResponseSchema.parse(ok(await target.request("POST", claimPath(id))))
  assert.equal((await sendFile(target.token, id, new Uint8Array([1]))).status, 409)
  ok(await target.request("POST", completePath(id), completion))
  assert.deepEqual(ok(await request), { output: "/shared/marker.txt: registered runner fixture marker", truncated: false })
  assert.equal(assignment.source.id, CLOUD_CHAT_SOURCE_ID)
  assert.equal(assignment.source.ownerMemberId, member.memberId)
  assert.deepEqual(assignment.call, { tool: read.tool, input: { ...read.input, path: `${folder}/marker.txt` } })
  assert.deepEqual(assignment.scope, { surface: "sandbox", folders: [folder], writableFolders: [] })
  assert.deepEqual(await commandRows(), [{ id, status: "done", source: CLOUD_CHAT_SOURCE_ID, actor: member.userId, organization: orgId }])
  assert.deepEqual(await db.$primary.select({ id: RemoteDeviceTable.id }).from(RemoteDeviceTable)
    .where(eq(RemoteDeviceTable.id, normalizeDenTypeId("remoteDevice", CLOUD_CHAT_SOURCE_ID))), [])
})

test("a Desktop preview accepts bytes only once from the claiming runner and never stores them as tool output", async () => {
  const { readDesktopFile } = await import("../../src/computers/cloud-chat-dispatch.js")
  const { takeComputerFile } = await import("../../src/remote-sessions/work-signal.js")
  const actor = { organizationId: normalizeDenTypeId("organization", orgId), memberId: normalizeDenTypeId("member", member.memberId), userId: normalizeDenTypeId("user", member.userId) }
  await report({ ...cloudGrant, folders: ["/shared"], writableFolders: ["/shared"] })
  const folder = await bindingFolder()
  const open = () => readDesktopFile(actor, target.id, folder, "/shared/sample.gif", AbortSignal.timeout(15_000))
  const bytes = new Uint8Array([0, 255, 128, 9])
  const request = open()
  const id = await takePending()
  assert.equal((await sendFile(target.token, id, bytes)).status, 409)
  const { assignment } = computerCommandClaimResponseSchema.parse(ok(await target.request("POST", claimPath(id))))
  assert.equal(assignment.call, undefined)
  assert.deepEqual(assignment.action, { type: "read", path: "/shared/sample.gif", preview: true })
  assert.equal((await sendFile(other.token, id, bytes)).status, 404)
  ok(await target.request("POST", completePath(id), completion), 409)
  assert.equal((await sendFile(target.token, id, bytes)).status, 200)
  assert.deepEqual(await request, bytes)
  assert.equal((await sendFile(target.token, id, bytes)).status, 409)
  assert.ok(!await takeComputerFile(id))
  const [row] = await db.$primary.select({ output: ComputerCommandTable.output }).from(ComputerCommandTable)
    .where(eq(ComputerCommandTable.id, normalizeDenTypeId("computerCommand", id)))
  assert.equal(row.output, null)
  const changed = assert.rejects(open(), { status: 409, code: "binding_changed" })
  const next = await takePending()
  ok(await target.request("POST", claimPath(next)))
  await report(cloudGrant)
  assert.equal((await sendFile(target.token, next, bytes)).status, 200)
  await changed
})

test("revoking Cloud chat access after enqueue prevents pickup and blocks later dispatches", async () => {
  await report(cloudGrant)
  const folderBinding = await bindingFolder()
  const request = begin(folderBinding)
  const id = await takePending()
  const revoked = field(ok(await asMember("DELETE", grantPath)), "source")
  assert.equal(field(revoked, "label"), "Cloud chats")
  assert.equal(field(ok(await target.request("POST", claimPath(id)), 409), "error"), "command_refused")
  assert.equal(field(ok(await request, 403), "error"), "source_not_allowed")
  const before = await commandRows()
  assert.equal(before.find((row) => row.id === id)?.status, "refused")
  await report(cloudGrant)
  assert.ok((await visibleAccess()).grants[0]?.revokedAt)
  assert.deepEqual(await computers(), [])
  assert.equal(field(ok(await begin(folderBinding), 403), "error"), "computer_not_allowed")
  assert.deepEqual(await commandRows(), before)
  ok(await asMember("POST", `${grantPath}/restore`))
})

test("a queued read cannot pick up a wider sandbox grant or a different shared folder", async () => {
  for (const folders of [[folder, "/another-fixture"], ["/replacement-fixture"]]) {
    await report(cloudGrant)
    const request = begin(await bindingFolder())
    const id = await takePending()
    try {
      await report({ ...cloudGrant, folders })
      assert.equal(field(ok(await target.request("POST", claimPath(id)), 409), "error"), "command_refused")
      ok(await request, 403)
      assert.equal((await commandRows()).find(row => row.id === id)?.status, "refused")
    } finally {
      await report(cloudGrant)
    }
  }
})

test("the Cloud chats flag and the member's Web seat independently block listing and dispatch", async () => {
  await report(cloudGrant)
  const folderBinding = await bindingFolder()
  const before = await commandRows()
  await setFeature("cloudChats", false)
  try {
    for (const result of [await internal("GET", directory), await begin(folderBinding)]) {
      const body = ok(result, 404)
      assert.equal(field(body, "error"), "feature_disabled")
      assert.equal(field(body, "feature"), "cloudChats")
    }
  } finally {
    await setFeature("cloudChats", true)
  }
  await grantSeat(member, false)
  try {
    ok(await internal("GET", directory), 403)
    ok(await begin(folderBinding), 403)
    assert.deepEqual(await commandRows(), before)
  } finally {
    await grantSeat(member, true)
  }
})
