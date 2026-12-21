import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuthAccountTable, MemberTable, ScimGroupTable, ScimProviderTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, summary, text, type Call } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { db } = await import("../../src/db.js")
const { runConfigBlobWorkerOnce } = await import("../../src/config-blobs/worker.js")

function expectStatus(call: Call, code: number) {
  assert.equal(call.status, code, summary(call))
  return call.body
}

async function settle(api: ReturnType<typeof den.as>, id: string) {
  for (let i = 0; i < 30; i++) {
    await runConfigBlobWorkerOnce()
    const body = expectStatus(await api("GET", `/v1/config-blobs/change-requests/${id}`), 200)
    const state = field(body, "changeRequest", "status")
    if (!["uploaded", "analyzing", "queued", "applying", "stale"].includes(String(state))) return body
  }
  throw new Error("Config request did not settle")
}

function planItems(plan: unknown, area: string) {
  return list(field(plan, "plan", "areas")).filter((entry) => entry.area === area).flatMap((entry) => list(entry.items))
}

test("Config import applies what OpenWork owns for people the identity provider (SCIM) manages", async () => {
  const source = await den.createOrg(await den.signUp("Directory Source"), "Directory source")
  const target = await den.createOrg(await den.signUp("Directory Target"), "Directory target")
  const person = await den.newMember(source.owner, source.orgId, "Directory Person", "admin")
  const targetPerson = await den.join(target.owner, target.orgId, person)
  const orgId = normalizeDenTypeId("organization", target.orgId)

  const manualName = `Manual ${den.stamp}`
  const directoryName = `Directory ${den.stamp}`
  await den.createTeam(source.owner, source.orgId, manualName, [person.memberId])
  await den.createTeam(source.owner, source.orgId, directoryName, [])
  const manualTeam = await den.createTeam(target.owner, target.orgId, manualName, [])
  const directoryTeam = await den.createTeam(target.owner, target.orgId, directoryName, [targetPerson.memberId])

  const providerId = `directory-${target.orgId}`
  await db.insert(ScimProviderTable).values({ id: createDenTypeId("scimProvider"), providerId, organizationId: orgId,
    scimToken: "synthetic-not-a-live-token", groupMappingMode: "create_teams" })
  await db.insert(AuthAccountTable).values({ id: createDenTypeId("account"), providerId, accountId: `account-${den.stamp}`,
    userId: normalizeDenTypeId("user", person.userId) })
  await db.insert(ScimGroupTable).values({ id: createDenTypeId("scimGroup"), organizationId: orgId, providerId,
    scimGroupId: `group-${den.stamp}`, displayName: directoryName, teamId: normalizeDenTypeId("team", directoryTeam) })

  const skillName = `directory-downstream-${den.stamp}`
  expectStatus(await den.as(source.owner, source.orgId)("POST", "/v1/plugins", { name: skillName, components: [{ type: "skill", input: {
    rawSourceText: `---\nname: ${skillName}\ndescription: Synthetic downstream witness.\n---\n\nRead the witness.`,
  } }] }), 201)
  const blob = expectStatus(await den.as(source.owner, source.orgId)("GET", "/v1/config-blobs/export?areas=members.people,members.teams,plugins.skills,plugins.plugins"), 200)

  const admin = den.as(target.owner, target.orgId)
  const submitted = expectStatus(await admin("POST", "/v1/config-blobs/change-requests", { blob, mode: "merge" }), 202)
  const id = text(field(submitted, "changeRequest", "id"), "request id")
  await settle(admin, id)
  const plan = expectStatus(await admin("GET", `/v1/config-blobs/change-requests/${id}/plan`), 200)
  assert.equal(field(plan, "plan", "summary", "blocking"), 0, JSON.stringify(plan))
  const reviewed = planItems(plan, "members.people").find((item) => JSON.stringify(item).includes(person.email))
  assert.ok(reviewed, JSON.stringify(plan))
  assert.equal(reviewed.op, "update", JSON.stringify(reviewed))
  assert.match(JSON.stringify(reviewed), /role .{0,4} Managed by your identity provider \(SCIM\); left as member/)
  assert.match(JSON.stringify(reviewed), /team synced from your identity provider/)

  expectStatus(await admin("POST", `/v1/config-blobs/change-requests/${id}/apply`, { planHash: field(plan, "plan", "planHash") }), 200)
  const applied = await settle(admin, id)
  assert.equal(field(applied, "changeRequest", "status"), "applied", JSON.stringify(applied))

  const [row] = await db.select({ role: MemberTable.role }).from(MemberTable).where(eq(MemberTable.id, normalizeDenTypeId("member", targetPerson.memberId)))
  assert.equal(row?.role, "member", "role stays with the identity provider")
  const teamMembers = async (teamId: string) => {
    const body = expectStatus(await admin("GET", `/v1/teams/${teamId}`), 200)
    return JSON.stringify(body).includes(targetPerson.memberId)
  }
  assert.equal(await teamMembers(manualTeam), true, "manual team membership is applied")
  assert.equal(await teamMembers(directoryTeam), true, "SCIM-synced team membership is left to the identity provider")
  const skills = expectStatus(await admin("GET", "/v1/config-blobs/export?areas=plugins.skills"), 200)
  assert.ok(list(field(skills, "areas", "plugins", "skills", "items")).some((item) => item.name === skillName), "downstream areas are applied")

  const without = structuredClone(blob) as Record<string, unknown>
  const people = field(without, "areas", "members", "people") as { items: unknown[] }
  people.items = people.items.filter((item) => !JSON.stringify(item).includes(person.email))
  const mirrored = expectStatus(await admin("POST", "/v1/config-blobs/change-requests", { blob: without, mode: "mirror" }), 202)
  const mirrorId = text(field(mirrored, "changeRequest", "id"), "request id")
  await settle(admin, mirrorId)
  expectStatus(await admin("PUT", `/v1/config-blobs/change-requests/${mirrorId}/decisions`, { deletes: [{ area: "members.people", targetId: targetPerson.memberId }] }), 200)
  const mirrorPlan = expectStatus(await admin("GET", `/v1/config-blobs/change-requests/${mirrorId}/plan`), 200)
  const removal = planItems(mirrorPlan, "members.people").find((item) => field(item, "target", "id") === targetPerson.memberId)
  assert.ok(removal, JSON.stringify(mirrorPlan))
  assert.notEqual(removal.op, "delete", JSON.stringify(removal))
  assert.match(JSON.stringify(removal), /Managed by your identity provider \(SCIM\)/)
})
