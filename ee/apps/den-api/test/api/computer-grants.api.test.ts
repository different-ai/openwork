import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq, isNotNull } from "@openwork-ee/den-db/drizzle"
import { CloudComputerGrantTable, MemberTable, WorkerTable, WorkerTokenTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_AUDIT_CAPTURE_ENABLED: "true", DEN_AUDIT_SELF_HOSTED_ENABLED: "true" } })
after(() => den.close())

const { db } = await import("../../src/db.js")
const { setCloudComputersAvailableForTest, setCloudComputerProvisionerForTest } = await import("../../src/organization-computer-setup.js")
const { setCloudComputerSizeMachinesForTest } = await import("../../src/workers/cloud-runtime.js")
const { resolveCloudRuntimeAccess } = await import("../../src/workers/worker-access.js")

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana-grants@acme.test"), "Computer grants fixture")
const lee = await den.newMember(dana, orgId, "Lee Chen", "admin")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const priya = await den.newMember(dana, orgId, "Priya Nair")
const asDana = den.as(dana, orgId)
const asLee = den.as(lee, orgId)
const asSam = den.as(sam, orgId)
const asPriya = den.as(priya, orgId)

const northstar = await den.createOrg(await den.signUp("Noor Haddad", "noor-grants@northstar.test"), "Northstar grants fixture")
const asNoor = den.as(northstar.owner, northstar.orgId)

const feature = "computerGrants"
const off = "Shared computer grants are not turned on for this organization."
const shared = "/v1/org/computers/shared"
const organizationId = normalizeDenTypeId("organization", orgId)

type Call = Awaited<ReturnType<typeof asLee>>
type Grant = { memberId: string; kind: string; name: string | null; email: string | null; agentId: string | null; grantedByMemberId: string }

// Every machine the stub provisioner was asked to start. A shared computer never starts one.
const provisioned: string[] = []
// Every computer the access check asked to wake.
const woken: string[] = []

function refusal(call: Call) {
  return [call.status, field(call.body, "error")]
}

function disabled(call: Call) {
  return [call.status, field(call.body, "error"), field(call.body, "feature"), field(call.body, "message")]
}

function computer(call: Call) {
  return field(call.body, "computer") as Record<string, unknown>
}

async function complimentaryWeb(organization: string) {
  const granted = await den.asPlatformAdmin("PUT", `/v1/admin/organizations/${organization}/openwork-web-access`, { enabled: true, reason: "Fixture organization for the computer grants test" })
  assert.equal(granted.status, 200, summary(granted))
}

async function sharedRows(organization: string) {
  return db.$primary.select({ id: WorkerTable.id, name: WorkerTable.shared_name, owner: WorkerTable.created_by_user_id, status: WorkerTable.status, size: WorkerTable.size })
    .from(WorkerTable)
    .where(and(eq(WorkerTable.org_id, normalizeDenTypeId("organization", organization)), isNotNull(WorkerTable.shared_name)))
}

async function grantRows(organization: string) {
  const rows = await db.$primary.select({ workerId: CloudComputerGrantTable.worker_id, memberId: CloudComputerGrantTable.member_id })
    .from(CloudComputerGrantTable)
    .where(eq(CloudComputerGrantTable.organization_id, normalizeDenTypeId("organization", organization)))
  return rows.map((row) => `${row.workerId}:${row.memberId}`).sort()
}

async function grantsOf(computerId: string): Promise<Grant[]> {
  const listed = await asLee("GET", `${shared}/${computerId}/grants`)
  assert.equal(listed.status, 200, summary(listed))
  return field(listed.body, "grants") as Grant[]
}

// The access check itself, with the cloud runtime replaced so that nothing is started.
async function access(organization: string, computerId: string, memberId: string) {
  return resolveCloudRuntimeAccess({
    organizationId: normalizeDenTypeId("organization", organization),
    workerId: normalizeDenTypeId("worker", computerId),
    grantedMemberId: normalizeDenTypeId("member", memberId),
  }, {
    getSandboxRecord: async () => null,
    inspectSandbox: async () => { throw new Error("a shared computer has no machine to inspect") },
    startWake: (workerId) => { woken.push(workerId) },
    startRecovery: (workerId) => { woken.push(workerId) },
  })
}

async function grantedTo(caller: typeof asLee) {
  const listed = await caller("GET", `${shared}/granted`)
  assert.equal(listed.status, 200, summary(listed))
  return (field(listed.body, "computers") as Array<{ name: string }>).map((entry) => entry.name)
}

async function insertGrantByHand(computerId: string, memberId: string) {
  await db.insert(CloudComputerGrantTable).values({
    id: createDenTypeId("cloudComputerGrant"),
    organization_id: organizationId,
    worker_id: normalizeDenTypeId("worker", computerId),
    member_id: normalizeDenTypeId("member", memberId),
    created_by_member_id: normalizeDenTypeId("member", lee.memberId),
  })
}

async function createAgent(caller: typeof asLee, name: string) {
  const created = await caller("POST", "/v1/personal-agents", { name, brief: `What ${name} does.` })
  assert.equal(created.status, 201, summary(created))
  return { id: String(field(created.body, "agent", "id")), memberId: String(field(created.body, "agent", "memberId")) }
}

setCloudComputersAvailableForTest(() => true)
setCloudComputerProvisionerForTest(async (input) => {
  provisioned.push(input.workerId)
  return { provider: "stub", url: `https://${input.workerId}.runtime.test`, status: "provisioning" }
})
for (const organization of [orgId, northstar.orgId]) {
  assert.equal((await den.setFeature(organization, "personalAgents", true)).status, 200)
}
await complimentaryWeb(orgId)
assert.equal((await den.setFeature(orgId, "adminComputerSetup", true)).status, 200)

const helper = await createAgent(asSam, "Build helper")
const northstarAgent = await createAgent(asNoor, "Northstar helper")

// Sam's own cloud computer, set up the usual way. It belongs to Sam and must never be grantable.
const setUp = await asLee("POST", "/v1/org/computers", { memberIds: [sam.memberId] })
assert.equal(setUp.status, 200, summary(setUp))
const samsComputer = String((field(setUp.body, "results") as Array<{ computerId: string }>)[0]?.computerId)

let buildBox = ""
let northstarBox = ""

test("with the feature off, shared computers and grants do not exist and nothing is stored", async () => {
  const someComputer = samsComputer
  const calls = [
    await asLee("POST", shared, { name: "build-box" }),
    await asLee("GET", shared),
    await asLee("GET", `${shared}/granted`),
    await asLee("GET", `${shared}/${someComputer}/grants`),
    await asLee("POST", `${shared}/${someComputer}/grants`, { memberId: priya.memberId }),
    await asLee("DELETE", `${shared}/${someComputer}/grants/${priya.memberId}`),
  ]
  for (const call of calls) assert.deepEqual(disabled(call), [404, "feature_disabled", feature, off], summary(call))
  assert.deepEqual(await sharedRows(orgId), [])
  assert.deepEqual(await grantRows(orgId), [])

  const listed = await asLee("GET", "/v1/org/computers?instanceDestination=cloud")
  assert.equal(listed.status, 200, summary(listed))
  assert.deepEqual((field(listed.body, "instances") as Array<{ id: string }>).map((instance) => instance.id), [samsComputer])

  for (const organization of [orgId, northstar.orgId]) assert.equal((await den.setFeature(organization, feature, true)).status, 200)
})

test("an admin creates a named shared computer that belongs to the organization, and no machine is started", async () => {
  const created = await asLee("POST", shared, { name: "build-box" })
  assert.equal(created.status, 200, summary(created))
  assert.equal(field(created.body, "result"), "created")
  assert.deepEqual(Object.keys(computer(created)).sort(), ["createdAt", "grants", "id", "name", "status", "teamGrants"])
  assert.deepEqual([computer(created).name, computer(created).status, computer(created).grants], ["build-box", "stopped", 0])
  buildBox = String(computer(created).id)

  const [row] = await sharedRows(orgId)
  assert.deepEqual([row?.id, row?.name, row?.owner, row?.status, row?.size], [normalizeDenTypeId("worker", buildBox), "build-box", null, "stopped", null])
  const tokens = await db.$primary.select({ id: WorkerTokenTable.id }).from(WorkerTokenTable).where(eq(WorkerTokenTable.worker_id, normalizeDenTypeId("worker", buildBox)))
  assert.deepEqual(tokens, [], "no access token is minted for a shared computer")

  const again = await asDana("POST", shared, { name: "build-box" })
  assert.deepEqual([again.status, field(again.body, "result"), computer(again).id], [200, "exists", buildBox], summary(again))
  assert.equal((await sharedRows(orgId)).length, 1, "a name is one computer in an organization")
})

test("a name that is not allowed, or reserved for members' own computers, is refused and nothing is stored", async () => {
  for (const name of ["Build Box", "-build", "build-", "build_box", "", "b".repeat(49)]) {
    const refused = await asLee("POST", shared, { name })
    assert.equal(refused.status, 400, `${JSON.stringify(name)}: ${summary(refused)}`)
  }
  const reserved = await asLee("POST", shared, { name: "cloud" })
  assert.deepEqual(refusal(reserved), [409, "name_reserved"], summary(reserved))
  const extra = await asLee("POST", shared, { name: "render-box", memberId: sam.memberId })
  assert.equal(extra.status, 400, summary(extra))
  assert.deepEqual((await sharedRows(orgId)).map((row) => row.name), ["build-box"])
})

test("a size follows the Computer sizes rules, and an existing shared computer is never resized", async () => {
  setCloudComputerSizeMachinesForTest({ large: { image: { id: "acme-large-image", version: "acme-large-v1" } } })

  const sizesOff = await asLee("POST", shared, { name: "render-box", size: "large" })
  assert.deepEqual(disabled(sizesOff), [404, "feature_disabled", "computerSizes", "Computer sizes are not turned on for this organization."], summary(sizesOff))

  assert.equal((await den.setFeature(orgId, "computerSizes", true)).status, 200)
  const notSetUp = await asLee("POST", shared, { name: "render-box", size: "medium" })
  assert.deepEqual(refusal(notSetUp), [409, "size_unavailable"], summary(notSetUp))
  assert.deepEqual((await sharedRows(orgId)).map((row) => row.name), ["build-box"])

  const sized = await asLee("POST", shared, { name: "render-box", size: "large" })
  assert.deepEqual([sized.status, field(sized.body, "result"), computer(sized).size], [200, "created", "large"], summary(sized))

  const kept = await asLee("POST", shared, { name: "build-box", size: "large" })
  assert.deepEqual([kept.status, field(kept.body, "result"), computer(kept).size], [200, "exists", null], summary(kept))

  assert.equal((await den.setFeature(orgId, "computerSizes", false)).status, 200)
  setCloudComputerSizeMachinesForTest(null)
})

test("an organization without OpenWork Web, or a deployment without cloud computers, gets no shared computer", async () => {
  const noWeb = await asNoor("POST", shared, { name: "build-box" })
  assert.equal(noWeb.status, 403, summary(noWeb))
  assert.deepEqual(await sharedRows(northstar.orgId), [])

  setCloudComputersAvailableForTest(() => false)
  const noCloud = await asLee("POST", shared, { name: "render-box-2" })
  assert.deepEqual(refusal(noCloud), [404, "cloud_not_found"], summary(noCloud))
  setCloudComputersAvailableForTest(() => true)
  assert.equal((await sharedRows(orgId)).some((row) => row.name === "render-box-2"), false)

  await complimentaryWeb(northstar.orgId)
  const theirs = await asNoor("POST", shared, { name: "build-box" })
  assert.deepEqual([theirs.status, field(theirs.body, "result")], [200, "created"], summary(theirs))
  northstarBox = String(computer(theirs).id)
  assert.notEqual(northstarBox, buildBox, "the same name in another organization is another computer")
})

test("a member without the admin permissions cannot create, list, grant or revoke", async () => {
  const before = [await sharedRows(orgId), await grantRows(orgId)]
  const needsCreate = [
    await asSam("POST", shared, { name: "sams-box" }),
    await asSam("POST", `${shared}/${buildBox}/grants`, { memberId: sam.memberId }),
    await asSam("DELETE", `${shared}/${buildBox}/grants/${sam.memberId}`),
  ]
  for (const call of needsCreate) {
    assert.deepEqual([call.status, field(call.body, "error"), field(call.body, "requiredPermission")], [403, "forbidden", "computers.create"], summary(call))
  }
  const needsView = [await asSam("GET", shared), await asSam("GET", `${shared}/${buildBox}/grants`)]
  for (const call of needsView) {
    assert.deepEqual([call.status, field(call.body, "error"), field(call.body, "requiredPermission")], [403, "forbidden", "computers.view"], summary(call))
  }
  assert.deepEqual([await sharedRows(orgId), await grantRows(orgId)], before)
  assert.deepEqual(await grantedTo(asSam), [], "a member may ask what they are granted, and Sam is granted nothing")
})

test("an admin grants a shared computer to a member and to an agent, one by one", async () => {
  const granted = await asLee("POST", `${shared}/${buildBox}/grants`, { memberId: priya.memberId })
  assert.equal(granted.status, 200, summary(granted))
  assert.equal(field(granted.body, "result"), "granted")
  const grant = field(granted.body, "grant") as Grant
  assert.deepEqual(
    [grant.memberId, grant.kind, grant.name, grant.email, grant.agentId, grant.grantedByMemberId],
    [priya.memberId, "member", "Priya Nair", priya.email, null, lee.memberId],
  )
  assert.equal(computer(granted).grants, 1)

  const twice = await asLee("POST", `${shared}/${buildBox}/grants`, { memberId: priya.memberId })
  assert.deepEqual([twice.status, field(twice.body, "result"), computer(twice).grants], [200, "exists", 1], summary(twice))

  const agent = await asLee("POST", `${shared}/${buildBox}/grants`, { agentId: helper.id })
  assert.equal(agent.status, 200, summary(agent))
  const agentGrant = field(agent.body, "grant") as Grant
  assert.deepEqual(
    [field(agent.body, "result"), agentGrant.memberId, agentGrant.kind, agentGrant.name, agentGrant.email, agentGrant.agentId],
    ["granted", helper.memberId, "agent", "Build helper", null, helper.id],
  )

  const both = await asLee("POST", `${shared}/${buildBox}/grants`, { memberId: sam.memberId, agentId: helper.id })
  assert.equal(both.status, 400, summary(both))
  const neither = await asLee("POST", `${shared}/${buildBox}/grants`, {})
  assert.equal(neither.status, 400, summary(neither))

  assert.deepEqual((await grantsOf(buildBox)).map((entry) => [entry.kind, entry.name]), [["member", "Priya Nair"], ["agent", "Build helper"]])
  const listed = await asLee("GET", shared)
  assert.deepEqual(
    (field(listed.body, "computers") as Array<{ name: string; grants: number }>).map((entry) => [entry.name, entry.grants]),
    [["build-box", 2], ["render-box", 0]],
    "members' own computers are never listed as shared",
  )
})

test("someone who has not accepted their invitation cannot be granted a computer", async () => {
  const invited = await asDana("POST", "/v1/invitations", { email: "kim-grants@acme.test", role: "member" })
  assert.equal(invited.status, 201, summary(invited))
  const [pending] = await db.$primary.select({ id: MemberTable.id, userId: MemberTable.userId }).from(MemberTable)
    .where(and(eq(MemberTable.organizationId, organizationId), eq(MemberTable.inviteId, normalizeDenTypeId("invitation", String(field(invited.body, "invitationId"))))))
  assert.equal(pending?.userId, null)
  const before = await grantRows(orgId)
  const refused = await asLee("POST", `${shared}/${buildBox}/grants`, { memberId: pending?.id })
  assert.deepEqual(refusal(refused), [409, "member_not_joined"], summary(refused))
  assert.deepEqual(await grantRows(orgId), before)
})

test("another organization's computer, member or agent answers 404 and nothing changes", async () => {
  const before = [await grantRows(orgId), await grantRows(northstar.orgId)]

  const theirMember = await asLee("POST", `${shared}/${buildBox}/grants`, { memberId: northstar.owner.memberId })
  assert.deepEqual(refusal(theirMember), [404, "member_not_found"], summary(theirMember))
  const theirAgent = await asLee("POST", `${shared}/${buildBox}/grants`, { agentId: northstarAgent.id })
  assert.deepEqual(refusal(theirAgent), [404, "agent_not_found"], summary(theirAgent))
  const theirAgentAsMember = await asLee("POST", `${shared}/${buildBox}/grants`, { memberId: northstarAgent.memberId })
  assert.deepEqual(refusal(theirAgentAsMember), [404, "member_not_found"], summary(theirAgentAsMember))

  const theirComputer = [
    await asLee("POST", `${shared}/${northstarBox}/grants`, { memberId: priya.memberId }),
    await asLee("GET", `${shared}/${northstarBox}/grants`),
    await asLee("DELETE", `${shared}/${northstarBox}/grants/${priya.memberId}`),
    await asNoor("POST", `${shared}/${buildBox}/grants`, { memberId: northstar.owner.memberId }),
    await asNoor("GET", `${shared}/${buildBox}/grants`),
    await asNoor("DELETE", `${shared}/${buildBox}/grants/${priya.memberId}`),
  ]
  for (const call of theirComputer) assert.deepEqual(refusal(call), [404, "computer_not_found"], summary(call))

  assert.deepEqual([await grantRows(orgId), await grantRows(northstar.orgId)], before)
  const theirs = await asNoor("GET", shared)
  assert.deepEqual((field(theirs.body, "computers") as Array<{ id: string }>).map((entry) => entry.id), [northstarBox])
})

test("a member's own computer can never be granted, by the routes or by a grant written straight into the database", async () => {
  const before = await grantRows(orgId)
  const routes = [
    await asLee("POST", `${shared}/${samsComputer}/grants`, { memberId: priya.memberId }),
    await asLee("POST", `${shared}/${samsComputer}/grants`, { agentId: helper.id }),
    await asLee("GET", `${shared}/${samsComputer}/grants`),
    await asLee("DELETE", `${shared}/${samsComputer}/grants/${priya.memberId}`),
  ]
  for (const call of routes) assert.deepEqual(refusal(call), [409, "not_shared"], summary(call))
  assert.deepEqual(await grantRows(orgId), before)

  await insertGrantByHand(samsComputer, priya.memberId)
  assert.deepEqual(await access(orgId, samsComputer, priya.memberId), { status: "missing" })
  assert.deepEqual(await grantedTo(asPriya), ["build-box"], "the forged grant shows Priya nothing more")

  // A computer whose owner's account was deleted has no owner either. It is still not a shared computer.
  const samsWorker = normalizeDenTypeId("worker", samsComputer)
  await db.update(WorkerTable).set({ created_by_user_id: null }).where(eq(WorkerTable.id, samsWorker))
  assert.deepEqual(await access(orgId, samsComputer, priya.memberId), { status: "missing" })
  const orphan = await asLee("POST", `${shared}/${samsComputer}/grants`, { memberId: priya.memberId })
  assert.deepEqual(refusal(orphan), [409, "not_shared"], summary(orphan))
  await db.update(WorkerTable).set({ created_by_user_id: normalizeDenTypeId("user", sam.userId) }).where(eq(WorkerTable.id, samsWorker))

  await db.delete(CloudComputerGrantTable).where(eq(CloudComputerGrantTable.worker_id, samsWorker))
  assert.deepEqual(await grantRows(orgId), before)
  assert.deepEqual(woken, [])
})

test("the access check lets in a granted member or agent, and nobody else", async () => {
  const worker = normalizeDenTypeId("worker", buildBox)
  assert.deepEqual(await access(orgId, buildBox, priya.memberId), { status: "waking", workerId: worker, reason: "stopped" })
  assert.deepEqual(await access(orgId, buildBox, helper.memberId), { status: "waking", workerId: worker, reason: "stopped" })
  assert.deepEqual(woken, [worker, worker])

  for (const [who, memberId] of [["the owner of the organization", dana.memberId], ["the admin who granted it", lee.memberId], ["an ungranted member", sam.memberId]] as const) {
    assert.deepEqual(await access(orgId, buildBox, memberId), { status: "missing" }, who)
  }
  const elsewhere = [
    await access(orgId, northstarBox, priya.memberId),
    await access(northstar.orgId, buildBox, priya.memberId),
    await access(northstar.orgId, northstarBox, priya.memberId),
    await access(orgId, buildBox, northstar.owner.memberId),
  ]
  for (const result of elsewhere) assert.deepEqual(result, { status: "missing" })
  assert.deepEqual(woken, [worker, worker], "a refused check wakes nothing")

  assert.deepEqual(await grantedTo(asPriya), ["build-box"])
  assert.deepEqual(await grantedTo(asLee), [])
})

test("a revoke takes effect on the next check", async () => {
  assert.equal((await access(orgId, buildBox, priya.memberId)).status, "waking")
  const revoked = await asLee("DELETE", `${shared}/${buildBox}/grants/${priya.memberId}`)
  assert.deepEqual([revoked.status, field(revoked.body, "result"), computer(revoked).grants], [200, "revoked", 1], summary(revoked))
  assert.deepEqual(await access(orgId, buildBox, priya.memberId), { status: "missing" })
  assert.deepEqual(await grantedTo(asPriya), [])
  assert.equal((await access(orgId, buildBox, helper.memberId)).status, "waking", "the agent's grant is its own")

  const again = await asLee("DELETE", `${shared}/${buildBox}/grants/${priya.memberId}`)
  assert.deepEqual([again.status, field(again.body, "result")], [200, "not_granted"], summary(again))
  assert.deepEqual((await grantsOf(buildBox)).map((entry) => entry.name), ["Build helper"])
})

test("turning the feature off ends access at once", async () => {
  assert.equal((await access(orgId, buildBox, helper.memberId)).status, "waking")
  assert.equal((await den.setFeature(orgId, feature, false)).status, 200)
  assert.deepEqual(await access(orgId, buildBox, helper.memberId), { status: "missing" })
  assert.deepEqual(disabled(await asLee("GET", `${shared}/granted`)), [404, "feature_disabled", feature, off])
  assert.equal((await den.setFeature(orgId, feature, true)).status, 200)
  assert.equal((await access(orgId, buildBox, helper.memberId)).status, "waking")
})

test("someone removed from the organization, and an archived agent, lose access and their grants", async () => {
  const regranted = await asLee("POST", `${shared}/${buildBox}/grants`, { memberId: priya.memberId })
  assert.equal(field(regranted.body, "result"), "granted", summary(regranted))
  assert.equal((await access(orgId, buildBox, priya.memberId)).status, "waking")

  const removed = await asDana("DELETE", `/v1/members/${priya.memberId}`)
  assert.equal(removed.status, 204, summary(removed))
  assert.deepEqual(await access(orgId, buildBox, priya.memberId), { status: "missing" })
  assert.equal((await grantRows(orgId)).some((row) => row.endsWith(`:${normalizeDenTypeId("member", priya.memberId)}`)), false, "the grant is deleted with the membership")

  // Even a grant that outlived the membership opens nothing.
  await insertGrantByHand(buildBox, priya.memberId)
  assert.deepEqual(await access(orgId, buildBox, priya.memberId), { status: "missing" })
  assert.deepEqual((await grantsOf(buildBox)).map((entry) => entry.name), ["Build helper"])
  const regrant = await asLee("POST", `${shared}/${buildBox}/grants`, { memberId: priya.memberId })
  assert.deepEqual(refusal(regrant), [404, "member_not_found"], summary(regrant))

  const archived = await asSam("DELETE", `/v1/personal-agents/${helper.id}`)
  assert.equal(archived.status, 200, summary(archived))
  assert.deepEqual(await access(orgId, buildBox, helper.memberId), { status: "missing" })
  assert.equal((await grantRows(orgId)).some((row) => row.endsWith(`:${normalizeDenTypeId("member", helper.memberId)}`)), false, "the grant is deleted with the agent")
  const archivedGrant = await asLee("POST", `${shared}/${buildBox}/grants`, { agentId: helper.id })
  assert.deepEqual(refusal(archivedGrant), [404, "agent_not_found"], summary(archivedGrant))
  assert.deepEqual(await grantsOf(buildBox), [])
})

test("the audit log records each grant and revoke, no machine was ever started, and agents are not offered the actions", async () => {
  const stored = await den.auditStorageText()
  for (const action of ["computer.shared.create", "computer.shared.grant", "computer.shared.revoke"]) assert.ok(stored.includes(action), action)
  assert.ok(stored.includes(priya.memberId), "who was granted the computer is on the record")

  assert.deepEqual(provisioned.filter((workerId) => workerId !== normalizeDenTypeId("worker", samsComputer)), [], "creating and granting shared computers starts no machine")
  for (const row of await sharedRows(orgId)) assert.equal(row.status, "stopped")

  const token = await den.mintMcpToken(lee, orgId)
  const found = await den.callMcpTool(token, "search_capabilities", { query: "grant a shared cloud computer to a member", limit: 20 })
  const matches = field(found.body, "matches")
  const offered = (Array.isArray(matches) ? matches : []).filter((match) => String(match.path).startsWith("/v1/org/computers"))
  assert.ok(offered.every((match) => match.method === "GET" && !String(match.path).includes("/shared")), found.raw)
})

test("deleting an organization takes its shared computers and their grants with it", async () => {
  const granted = await asNoor("POST", `${shared}/${northstarBox}/grants`, { memberId: northstar.owner.memberId })
  assert.equal(field(granted.body, "result"), "granted", summary(granted))
  assert.equal((await grantRows(northstar.orgId)).length, 1)
  const ours = [await sharedRows(orgId), await grantRows(orgId)]

  const deleted = await asNoor("DELETE", "/v1/org", { confirmation: "Northstar grants fixture" })
  assert.ok(deleted.status < 300, summary(deleted))
  assert.deepEqual(await sharedRows(northstar.orgId), [])
  assert.deepEqual(await grantRows(northstar.orgId), [])
  assert.deepEqual(await access(northstar.orgId, northstarBox, northstar.owner.memberId), { status: "missing" })
  assert.deepEqual([await sharedRows(orgId), await grantRows(orgId)], ours, "another organization's shared computers are untouched")
})
