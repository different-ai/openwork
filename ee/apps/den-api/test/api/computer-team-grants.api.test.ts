import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq, sql } from "@openwork-ee/den-db/drizzle"
import { CloudComputerGrantTable, CloudComputerTeamGrantTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_AUDIT_CAPTURE_ENABLED: "true", DEN_AUDIT_SELF_HOSTED_ENABLED: "true" } })
after(() => den.close())

const { db } = await import("../../src/db.js")
const { setCloudComputersAvailableForTest, setCloudComputerProvisionerForTest } = await import("../../src/organization-computer-setup.js")
const { resolveCloudRuntimeAccess } = await import("../../src/workers/worker-access.js")

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana-team-grants@acme.test"), "Computer team grants fixture")
const lee = await den.newMember(dana, orgId, "Lee Chen", "admin")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const priya = await den.newMember(dana, orgId, "Priya Nair")
const kim = await den.newMember(dana, orgId, "Kim Park")
const asDana = den.as(dana, orgId)
const asLee = den.as(lee, orgId)
const asSam = den.as(sam, orgId)
const asPriya = den.as(priya, orgId)
const asKim = den.as(kim, orgId)

const northstar = await den.createOrg(await den.signUp("Noor Haddad", "noor-team-grants@northstar.test"), "Northstar team grants fixture")
const asNoor = den.as(northstar.owner, northstar.orgId)

const feature = "computerGrants"
const off = "Shared computer grants are not turned on for this organization."
const shared = "/v1/org/computers/shared"

type Call = Awaited<ReturnType<typeof asLee>>

const provisioned: string[] = []

function refusal(call: Call) {
  return [call.status, field(call.body, "error")]
}

function computer(call: Call) {
  return field(call.body, "computer") as Record<string, unknown>
}

async function teamGrantRows(organization: string) {
  const rows = await db.$primary.select({ workerId: CloudComputerTeamGrantTable.worker_id, teamId: CloudComputerTeamGrantTable.team_id })
    .from(CloudComputerTeamGrantTable)
    .where(eq(CloudComputerTeamGrantTable.organization_id, normalizeDenTypeId("organization", organization)))
  return rows.map((row) => `${row.workerId}:${row.teamId}`).sort()
}

async function memberGrantCount(organization: string) {
  const rows = await db.$primary.select({ id: CloudComputerGrantTable.id }).from(CloudComputerGrantTable)
    .where(eq(CloudComputerGrantTable.organization_id, normalizeDenTypeId("organization", organization)))
  return rows.length
}

async function access(organization: string, computerId: string, memberId: string) {
  const result = await resolveCloudRuntimeAccess({
    organizationId: normalizeDenTypeId("organization", organization),
    workerId: normalizeDenTypeId("worker", computerId),
    grantedMemberId: normalizeDenTypeId("member", memberId),
  }, {
    getSandboxRecord: async () => null,
    inspectSandbox: async () => { throw new Error("a shared computer has no machine to inspect") },
    startWake: () => undefined,
    startRecovery: () => undefined,
  })
  return result.status
}

async function grantedTo(caller: typeof asLee) {
  const listed = await caller("GET", `${shared}/granted`)
  assert.equal(listed.status, 200, summary(listed))
  return (field(listed.body, "computers") as Array<{ name: string }>).map((entry) => entry.name)
}

async function teamsOf(computerId: string) {
  const listed = await asLee("GET", `${shared}/${computerId}/grants`)
  assert.equal(listed.status, 200, summary(listed))
  return (field(listed.body, "teams") as Array<{ teamId: string; name: string; members: number; grantedByMemberId: string }>)
}

setCloudComputersAvailableForTest(() => true)
setCloudComputerProvisionerForTest(async (input) => {
  provisioned.push(input.workerId)
  return { provider: "stub", url: `https://${input.workerId}.runtime.test`, status: "provisioning" }
})
for (const organization of [orgId, northstar.orgId]) {
  const granted = await den.asPlatformAdmin("PUT", `/v1/admin/organizations/${organization}/openwork-web-access`, { enabled: true, reason: "Fixture organization for the computer team grants test" })
  assert.equal(granted.status, 200, summary(granted))
}

const dataTeam = await den.createTeam(dana, orgId, "Data", [sam.memberId, priya.memberId])
const designTeam = await den.createTeam(dana, orgId, "Design", [kim.memberId])
const northstarTeam = await den.createTeam(northstar.owner, northstar.orgId, "Northstar data", [northstar.owner.memberId])

let dataBox = ""
let northstarBox = ""

test("with the feature off, team grants do not exist and nothing is stored", async () => {
  const anyComputer = "wrk_00000000000000000000000000"
  const calls = [
    await asLee("POST", `${shared}/${anyComputer}/team-grants`, { teamId: dataTeam }),
    await asLee("DELETE", `${shared}/${anyComputer}/team-grants/${dataTeam}`),
  ]
  for (const call of calls) {
    assert.deepEqual([call.status, field(call.body, "error"), field(call.body, "feature"), field(call.body, "message")], [404, "feature_disabled", feature, off], summary(call))
  }
  assert.deepEqual(await teamGrantRows(orgId), [])
  for (const organization of [orgId, northstar.orgId]) assert.equal((await den.setFeature(organization, feature, true)).status, 200)

  const created = await asLee("POST", shared, { name: "data-box" })
  assert.equal(created.status, 200, summary(created))
  assert.deepEqual([computer(created).grants, computer(created).teamGrants], [0, 0])
  dataBox = String(computer(created).id)
  const theirs = await asNoor("POST", shared, { name: "data-box" })
  assert.equal(theirs.status, 200, summary(theirs))
  northstarBox = String(computer(theirs).id)
})

test("a member without the admin permissions cannot grant or revoke for a team", async () => {
  assert.equal((await asSam("POST", `${shared}/${dataBox}/team-grants`, { teamId: dataTeam })).status, 403)
  assert.equal((await asSam("DELETE", `${shared}/${dataBox}/team-grants/${dataTeam}`)).status, 403)
  assert.deepEqual(await teamGrantRows(orgId), [])
})

test("an admin grants a shared computer to a team, and everyone in the team passes the access check", async () => {
  for (const member of [sam, priya, kim, lee]) assert.equal(await access(orgId, dataBox, member.memberId), "missing")

  const granted = await asLee("POST", `${shared}/${dataBox}/team-grants`, { teamId: dataTeam })
  assert.equal(granted.status, 200, summary(granted))
  assert.deepEqual([field(granted.body, "result"), computer(granted).grants, computer(granted).teamGrants], ["granted", 0, 1])
  assert.deepEqual([field(granted.body, "grant", "teamId"), field(granted.body, "grant", "name"), field(granted.body, "grant", "members"), field(granted.body, "grant", "grantedByMemberId")], [dataTeam, "Data", 2, lee.memberId])

  const again = await asDana("POST", `${shared}/${dataBox}/team-grants`, { teamId: dataTeam })
  assert.deepEqual([again.status, field(again.body, "result"), field(again.body, "grant", "grantedByMemberId")], [200, "exists", lee.memberId], summary(again))
  assert.equal((await teamGrantRows(orgId)).length, 1)
  assert.equal(await memberGrantCount(orgId), 0, "a team grant writes no member grant")

  assert.equal(await access(orgId, dataBox, sam.memberId), "waking")
  assert.equal(await access(orgId, dataBox, priya.memberId), "waking")
  for (const [who, member] of [["someone in another team", kim], ["the admin who granted it", lee], ["the owner", dana]] as const) {
    assert.equal(await access(orgId, dataBox, member.memberId), "missing", who)
  }
  assert.deepEqual(await grantedTo(asSam), ["data-box"])
  assert.deepEqual(await grantedTo(asKim), [])
  assert.deepEqual((await teamsOf(dataBox)).map((entry) => [entry.teamId, entry.name, entry.members]), [[dataTeam, "Data", 2]])

  const listed = await asLee("GET", shared)
  assert.deepEqual((field(listed.body, "computers") as Array<{ name: string; grants: number; teamGrants: number }>).map((entry) => [entry.name, entry.grants, entry.teamGrants]), [["data-box", 0, 1]])
})

test("a member can be off while a peer uses the same team grant", async () => {
  const path = `/v1/admin/organizations/${orgId}/members/${sam.memberId}/capabilities`
  const set = (value: boolean | null) => den.asPlatformAdmin("PUT", path, { capabilities: { computerGrants: value } })
  assert.equal((await set(false)).status, 200)
  assert.equal(await access(orgId, dataBox, sam.memberId), "missing")
  assert.deepEqual(refusal(await asSam("GET", `${shared}/granted`)), [404, "feature_disabled"])
  assert.equal(await access(orgId, dataBox, priya.memberId), "waking")
  assert.equal((await set(null)).status, 200)
  assert.equal(await access(orgId, dataBox, sam.memberId), "waking")
})

test("access follows who is in the team now", async () => {
  const joined = await asDana("PATCH", `/v1/teams/${dataTeam}`, { memberIds: [sam.memberId, kim.memberId] })
  assert.equal(joined.status, 200, summary(joined))
  assert.equal(await access(orgId, dataBox, kim.memberId), "waking", "someone who joins the team is covered")
  assert.equal(await access(orgId, dataBox, priya.memberId), "missing", "someone who leaves the team is not")
  assert.deepEqual(await grantedTo(asPriya), [])

  const back = await asDana("PATCH", `/v1/teams/${dataTeam}`, { memberIds: [sam.memberId, priya.memberId] })
  assert.equal(back.status, 200, summary(back))
  assert.equal(await access(orgId, dataBox, priya.memberId), "waking")
  assert.equal(await access(orgId, dataBox, kim.memberId), "missing")
})

test("another organization's computer or team answers 404 and nothing changes", async () => {
  const before = [await teamGrantRows(orgId), await teamGrantRows(northstar.orgId)]
  const calls = [
    await asLee("POST", `${shared}/${northstarBox}/team-grants`, { teamId: dataTeam }),
    await asLee("POST", `${shared}/${dataBox}/team-grants`, { teamId: northstarTeam }),
    await asNoor("POST", `${shared}/${dataBox}/team-grants`, { teamId: northstarTeam }),
    await asNoor("POST", `${shared}/${northstarBox}/team-grants`, { teamId: dataTeam }),
    await asNoor("DELETE", `${shared}/${dataBox}/team-grants/${dataTeam}`),
  ]
  assert.deepEqual(calls.map(refusal), [
    [404, "computer_not_found"],
    [404, "team_not_found"],
    [404, "computer_not_found"],
    [404, "team_not_found"],
    [404, "computer_not_found"],
  ], calls.map(summary).join("\n"))
  assert.deepEqual([await teamGrantRows(orgId), await teamGrantRows(northstar.orgId)], before)
  assert.equal(await access(northstar.orgId, dataBox, sam.memberId), "missing")
  assert.equal(await access(orgId, northstarBox, sam.memberId), "missing")

  const other = await asNoor("DELETE", `${shared}/${northstarBox}/team-grants/${dataTeam}`)
  assert.deepEqual([other.status, field(other.body, "result")], [200, "not_granted"], summary(other))
  assert.equal((await teamGrantRows(orgId)).length, 1)
})

test("a team grant and a member's own grant are separate, and each revoke ends only its own", async () => {
  const own = await asLee("POST", `${shared}/${dataBox}/grants`, { memberId: sam.memberId })
  assert.deepEqual([field(own.body, "result"), computer(own).grants, computer(own).teamGrants], ["granted", 1, 1], summary(own))

  const memberRevoked = await asLee("DELETE", `${shared}/${dataBox}/grants/${sam.memberId}`)
  assert.equal(field(memberRevoked.body, "result"), "revoked", summary(memberRevoked))
  assert.equal(await access(orgId, dataBox, sam.memberId), "waking", "the team still covers Sam")

  assert.equal(field((await asLee("POST", `${shared}/${dataBox}/grants`, { memberId: sam.memberId })).body, "result"), "granted")
  const revoked = await asLee("DELETE", `${shared}/${dataBox}/team-grants/${dataTeam}`)
  assert.deepEqual([revoked.status, field(revoked.body, "result"), field(revoked.body, "teamId"), computer(revoked).grants, computer(revoked).teamGrants], [200, "revoked", dataTeam, 1, 0], summary(revoked))
  assert.equal(await access(orgId, dataBox, sam.memberId), "waking", "Sam's own grant is left alone")
  assert.equal(await access(orgId, dataBox, priya.memberId), "missing", "the revoke takes effect on the next check")
  assert.deepEqual(await teamsOf(dataBox), [])

  const again = await asLee("DELETE", `${shared}/${dataBox}/team-grants/${dataTeam}`)
  assert.deepEqual([again.status, field(again.body, "result")], [200, "not_granted"], summary(again))
  assert.equal(field((await asLee("DELETE", `${shared}/${dataBox}/grants/${sam.memberId}`)).body, "result"), "revoked")
})

test("turning the feature off, or removing someone from the organization, ends team access", async () => {
  assert.equal(field((await asLee("POST", `${shared}/${dataBox}/team-grants`, { teamId: dataTeam })).body, "result"), "granted")
  assert.equal(await access(orgId, dataBox, priya.memberId), "waking")
  assert.equal((await den.setFeature(orgId, feature, false)).status, 200)
  assert.equal(await access(orgId, dataBox, priya.memberId), "missing")
  assert.equal((await den.setFeature(orgId, feature, true)).status, 200)
  assert.equal(await access(orgId, dataBox, priya.memberId), "waking")

  const removed = await asDana("DELETE", `/v1/members/${priya.memberId}`)
  assert.equal(removed.status, 204, summary(removed))
  assert.equal(await access(orgId, dataBox, priya.memberId), "missing")
  assert.equal(await access(orgId, dataBox, sam.memberId), "waking")
})

test("deleting a team takes its grants with it", async () => {
  assert.equal(field((await asLee("POST", `${shared}/${dataBox}/team-grants`, { teamId: designTeam })).body, "result"), "granted")
  assert.equal(await access(orgId, dataBox, kim.memberId), "waking")
  assert.equal((await den.setFeature(orgId, feature, false)).status, 200)
  const deleted = await asDana("DELETE", `/v1/teams/${designTeam}`)
  assert.equal(deleted.status, 204, summary(deleted))
  assert.equal((await den.setFeature(orgId, feature, true)).status, 200)
  assert.equal(await access(orgId, dataBox, kim.memberId), "missing")
  assert.deepEqual((await teamGrantRows(orgId)).map((row) => row.split(":")[1]), [normalizeDenTypeId("team", dataTeam)])
  assert.deepEqual((await teamsOf(dataBox)).map((entry) => entry.name), ["Data"])
})

test("the audit log records each team grant and revoke, and no machine was ever started", async () => {
  const stored = await den.auditStorageText()
  for (const action of ["computer.shared.team_grant", "computer.shared.team_revoke"]) assert.ok(stored.includes(action), action)
  assert.ok(stored.includes(dataTeam), "which team was granted the computer is on the record")
  assert.deepEqual(provisioned, [], "granting a shared computer to a team starts no machine")
})

test("deleting an organization takes its team grants with it", async () => {
  assert.equal(field((await asNoor("POST", `${shared}/${northstarBox}/team-grants`, { teamId: northstarTeam })).body, "result"), "granted")
  assert.equal((await teamGrantRows(northstar.orgId)).length, 1)
  const ours = await teamGrantRows(orgId)
  assert.equal((await den.setFeature(northstar.orgId, feature, false)).status, 200)
  const deleted = await asNoor("DELETE", "/v1/org", { confirmation: "Northstar team grants fixture" })
  assert.ok(deleted.status < 300, summary(deleted))
  assert.deepEqual(await teamGrantRows(northstar.orgId), [])
  assert.deepEqual(await teamGrantRows(orgId), ours)
})

test("before the team grant migration, teams and organizations with workers can still be deleted", async () => {
  assert.equal((await den.setFeature(orgId, feature, false)).status, 200)
  await db.execute(sql`RENAME TABLE cloud_computer_team_grant TO fixture_future_team_grants`)
  try {
    assert.equal(await access(orgId, dataBox, sam.memberId), "missing")
    const team = await asDana("DELETE", `/v1/teams/${dataTeam}`)
    assert.equal(team.status, 204, summary(team))
    const org = await asDana("DELETE", "/v1/org", { confirmation: "Computer team grants fixture" })
    assert.ok(org.status < 300, summary(org))
  } finally {
    await db.execute(sql`RENAME TABLE fixture_future_team_grants TO cloud_computer_team_grant`)
  }
})

test("only a missing team grant table is optional during cleanup", async () => {
  const { teamGrantTableMissing } = await import("../../src/computer-team-grant-cleanup.js")
  const missing = "Table 'fixture.cloud_computer_team_grant' doesn't exist"
  assert.equal(teamGrantTableMissing({ cause: { errno: 1146, message: missing } }), true)
  assert.equal(teamGrantTableMissing({ body: { message: `${missing} (errno 1146) (sqlstate 42S02)` } }), true)
  assert.equal(teamGrantTableMissing({ code: "ER_NO_SUCH_TABLE", message: "Table 'fixture.team' doesn't exist; query: delete from cloud_computer_team_grant" }), false)
  assert.equal(teamGrantTableMissing({ errno: 1205, message: "Lock wait timeout exceeded" }), false)
  assert.equal(teamGrantTableMissing({ code: "ER_TABLEACCESS_DENIED_ERROR", message: "DELETE command denied for table 'cloud_computer_team_grant'" }), false)
})
