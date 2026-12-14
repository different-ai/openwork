import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { AuthSessionTable, WorkerTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_AUDIT_CAPTURE_ENABLED: "true", DEN_AUDIT_SELF_HOSTED_ENABLED: "true" } })
after(() => den.close())

const { db } = await import("../../src/db.js")
const { setCloudComputersAvailableForTest } = await import("../../src/organization-computer-setup.js")
const { setCloudComputerStopForTest } = await import("../../src/organization-computer-stop.js")
const { wakeCloudWorker } = await import("../../src/workers/cloud-lifecycle.js")

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana-stop@acme.test"), "Computer stop fixture")
const lee = await den.newMember(dana, orgId, "Lee Chen", "admin")
const kim = await den.newMember(dana, orgId, "Kim Park", "admin")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const priya = await den.newMember(dana, orgId, "Priya Nair")
const asLee = den.as(lee, orgId)
const asKim = den.as(kim, orgId)
const asSam = den.as(sam, orgId)

const northstar = await den.createOrg(await den.signUp("Noor Haddad", "noor-stop@northstar.test"), "Northstar stop fixture")
const asNoor = den.as(northstar.owner, northstar.orgId)

const feature = "adminComputerStop"
const stopPath = (id: string) => `/v1/org/computers/instances/${id}/stop`

type Status = "provisioning" | "healthy" | "failed" | "stopped"

// What the cloud runtime was asked to do, in order.
const runtimeCalls: string[] = []
const busy = new Set<string>()
let stopFails = false
const stubRuntime = {
  flushWorker: async (id: string) => { runtimeCalls.push(`flush ${id}`); return true },
  stopWorker: async (id: string) => {
    runtimeCalls.push(`stop ${id}`)
    if (stopFails) throw new Error("the provider did not answer")
    return { status: "stopped" as const }
  },
  resolveInstance: async (id: string) => ({ url: `https://${id}.runtime.test`, hostToken: "host-token" }),
  probeActivity: async (input: { instanceUrl: string }) => {
    const isBusy = [...busy].some((id) => input.instanceUrl.includes(id))
    return { verdict: isBusy ? "busy" as const : "idle" as const, reason: isBusy ? "busy_sessions" as const : "idle" as const, alive: true, busySessions: isBusy ? 1 : 0, waitingRequests: 0, connectedClients: 0 }
  },
}

async function complimentaryWeb(organizationId: string) {
  const granted = await den.asPlatformAdmin("PUT", `/v1/admin/organizations/${organizationId}/openwork-web-access`, { enabled: true, reason: "Fixture organization for the computer stop test" })
  assert.equal(granted.status, 200, summary(granted))
}

async function cloudComputerFor(as: ReturnType<typeof den.as>, organizationId: string, memberId: string): Promise<string> {
  const made = await as("POST", "/v1/org/computers", { memberIds: [memberId] })
  assert.equal(made.status, 200, summary(made))
  const [entry] = field(made.body, "results") as Array<{ computerId?: string }>
  assert.ok(entry?.computerId, summary(made))
  return entry.computerId
}

async function setStatus(id: string, status: Status) {
  await db.update(WorkerTable).set({ status }).where(eq(WorkerTable.id, normalizeDenTypeId("worker", id)))
}

async function statusOf(id: string): Promise<Status | undefined> {
  const [row] = await db.$primary.select({ status: WorkerTable.status }).from(WorkerTable).where(eq(WorkerTable.id, normalizeDenTypeId("worker", id)))
  return row?.status
}

setCloudComputersAvailableForTest(() => true)
setCloudComputerStopForTest(stubRuntime)
for (const organizationId of [orgId, northstar.orgId]) {
  assert.equal((await den.setFeature(organizationId, "adminComputerSetup", true)).status, 200)
  await complimentaryWeb(organizationId)
}
const samsComputer = await cloudComputerFor(asLee, orgId, sam.memberId)
const priyasComputer = await cloudComputerFor(asLee, orgId, priya.memberId)
const noorsComputer = await cloudComputerFor(asNoor, northstar.orgId, northstar.owner.memberId)
for (const id of [samsComputer, priyasComputer, noorsComputer]) await setStatus(id, "healthy")

test("the route does not exist until the feature is on", async () => {
  const off = await asLee("POST", stopPath(samsComputer))
  assert.deepEqual([off.status, field(off.body, "error"), field(off.body, "feature")], [404, "feature_disabled", feature], summary(off))
  assert.equal(field(off.body, "message"), "Stopping cloud computers is not turned on for this organization.")
  assert.equal(await statusOf(samsComputer), "healthy")
  assert.deepEqual(runtimeCalls, [])
  assert.equal((await den.setFeature(orgId, feature, true)).status, 200)
})

test("only someone with Disconnect team computers and a recent sign-in may stop a computer", async () => {
  const member = await asSam("POST", stopPath(samsComputer))
  assert.deepEqual([member.status, field(member.body, "error"), field(member.body, "requiredPermission")], [403, "forbidden", "computers.disconnect"], summary(member))

  // Kim is an admin who signed in three hours ago.
  await db.update(AuthSessionTable).set({ createdAt: new Date(Date.now() - 3 * 60 * 60_000) }).where(eq(AuthSessionTable.userId, normalizeDenTypeId("user", kim.userId)))
  const stale = await asKim("POST", stopPath(samsComputer))
  assert.deepEqual([stale.status, field(stale.body, "reason")], [403, "fresh_auth_required"], summary(stale))

  assert.equal(await statusOf(samsComputer), "healthy")
  assert.deepEqual(runtimeCalls, [])
})

test("a computer of another organization, a local instance or a made-up id is not found, and nothing is stopped", async () => {
  assert.equal((await den.setFeature(northstar.orgId, feature, true)).status, 200)

  const crossed = await asLee("POST", stopPath(noorsComputer))
  assert.deepEqual([crossed.status, field(crossed.body, "error")], [404, "not_found"], summary(crossed))
  const reverse = await asNoor("POST", stopPath(samsComputer))
  assert.deepEqual([reverse.status, field(reverse.body, "error")], [404, "not_found"], summary(reverse))

  const localInstance = createDenTypeId("worker")
  await db.insert(WorkerTable).values({ id: localInstance, org_id: normalizeDenTypeId("organization", orgId), created_by_user_id: normalizeDenTypeId("user", sam.userId), name: "Sam's desktop install", destination: "local", status: "healthy" })
  const local = await asLee("POST", stopPath(localInstance))
  assert.deepEqual([local.status, field(local.body, "error")], [404, "not_found"], summary(local))

  const unknown = await asLee("POST", stopPath(createDenTypeId("worker")))
  assert.equal(unknown.status, 404, summary(unknown))
  const malformed = await asLee("POST", stopPath("sam@acme.test"))
  assert.equal(malformed.status, 400, summary(malformed))

  assert.deepEqual([await statusOf(noorsComputer), await statusOf(samsComputer), await statusOf(localInstance)], ["healthy", "healthy", "healthy"])
  assert.deepEqual(runtimeCalls, [])
})

test("a computer that is starting, failed to start or is in the middle of work is refused and left as it was", async () => {
  await setStatus(priyasComputer, "provisioning")
  const starting = await asLee("POST", stopPath(priyasComputer))
  assert.deepEqual([starting.status, field(starting.body, "error")], [409, "computer_starting"], summary(starting))
  assert.equal(await statusOf(priyasComputer), "provisioning")

  await setStatus(priyasComputer, "failed")
  const failed = await asLee("POST", stopPath(priyasComputer))
  assert.deepEqual([failed.status, field(failed.body, "error")], [409, "computer_not_running"], summary(failed))
  assert.equal(await statusOf(priyasComputer), "failed")

  await setStatus(priyasComputer, "healthy")
  busy.add(priyasComputer)
  const working = await asLee("POST", stopPath(priyasComputer))
  assert.deepEqual([working.status, field(working.body, "error")], [409, "computer_busy"], summary(working))
  assert.equal(await statusOf(priyasComputer), "healthy")
  busy.clear()

  assert.deepEqual(runtimeCalls, [])
})

test("when the cloud runtime does not stop the computer, it stays running and the admin is told", async () => {
  stopFails = true
  const refused = await asLee("POST", stopPath(priyasComputer))
  assert.deepEqual([refused.status, field(refused.body, "error")], [502, "stop_failed"], summary(refused))
  assert.equal(await statusOf(priyasComputer), "healthy")
  stopFails = false
  runtimeCalls.length = 0

  setCloudComputerStopForTest(null)
  const noRuntime = await asLee("POST", stopPath(priyasComputer))
  assert.deepEqual([noRuntime.status, field(noRuntime.body, "error")], [404, "cloud_not_found"], summary(noRuntime))
  assert.equal(await statusOf(priyasComputer), "healthy")
  setCloudComputerStopForTest(stubRuntime)
})

test("an admin stops a member's running computer: files are saved first, and stopping it again changes nothing", async () => {
  const stopped = await asLee("POST", stopPath(samsComputer))
  assert.equal(stopped.status, 200, summary(stopped))
  assert.equal(field(stopped.body, "result"), "stopped")
  assert.deepEqual(field(stopped.body, "computer"), { id: samsComputer, name: field(field(stopped.body, "computer"), "name"), status: "stopped", ownerMemberId: sam.memberId })
  assert.equal(await statusOf(samsComputer), "stopped")
  assert.deepEqual(runtimeCalls, [`flush ${samsComputer}`, `stop ${samsComputer}`])

  const again = await asLee("POST", stopPath(samsComputer))
  assert.deepEqual([again.status, field(again.body, "result")], [200, "already_stopped"], summary(again))
  assert.deepEqual(runtimeCalls, [`flush ${samsComputer}`, `stop ${samsComputer}`])

  // Nobody else's computer was touched.
  assert.deepEqual([await statusOf(priyasComputer), await statusOf(noorsComputer)], ["healthy", "healthy"])

  const listed = await asLee("GET", "/v1/org/computers?instanceDestination=cloud")
  const instances = field(listed.body, "instances") as Array<{ id: string; status: string }>
  assert.equal(instances.find((instance) => instance.id === samsComputer)?.status, "stopped", summary(listed))
})

test("a computer an admin stopped starts again the way an idle one does", async () => {
  await wakeCloudWorker(normalizeDenTypeId("worker", samsComputer), {
    wakeWorker: async () => ({ provider: "stub", url: "https://sam.runtime.test", status: "healthy" }),
    materializeProviders: async () => ({ ok: true, status: "noop", fingerprint: "none", providers: 0, missingMemberCredentials: [] }),
  })
  assert.equal(await statusOf(samsComputer), "healthy")
})

test("the audit log records whose computer was stopped, and agents are not offered the action", async () => {
  const stored = await den.auditStorageText()
  assert.match(stored, /computer\.stop/)
  assert.ok(stored.includes(sam.memberId), "the owner of the stopped computer is on the record")

  const token = await den.mintMcpToken(lee, orgId)
  const found = await den.callMcpTool(token, "search_capabilities", { query: "stop a member's cloud computer", limit: 20 })
  const matches = field(found.body, "matches")
  const offered = (Array.isArray(matches) ? matches : []).filter((match) => String(match.path).startsWith("/v1/org/computers"))
  assert.ok(offered.every((match) => match.method === "GET"), found.raw)

  const [stillThere] = await db.$primary.select({ id: WorkerTable.id }).from(WorkerTable)
    .where(and(eq(WorkerTable.id, normalizeDenTypeId("worker", samsComputer)), eq(WorkerTable.destination, "cloud")))
  assert.ok(stillThere, "stopping never deletes the computer")
})
