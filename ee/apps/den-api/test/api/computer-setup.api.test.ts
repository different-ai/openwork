import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { AuthSessionTable, MemberTable, WorkerTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_AUDIT_CAPTURE_ENABLED: "true", DEN_AUDIT_SELF_HOSTED_ENABLED: "true" } })
after(() => den.close())

const { db } = await import("../../src/db.js")
const { MAX_COMPUTER_SETUP_MEMBERS, setCloudComputersAvailableForTest } = await import("../../src/organization-computer-setup.js")

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana-setup@acme.test"), "Computer setup fixture")
const lee = await den.newMember(dana, orgId, "Lee Park", "admin")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const priya = await den.newMember(dana, orgId, "Priya Nair")
const omar = await den.newMember(dana, orgId, "Omar Diaz", "admin")
const asLee = den.as(lee, orgId)
const asSam = den.as(sam, orgId)
const asOmar = den.as(omar, orgId)

const northstar = await den.createOrg(await den.signUp("Noor Haddad", "noor-setup@northstar.test"), "Northstar fixture")
const asNoor = den.as(northstar.owner, northstar.orgId)

const path = "/v1/org/computers"
const feature = "adminComputerSetup"

type Result = { memberId: string; result: string; reason?: string; computerId?: string; status?: string; email?: string }

function results(body: unknown): Result[] {
  const list = field(body, "results")
  assert.ok(Array.isArray(list), JSON.stringify(body))
  return list as Result[]
}

async function cloudComputersOf(organizationId: string) {
  return db.$primary
    .select({ id: WorkerTable.id, userId: WorkerTable.created_by_user_id, status: WorkerTable.status, destination: WorkerTable.destination })
    .from(WorkerTable)
    .where(and(eq(WorkerTable.org_id, normalizeDenTypeId("organization", organizationId)), eq(WorkerTable.destination, "cloud")))
}

async function complimentaryWeb(organizationId: string, enabled: boolean) {
  const granted = await den.asPlatformAdmin("PUT", `/v1/admin/organizations/${organizationId}/openwork-web-access`, { enabled, reason: "Fixture organization for the computer setup test" })
  assert.equal(granted.status, 200, summary(granted))
}

test("the route does not exist until the feature is on", async () => {
  setCloudComputersAvailableForTest(() => true)
  const off = await asLee("POST", path, { memberIds: [sam.memberId] })
  assert.deepEqual([off.status, field(off.body, "error"), field(off.body, "feature")], [404, "feature_disabled", feature], summary(off))
  assert.equal((await cloudComputersOf(orgId)).length, 0)
  assert.equal((await den.setFeature(orgId, feature, true)).status, 200)
})

test("only someone with Set up cloud computers and a recent sign-in may use it", async () => {
  const member = await asSam("POST", path, { memberIds: [sam.memberId] })
  assert.deepEqual([member.status, field(member.body, "error"), field(member.body, "requiredPermission")], [403, "forbidden", "computers.create"], summary(member))

  // Omar is an admin who signed in three hours ago.
  await db.update(AuthSessionTable).set({ createdAt: new Date(Date.now() - 3 * 60 * 60_000) }).where(eq(AuthSessionTable.userId, normalizeDenTypeId("user", omar.userId)))
  const stale = await asOmar("POST", path, { memberIds: [sam.memberId] })
  assert.deepEqual([stale.status, field(stale.body, "reason")], [403, "fresh_auth_required"], summary(stale))

  assert.equal((await cloudComputersOf(orgId)).length, 0)
})

test("the list of members is bounded and must be member ids", async () => {
  for (const memberIds of [[], ["sam@acme.test"], Array.from({ length: MAX_COMPUTER_SETUP_MEMBERS + 1 }, () => sam.memberId), "everyone"]) {
    const refused = await asLee("POST", path, { memberIds })
    assert.equal(refused.status, 400, `${JSON.stringify(memberIds).slice(0, 60)}: ${summary(refused)}`)
  }
  assert.equal((await cloudComputersOf(orgId)).length, 0)
})

test("an organization without OpenWork Web, or a deployment without cloud computers, gets none", async () => {
  const noWeb = await asLee("POST", path, { memberIds: [sam.memberId] })
  assert.deepEqual([noWeb.status, field(noWeb.body, "error")], [403, "openwork_web_access_required"], summary(noWeb))

  await complimentaryWeb(orgId, true)
  setCloudComputersAvailableForTest(null)
  const noRuntime = await asLee("POST", path, { memberIds: [sam.memberId] })
  assert.deepEqual([noRuntime.status, field(noRuntime.body, "error")], [404, "cloud_not_found"], summary(noRuntime))
  setCloudComputersAvailableForTest(() => true)

  assert.equal((await cloudComputersOf(orgId)).length, 0)
})

test("an admin creates one cloud computer for each member who has OpenWork Web, and running it again changes nothing", async () => {
  await db.update(MemberTable).set({ openworkWeb: false }).where(eq(MemberTable.id, normalizeDenTypeId("member", priya.memberId)))

  const first = await asLee("POST", path, { memberIds: [sam.memberId, priya.memberId, sam.memberId] })
  assert.equal(first.status, 200, summary(first))
  const created = results(first.body)
  assert.deepEqual(created.map((entry) => [entry.memberId, entry.result, entry.reason ?? null]), [
    [sam.memberId, "created", null],
    [priya.memberId, "skipped", "no_openwork_web"],
  ])
  assert.equal(created[0].email, sam.email)

  const computers = await cloudComputersOf(orgId)
  assert.deepEqual(computers.map((computer) => [computer.id, computer.userId]), [[created[0].computerId, sam.userId]])

  const again = await asLee("POST", path, { memberIds: [sam.memberId, priya.memberId] })
  assert.deepEqual(results(again.body).map((entry) => [entry.result, entry.computerId ?? null]), [["exists", created[0].computerId], ["skipped", null]])
  assert.equal((await cloudComputersOf(orgId)).length, 1)

  // The computer is the member's own: it is the one they get when they open the cloud themselves.
  assert.equal((await cloudComputersOf(orgId))[0].userId, sam.userId)
  assert.notEqual(sam.userId, lee.userId)
})

test("someone who was invited and has not accepted yet gets no computer", async () => {
  const email = "kim-setup@acme.test"
  const invited = await den.as(dana, orgId)("POST", "/v1/invitations", { email, role: "member" })
  assert.equal(invited.status, 201, summary(invited))
  const [pending] = await db.$primary.select({ id: MemberTable.id, userId: MemberTable.userId }).from(MemberTable)
    .where(and(eq(MemberTable.organizationId, normalizeDenTypeId("organization", orgId)), eq(MemberTable.inviteId, normalizeDenTypeId("invitation", String(field(invited.body, "invitationId"))))))
  assert.equal(pending?.userId, null)
  const before = (await cloudComputersOf(orgId)).length

  const answer = await asLee("POST", path, { memberIds: [pending.id] })
  assert.equal(answer.status, 200, summary(answer))
  assert.deepEqual(results(answer.body), [{ memberId: pending.id, result: "not_joined" }])
  assert.equal((await cloudComputersOf(orgId)).length, before)
})

test("members of another organization are never touched", async () => {
  assert.equal((await den.setFeature(northstar.orgId, feature, true)).status, 200)
  await complimentaryWeb(northstar.orgId, true)

  const crossed = await asLee("POST", path, { memberIds: [northstar.owner.memberId, lee.memberId] })
  assert.equal(crossed.status, 200, summary(crossed))
  assert.deepEqual(results(crossed.body).map((entry) => [entry.memberId, entry.result]), [
    [northstar.owner.memberId, "not_found"],
    [lee.memberId, "created"],
  ])
  assert.equal((await cloudComputersOf(northstar.orgId)).length, 0)

  const reverse = await asNoor("POST", path, { memberIds: [sam.memberId] })
  assert.deepEqual(results(reverse.body).map((entry) => entry.result), ["not_found"])
  assert.equal((await cloudComputersOf(northstar.orgId)).length, 0)
  assert.equal((await cloudComputersOf(orgId)).length, 2)
})

test("the audit log records who was given a computer, and agents are not offered the action", async () => {
  const stored = await den.auditStorageText()
  assert.match(stored, /computer\.setup/)
  assert.ok(stored.includes(sam.memberId), "the member a computer was created for is on the record")

  const token = await den.mintMcpToken(lee, orgId)
  const found = await den.callMcpTool(token, "search_capabilities", { query: "set up create cloud computer for members", limit: 20 })
  const matches = field(found.body, "matches")
  const offered = (Array.isArray(matches) ? matches : []).filter((match) => String(match.path).startsWith(path))
  assert.ok(offered.every((match) => match.method === "GET"), found.raw)
})
