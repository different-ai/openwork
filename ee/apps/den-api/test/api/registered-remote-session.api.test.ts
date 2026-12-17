import assert from "node:assert/strict"
import { after, test } from "node:test"
import { remoteSessionCommandClaimResponseSchema } from "@openwork/types/automations"
import { memberSessionListResponseSchema } from "@openwork/types/den/remote-sessions"
import { bootDen, field, summary, text, type Call } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())

const endpoint = "/v1/remote-sessions/registered"
const { orgId, owner } = await den.createOrg(await den.signUp("Native Session Owner"), "Native session fixtures")
const asOwner = den.as(owner, orgId)
const member = await den.newMember(owner, orgId, "Native Session Member", "member")
const asMember = den.as(member, orgId)
const outsider = await den.signUp("Native Session Outsider")

function expect(call: Call, status = 200) {
  assert.equal(call.status, status, summary(call))
  return call.body
}

async function setCloudChats(value: boolean) {
  expect(await den.setFeature(orgId, "cloudChats", value))
}

async function register(runnerId: string, label: string) {
  const minted = expect(await asMember("POST", "/v1/session-runners/token", {
    runnerId, protocolVersion: 1, supportedExecutionTargets: ["desktop"], appVersion: "1.7.0", platform: "darwin", concurrency: 1,
    capabilities: ["remote_session_v1", "remote_session_control_v1", "remote_session_recovery_v1", "remote_session_access_v1", "remote_session_choice_v1"],
  }))
  const token = text(field(minted, "token"), "runner token")
  expect(await den.request(token, "PUT", "/v1/session-runners/inventory", { body: {
    computer: { label, platform: "darwin", appVersion: "1.7.0" },
    workspaces: [{ workspaceId: "workspace-notes", name: "Notes", active: true, engine: "v2", defaultModel: null, models: [] }],
  } }))
  const allow = async (access: "off" | "created") => expect(await den.request(token, "PUT", "/v1/session-runners/sessions", { body: { access, chosen: true, sessions: [] } }))
  await allow("created")
  return { allow, claim: (id: string) => den.request(token, "POST", `/v1/remote-session-commands/${id}/claim`, { body: {} }) }
}

await setCloudChats(true)
expect(await den.asPlatformAdmin("PUT", `/v1/admin/organizations/${orgId}/openwork-web-access`, { enabled: true, reason: "Native session fixture" }))
expect(await asOwner("POST", `/v1/members/${member.memberId}/openwork-web`, { enabled: false }))
const selected = await register("selected-runner", "Selected computer")
const other = await register("other-runner", "Other computer")

async function directory() {
  return memberSessionListResponseSchema.parse(expect(await asMember("GET", "/v1/sessions")))
}

const computerId = text((await directory()).computers.find(({ label }) => label === "Selected computer")?.computerId, "selected computer ID")
const body = { computerId, prompt: "  Summarize the notes.\n", idempotencyKey: "first-run" }

test("registered admission requires membership, Cloud chats, and Web entitlement", async () => {
  expect(await den.request(null, "POST", endpoint, { orgId, body }), 401)
  expect(await den.request(outsider.token, "POST", endpoint, { orgId, body }), 404)
  await setCloudChats(false)
  try {
    assert.equal(field(expect(await asMember("POST", endpoint, body), 404), "feature"), "cloudChats")
  } finally {
    await setCloudChats(true)
  }
  assert.equal(field(expect(await asMember("POST", endpoint, body), 403), "error"), "openwork_web_access_required")
  assert.deepEqual((await directory()).sessions, [])
})

test("registered admission requires an exact computer ID and queues only on that computer", async () => {
  expect(await asOwner("POST", `/v1/members/${member.memberId}/openwork-web`, { enabled: true }))
  for (const invalid of [
    { ...body, computerId: undefined }, { ...body, computerId: ` ${computerId}` }, { ...body, computerId: "" },
    { ...body, prompt: undefined }, { ...body, prompt: " \n" }, { ...body, idempotencyKey: undefined },
    { ...body, idempotencyKey: "" }, { ...body, target: "cloud" }, { ...body, workspaceId: "workspace-notes" },
  ]) expect(await asMember("POST", endpoint, invalid), 400)
  assert.equal(field(expect(await asMember("POST", endpoint, { ...body, computerId: "unknown-runner" }), 404), "error"), "unknown_computer")
  await selected.allow("off")
  assert.equal(field(expect(await asMember("POST", endpoint, body), 409), "error"), "remote_access_off")
  await selected.allow("created")
  assert.deepEqual((await directory()).sessions, [])

  assert.equal((await directory()).computers.find(item => item.computerId === computerId)?.registered, true)
  const queued = expect(await asMember("POST", endpoint, body))
  const commandId = text(field(queued, "commandId"), "command ID")
  assert.deepEqual([field(queued, "target"), field(queued, "state"), field(queued, "computerId"), field(queued, "workspaceId")], ["registered", "queued", computerId, null])
  assert.deepEqual(expect(await asMember("POST", endpoint, body)), queued)
  assert.equal(field(expect(await asMember("POST", endpoint, { ...body, prompt: "Different notes" }), 409), "error"), "remote_session_idempotency_conflict")
  expect(await other.claim(commandId), 409)
  const { assignment } = remoteSessionCommandClaimResponseSchema.parse(expect(await selected.claim(commandId)))
  assert.equal(assignment.commandId, commandId)
  assert.equal(assignment.prompt, body.prompt)
})
