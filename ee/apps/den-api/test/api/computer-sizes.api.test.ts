import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { MemberTable, WorkerTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_AUDIT_CAPTURE_ENABLED: "true", DEN_AUDIT_SELF_HOSTED_ENABLED: "true" } })
after(() => den.close())

const { db } = await import("../../src/db.js")
const { setCloudComputersAvailableForTest, setCloudComputerProvisionerForTest } = await import("../../src/organization-computer-setup.js")
const { setCloudComputerSizeMachinesForTest } = await import("../../src/workers/cloud-runtime.js")
const { wakeCloudWorker } = await import("../../src/workers/cloud-lifecycle.js")

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana-sizes@acme.test"), "Computer sizes fixture")
const lee = await den.newMember(dana, orgId, "Lee Chen", "admin")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const priya = await den.newMember(dana, orgId, "Priya Nair")
const kim = await den.newMember(dana, orgId, "Kim Park")
const asLee = den.as(lee, orgId)
const asSam = den.as(sam, orgId)

const northstar = await den.createOrg(await den.signUp("Noor Haddad", "noor-sizes@northstar.test"), "Northstar sizes fixture")
const asNoor = den.as(northstar.owner, northstar.orgId)

const feature = "computerSizes"
const off = "Computer sizes are not turned on for this organization."

// What this deployment has set up: small by cpu, memory and disk, large by a prepared image, and no medium.
const machines = {
  small: { resources: { cpu: 1, memoryGb: 2, diskGb: 4 } },
  large: { image: { id: "acme-large-image", version: "acme-large-v1" } },
}

type Machine = { image?: { id: string; version: string }; resources?: { cpu: number; memoryGb: number; diskGb: number } }
// Every request the stub provisioner received, in order.
const provisioned: Array<{ workerId: string; machine?: Machine }> = []

async function complimentaryWeb(organizationId: string) {
  const granted = await den.asPlatformAdmin("PUT", `/v1/admin/organizations/${organizationId}/openwork-web-access`, { enabled: true, reason: "Fixture organization for the computer sizes test" })
  assert.equal(granted.status, 200, summary(granted))
}

async function cloudComputerOf(organizationId: string, userId: string) {
  const [row] = await db.$primary.select({ id: WorkerTable.id, size: WorkerTable.size, status: WorkerTable.status }).from(WorkerTable).where(and(
    eq(WorkerTable.org_id, normalizeDenTypeId("organization", organizationId)),
    eq(WorkerTable.created_by_user_id, normalizeDenTypeId("user", userId)),
    eq(WorkerTable.destination, "cloud"),
  ))
  return row ?? null
}

async function provisionedFor(computerId: string) {
  const id = normalizeDenTypeId("worker", computerId)
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const found = provisioned.find((entry) => entry.workerId === id)
    if (found) return found
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.fail(`the provisioner was never asked for ${computerId}`)
}

type SetupEntry = { memberId: string; result: string; computerId?: string; size?: string | null }
function results(response: { body: unknown }) {
  return field(response.body, "results") as SetupEntry[]
}

setCloudComputersAvailableForTest(() => true)
setCloudComputerProvisionerForTest(async (input) => {
  provisioned.push({ workerId: input.workerId, ...(input.machine ? { machine: input.machine } : {}) })
  return { provider: "stub", url: `https://${input.workerId}.runtime.test`, status: "provisioning" }
})
for (const organizationId of [orgId, northstar.orgId]) {
  assert.equal((await den.setFeature(organizationId, "adminComputerSetup", true)).status, 200)
  await complimentaryWeb(organizationId)
}

test("with the feature off, sizes do not exist and setting up a computer answers exactly as before", async () => {
  setCloudComputerSizeMachinesForTest(machines)

  const list = await asLee("GET", "/v1/org/computers/sizes")
  assert.deepEqual([list.status, field(list.body, "error"), field(list.body, "feature"), field(list.body, "message")], [404, "feature_disabled", feature, off], summary(list))

  const sized = await asLee("POST", "/v1/org/computers", { memberIds: [priya.memberId], size: "large" })
  assert.deepEqual([sized.status, field(sized.body, "error"), field(sized.body, "feature"), field(sized.body, "message")], [404, "feature_disabled", feature, off], summary(sized))
  assert.equal(await cloudComputerOf(orgId, priya.userId), null, "a refused request creates nothing")
  assert.deepEqual(provisioned, [])

  const plain = await asLee("POST", "/v1/org/computers", { memberIds: [sam.memberId] })
  assert.equal(plain.status, 200, summary(plain))
  const [entry] = results(plain)
  assert.deepEqual(Object.keys(entry ?? {}).sort(), ["computerId", "email", "memberId", "name", "result", "status"])
  assert.equal(entry?.result, "created")
  const received = await provisionedFor(entry?.computerId ?? "")
  assert.equal("machine" in received, false, "a computer with no size is created on the deployment default")
  assert.equal((await cloudComputerOf(orgId, sam.userId))?.size, null)

  const listed = await asLee("GET", "/v1/org/computers?instanceDestination=cloud")
  const [instance] = field(listed.body, "instances") as Array<Record<string, unknown>>
  assert.equal("size" in (instance ?? {}), false, summary(listed))
  const detail = await asLee("GET", `/v1/org/computers/instances/${entry?.computerId}`)
  assert.equal("size" in (field(detail.body, "instance") as Record<string, unknown>), false, summary(detail))

  assert.equal((await den.setFeature(orgId, feature, true)).status, 200)
})

test("a member without the admin permissions cannot read sizes or choose one", async () => {
  const list = await asSam("GET", "/v1/org/computers/sizes")
  assert.deepEqual([list.status, field(list.body, "error"), field(list.body, "requiredPermission")], [403, "forbidden", "computers.view"], summary(list))

  const sized = await asSam("POST", "/v1/org/computers", { memberIds: [priya.memberId], size: "small" })
  assert.deepEqual([sized.status, field(sized.body, "error"), field(sized.body, "requiredPermission")], [403, "forbidden", "computers.create"], summary(sized))
  assert.equal(await cloudComputerOf(orgId, priya.userId), null)
})

test("the size list says which sizes this deployment has set up", async () => {
  setCloudComputerSizeMachinesForTest(null)
  const none = await asLee("GET", "/v1/org/computers/sizes")
  assert.equal(none.status, 200, summary(none))
  assert.deepEqual(field(none.body, "sizes"), [
    { size: "small", available: false, cpu: null, memoryGb: null, diskGb: null },
    { size: "medium", available: false, cpu: null, memoryGb: null, diskGb: null },
    { size: "large", available: false, cpu: null, memoryGb: null, diskGb: null },
  ])

  setCloudComputerSizeMachinesForTest(machines)
  const some = await asLee("GET", "/v1/org/computers/sizes")
  assert.deepEqual(field(some.body, "sizes"), [
    { size: "small", available: true, cpu: 1, memoryGb: 2, diskGb: 4 },
    { size: "medium", available: false, cpu: null, memoryGb: null, diskGb: null },
    { size: "large", available: true, cpu: null, memoryGb: null, diskGb: null },
  ])
})

test("a size the deployment has not set up is refused and nothing is created", async () => {
  const before = provisioned.length
  const refused = await asLee("POST", "/v1/org/computers", { memberIds: [priya.memberId, kim.memberId], size: "medium" })
  assert.deepEqual([refused.status, field(refused.body, "error")], [409, "size_unavailable"], summary(refused))
  assert.match(String(field(refused.body, "message")), /medium/)
  assert.equal(await cloudComputerOf(orgId, priya.userId), null)
  assert.equal(await cloudComputerOf(orgId, kim.userId), null)

  const unknown = await asLee("POST", "/v1/org/computers", { memberIds: [priya.memberId], size: "huge" })
  assert.equal(unknown.status, 400, summary(unknown))
  assert.equal(await cloudComputerOf(orgId, priya.userId), null)
  assert.equal(provisioned.length, before, "the provisioner was not asked for anything")
})

test("an admin creates computers of a chosen size and the provisioner is asked for exactly that size", async () => {
  const large = await asLee("POST", "/v1/org/computers", { memberIds: [priya.memberId], size: "large" })
  assert.equal(large.status, 200, summary(large))
  const [priyas] = results(large)
  assert.deepEqual([priyas?.result, priyas?.size], ["created", "large"], summary(large))
  assert.deepEqual((await provisionedFor(priyas?.computerId ?? "")).machine, machines.large)
  assert.equal((await cloudComputerOf(orgId, priya.userId))?.size, "large")

  const small = await asLee("POST", "/v1/org/computers", { memberIds: [kim.memberId], size: "small" })
  const [kims] = results(small)
  assert.deepEqual([kims?.result, kims?.size], ["created", "small"], summary(small))
  assert.deepEqual((await provisionedFor(kims?.computerId ?? "")).machine, machines.small)

  const plain = await asLee("POST", "/v1/org/computers", { memberIds: [lee.memberId] })
  const [lees] = results(plain)
  assert.deepEqual([lees?.result, lees?.size], ["created", null], summary(plain))
  assert.equal("machine" in await provisionedFor(lees?.computerId ?? ""), false)
  assert.equal((await cloudComputerOf(orgId, lee.userId))?.size, null)
})

test("a computer that already exists keeps its size and is reported with it", async () => {
  const before = provisioned.length
  const again = await asLee("POST", "/v1/org/computers", { memberIds: [sam.memberId, priya.memberId], size: "small" })
  assert.equal(again.status, 200, summary(again))
  assert.deepEqual(results(again).map((entry) => [entry.memberId, entry.result, entry.size]), [
    [sam.memberId, "exists", null],
    [priya.memberId, "exists", "large"],
  ])
  assert.equal((await cloudComputerOf(orgId, sam.userId))?.size, null)
  assert.equal((await cloudComputerOf(orgId, priya.userId))?.size, "large")
  assert.equal(provisioned.length, before, "nothing was provisioned again")
})

test("another organization's member is not found, and that organization is untouched", async () => {
  const crossed = await asLee("POST", "/v1/org/computers", { memberIds: [northstar.owner.memberId], size: "large" })
  assert.equal(crossed.status, 200, summary(crossed))
  assert.deepEqual(results(crossed), [{ memberId: northstar.owner.memberId, result: "not_found" }])
  assert.equal(await cloudComputerOf(northstar.orgId, northstar.owner.userId), null)
  assert.equal(await cloudComputerOf(orgId, northstar.owner.userId), null)

  const theirs = await asNoor("GET", "/v1/org/computers/sizes")
  assert.deepEqual([theirs.status, field(theirs.body, "error")], [404, "feature_disabled"], summary(theirs))
  const sized = await asNoor("POST", "/v1/org/computers", { memberIds: [northstar.owner.memberId], size: "large" })
  assert.deepEqual([sized.status, field(sized.body, "error")], [404, "feature_disabled"], summary(sized))
  assert.equal(await cloudComputerOf(northstar.orgId, northstar.owner.userId), null)
})

test("the computer list and a computer's detail show its size", async () => {
  const priyas = await cloudComputerOf(orgId, priya.userId)
  const sams = await cloudComputerOf(orgId, sam.userId)
  const listed = await asLee("GET", "/v1/org/computers?instanceDestination=cloud")
  assert.equal(listed.status, 200, summary(listed))
  const instances = field(listed.body, "instances") as Array<{ id: string; size?: string | null }>
  assert.equal(instances.find((instance) => instance.id === priyas?.id)?.size, "large", summary(listed))
  assert.equal(instances.find((instance) => instance.id === sams?.id)?.size, null, summary(listed))

  const detail = await asLee("GET", `/v1/org/computers/instances/${priyas?.id}`)
  assert.equal(field(field(detail.body, "instance"), "size"), "large", summary(detail))
})

test("a stopped computer wakes on its own size, and fails rather than waking on another one", async () => {
  const priyas = await cloudComputerOf(orgId, priya.userId)
  assert.ok(priyas)
  const woken: Array<{ machine?: Machine }> = []
  const wake = {
    wakeWorker: async (input: { machine?: Machine }) => {
      woken.push(input.machine ? { machine: input.machine } : {})
      return { provider: "stub", url: "https://priya.runtime.test", status: "healthy" as const }
    },
    materializeProviders: async () => ({ ok: true as const, status: "noop" as const, fingerprint: "none", providers: 0, missingMemberCredentials: [] }),
  }

  await db.update(WorkerTable).set({ status: "stopped" }).where(eq(WorkerTable.id, priyas.id))
  await wakeCloudWorker(priyas.id, wake)
  assert.deepEqual(woken, [{ machine: machines.large }])
  assert.equal((await cloudComputerOf(orgId, priya.userId))?.status, "healthy")

  // The deployment no longer has a large size.
  setCloudComputerSizeMachinesForTest({ small: machines.small })
  await db.update(WorkerTable).set({ status: "stopped" }).where(eq(WorkerTable.id, priyas.id))
  await wakeCloudWorker(priyas.id, wake)
  assert.equal(woken.length, 1, "the computer was not started on a different size")
  assert.equal((await cloudComputerOf(orgId, priya.userId))?.status, "failed")
  setCloudComputerSizeMachinesForTest(machines)
})

test("choosing a size never turns on OpenWork Web for a member who lacks it", async () => {
  const noor = await den.newMember(dana, orgId, "Noor Haddad")
  await db.update(MemberTable).set({ openworkWeb: false }).where(eq(MemberTable.id, normalizeDenTypeId("member", noor.memberId)))
  const skipped = await asLee("POST", "/v1/org/computers", { memberIds: [noor.memberId], size: "small" })
  assert.equal(skipped.status, 200, summary(skipped))
  assert.deepEqual(results(skipped).map((entry) => [entry.result, "size" in entry]), [["skipped", false]])
  assert.equal(await cloudComputerOf(orgId, noor.userId), null)
})
