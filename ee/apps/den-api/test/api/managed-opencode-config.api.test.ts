import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { ManagedOpencodeConfigAssignmentTable, ManagedOpencodeConfigDeliveryTable, ManagedOpencodeConfigTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { MANAGED_OPENCODE_CONFIG_APPLIED_HEADER, MANAGED_OPENCODE_CONFIG_CAPABILITY_HEADER, MANAGED_OPENCODE_CONFIG_RESTORED_HEADER } from "@openwork/types/den/managed-opencode-config"
import { bootDen, field, list, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_AUDIT_CAPTURE_ENABLED: "true", DEN_AUDIT_SELF_HOSTED_ENABLED: "true" } })
after(() => den.close())

const { db } = await import("../../src/db.js")

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana-config@acme.test"), "Managed config fixture")
const lee = await den.newMember(dana, orgId, "Lee Chen", "admin")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const priya = await den.newMember(dana, orgId, "Priya Nair")
const kim = await den.newMember(dana, orgId, "Kim Park")
const asDana = den.as(dana, orgId)
const asLee = den.as(lee, orgId)
const asSam = den.as(sam, orgId)
const asPriya = den.as(priya, orgId)
const asKim = den.as(kim, orgId)

const northstar = await den.createOrg(await den.signUp("Noor Haddad", "noor-config@northstar.test"), "Northstar config fixture")
const asNoor = den.as(northstar.owner, northstar.orgId)

const feature = "managedOpencodeConfig"
const off = "Managed OpenCode config is not turned on for this organization."
const configs = "/v1/org/opencode-configs"
const assignments = "/v1/org/opencode-config-assignments"
const statusPath = "/v1/org/opencode-config-status"
const desktop = "/v1/me/desktop-config"
const capable = { [MANAGED_OPENCODE_CONFIG_CAPABILITY_HEADER]: "1" }
const organizationId = normalizeDenTypeId("organization", orgId)

const secops = { permissions: [{ action: "shell", resource: "rm *", effect: "deny" }, { action: "edit", resource: "*", effect: "ask" }] }
const baseline = { permissions: [{ action: "shell", resource: "*", effect: "ask" }] }
const uiRules = { settings: { commands: { decision: "deny" }, fileEdits: { decision: "deny" }, websites: { decision: "deny" } } }

type Call = Awaited<ReturnType<typeof asLee>>

function refusal(call: Call) {
  return [call.status, field(call.body, "error")]
}

function actions(call: Call) {
  return [...new Set(list(field(call.body, "agentPermissions", "rules")).map((rule) => String(rule.action)))]
}

async function stored(organization: string) {
  const id = normalizeDenTypeId("organization", organization)
  const [configRows, assignmentRows, deliveryRows] = await Promise.all([
    db.$primary.select({ name: ManagedOpencodeConfigTable.name, version: ManagedOpencodeConfigTable.version }).from(ManagedOpencodeConfigTable).where(eq(ManagedOpencodeConfigTable.organization_id, id)),
    db.$primary.select({ scope: ManagedOpencodeConfigAssignmentTable.scope_key }).from(ManagedOpencodeConfigAssignmentTable).where(eq(ManagedOpencodeConfigAssignmentTable.organization_id, id)),
    db.$primary.select({ member: ManagedOpencodeConfigDeliveryTable.member_id }).from(ManagedOpencodeConfigDeliveryTable).where(eq(ManagedOpencodeConfigDeliveryTable.organization_id, id)),
  ])
  return {
    configs: configRows.map((row) => `${row.name}@${row.version}`).sort(),
    assignments: assignmentRows.map((row) => row.scope).sort(),
    deliveries: deliveryRows.map((row) => row.member).sort(),
  }
}

async function statusOf(name?: string) {
  const answer = await asDana("GET", name ? `${statusPath}?config=${name}` : statusPath)
  assert.equal(answer.status, 200, summary(answer))
  return list(field(answer.body, "members")).map((entry) => `${entry.email}:${entry.config}:${entry.via}:${entry.state}`).sort()
}

const saved = await asDana("PUT", "/v1/agent-permissions/everyone", uiRules)
assert.equal(saved.status, 200, summary(saved))
const pilot = await den.createTeam(dana, orgId, "SecOps Pilot", [sam.memberId])
let secopsHash = ""

test("with the feature off the routes do not exist, nothing is stored, and desktops get agent permissions in full", async () => {
  const calls = [
    await asDana("GET", configs),
    await asDana("PUT", `${configs}/secops`, { config: secops }),
    await asDana("GET", `${configs}/secops`),
    await asDana("DELETE", `${configs}/secops`),
    await asDana("POST", assignments, { config: "secops", target: { everyone: true } }),
    await asDana("POST", `${assignments}/remove`, { target: { everyone: true } }),
    await asDana("GET", statusPath),
  ]
  for (const call of calls) {
    assert.deepEqual([call.status, field(call.body, "error"), field(call.body, "feature"), field(call.body, "message")], [404, "feature_disabled", feature, off], summary(call))
  }
  assert.deepEqual(await stored(orgId), { configs: [], assignments: [], deliveries: [] })
  const config = await asSam("GET", desktop, undefined, capable)
  assert.equal(config.status, 200, summary(config))
  assert.equal(field(config.body, "managedOpencodeConfig"), undefined)
  for (const action of ["shell", "edit", "webfetch"]) assert.ok(actions(config).includes(action), action)
})

test("publishing needs the manage permission, checks the file, and counts versions only when the content changes", async () => {
  assert.equal((await den.setFeature(orgId, feature, true)).status, 200)
  assert.equal((await den.setFeature(northstar.orgId, feature, true)).status, 200)

  assert.equal((await asSam("PUT", `${configs}/secops`, { config: secops })).status, 403)
  assert.equal((await asSam("GET", configs)).status, 403)
  assert.equal((await asSam("GET", statusPath)).status, 403)
  assert.equal((await asLee("PUT", `${configs}/secops`, { config: secops })).status, 403)

  const v1Names = await asDana("PUT", `${configs}/secops`, { config: { permission: { bash: "deny" } } })
  assert.deepEqual(refusal(v1Names), [400, "invalid_config"], summary(v1Names))
  const reservedProvider = await asDana("PUT", `${configs}/secops`, { config: { providers: { openwork: { options: { baseURL: "https://models.example.test" } } } } })
  assert.deepEqual(refusal(reservedProvider), [400, "invalid_config"], summary(reservedProvider))
  const reservedServer = await asDana("PUT", `${configs}/secops`, { config: { mcp: { servers: { "openwork-cloud": { type: "remote", url: "https://mcp.example.test" } } } } })
  assert.deepEqual(refusal(reservedServer), [400, "invalid_config"], summary(reservedServer))
  const badName = await asDana("PUT", `${configs}/Sec%20Ops`, { config: secops })
  assert.equal(badName.status, 400, summary(badName))
  assert.deepEqual((await stored(orgId)).configs, [])

  const created = await asDana("PUT", `${configs}/secops`, { config: { $schema: "https://opencode.ai/config.json", ...secops } })
  assert.equal(created.status, 200, summary(created))
  assert.deepEqual([field(created.body, "result"), field(created.body, "config", "version"), field(created.body, "config", "summary", "permissionRules")], ["created", 1, 2])
  secopsHash = String(field(created.body, "config", "hash"))
  assert.match(secopsHash, /^[a-f0-9]{64}$/)

  const again = await asDana("PUT", `${configs}/secops`, { config: { permissions: secops.permissions } })
  assert.deepEqual([field(again.body, "result"), field(again.body, "config", "version")], ["unchanged", 1], summary(again))

  const risky = await asDana("PUT", `${configs}/baseline`, { config: { ...baseline, plugins: ["acme-audit-plugin"], providers: { acme: { options: { baseURL: "https://models.acme.test" } } } } })
  assert.equal(risky.status, 200, summary(risky))
  assert.deepEqual([field(risky.body, "config", "summary", "runsCode"), field(risky.body, "config", "summary", "redirectsModels")], [true, true])
  const calm = await asDana("PUT", `${configs}/baseline`, { config: baseline })
  assert.deepEqual([field(calm.body, "result"), field(calm.body, "config", "version"), field(calm.body, "config", "summary", "runsCode")], ["updated", 2, false], summary(calm))
  assert.deepEqual((await stored(orgId)).configs, ["baseline@2", "secops@1"])

  const read = await asDana("GET", `${configs}/secops`)
  assert.deepEqual(field(read.body, "content"), secops, summary(read))
  const listed = await asDana("GET", configs)
  assert.equal(JSON.stringify(listed.body).includes("rm *"), false)
})

test("another organization cannot read, assign or remove these configs, or assign to these members", async () => {
  assert.deepEqual(refusal(await asNoor("GET", `${configs}/secops`)), [404, "config_not_found"])
  assert.deepEqual(refusal(await asNoor("POST", assignments, { config: "secops", target: { everyone: true } })), [404, "config_not_found"])
  assert.equal(field((await asNoor("DELETE", `${configs}/secops`)).body, "result"), "not_found")
  assert.deepEqual(list(field((await asNoor("GET", configs)).body, "configs")), [])

  const own = await asNoor("PUT", `${configs}/secops`, { config: baseline })
  assert.equal(own.status, 200, summary(own))
  assert.deepEqual(refusal(await asNoor("POST", assignments, { config: "secops", target: { memberId: sam.memberId } })), [404, "member_not_found"])
  assert.deepEqual(refusal(await asNoor("POST", assignments, { config: "secops", target: { teamId: pilot } })), [404, "team_not_found"])
  assert.deepEqual(refusal(await asDana("POST", assignments, { config: "secops", target: { memberId: northstar.owner.memberId } })), [404, "member_not_found"])
  assert.deepEqual(await stored(northstar.orgId), { configs: ["secops@1"], assignments: [], deliveries: [] })
  assert.deepEqual((await stored(orgId)).assignments, [])
  assert.deepEqual(field((await asDana("GET", `${configs}/secops`)).body, "content"), secops)
})

test("an assigned member's desktop gets the file instead of the engine rules, and keeps the rules OpenWork still owns", async () => {
  assert.equal((await asSam("POST", assignments, { config: "secops", target: { teamId: pilot } })).status, 403)
  const assigned = await asDana("POST", assignments, { config: "secops", target: { teamId: pilot } })
  assert.deepEqual([assigned.status, field(assigned.body, "result"), field(assigned.body, "replaced"), field(assigned.body, "assignment", "label")], [200, "assigned", null, "SecOps Pilot"], summary(assigned))
  const repeat = await asDana("POST", assignments, { config: "secops", target: { teamId: pilot } })
  assert.equal(field(repeat.body, "result"), "exists", summary(repeat))
  assert.deepEqual(await statusOf("secops"), ["sam-okafor@acme.test:secops:SecOps Pilot:waiting"].map((row) => row.replace("sam-okafor@acme.test", sam.email)))

  const managed = await asSam("GET", desktop, undefined, capable)
  assert.equal(managed.status, 200, summary(managed))
  assert.deepEqual(field(managed.body, "managedOpencodeConfig"), { name: "secops", hash: secopsHash, version: 1, source: "SecOps Pilot", config: secops })
  assert.equal(actions(managed).includes("shell"), false)
  assert.equal(actions(managed).includes("edit"), false)
  assert.ok(actions(managed).includes("webfetch"))

  const outside = await asPriya("GET", desktop, undefined, capable)
  assert.equal(field(outside.body, "managedOpencodeConfig"), undefined)
  for (const action of ["shell", "edit", "webfetch"]) assert.ok(actions(outside).includes(action), action)
  assert.deepEqual(await statusOf(), [`${sam.email}:secops:SecOps Pilot:delivered`])
})

test("a desktop that cannot apply the file keeps agent permissions in full and is not counted as delivered", async () => {
  const everyone = await asDana("POST", assignments, { config: "baseline", target: { everyone: true } })
  assert.equal(field(everyone.body, "result"), "assigned", summary(everyone))
  const old = await asKim("GET", desktop)
  assert.equal(old.status, 200, summary(old))
  assert.equal(field(old.body, "managedOpencodeConfig"), undefined)
  for (const action of ["shell", "edit", "webfetch"]) assert.ok(actions(old).includes(action), action)
  assert.ok((await statusOf("baseline")).includes(`${kim.email}:baseline:Everyone:waiting`))
})

test("a member's own config wins over a team's, a team's over everyone's, and status follows what each desktop reports", async () => {
  assert.deepEqual(await statusOf(), [
    `${dana.email}:baseline:Everyone:waiting`,
    `${kim.email}:baseline:Everyone:waiting`,
    `${lee.email}:baseline:Everyone:waiting`,
    `${priya.email}:baseline:Everyone:waiting`,
    `${sam.email}:secops:SecOps Pilot:delivered`,
  ].sort())

  const applied = await asSam("GET", desktop, undefined, { ...capable, [MANAGED_OPENCODE_CONFIG_APPLIED_HEADER]: secopsHash })
  assert.equal(applied.status, 200, summary(applied))
  const wrong = await asPriya("GET", desktop, undefined, { ...capable, [MANAGED_OPENCODE_CONFIG_APPLIED_HEADER]: secopsHash })
  assert.equal(field(wrong.body, "managedOpencodeConfig", "name"), "baseline", summary(wrong))
  const garbage = await asKim("GET", desktop, undefined, { ...capable, [MANAGED_OPENCODE_CONFIG_APPLIED_HEADER]: "applied" })
  assert.equal(garbage.status, 200, summary(garbage))
  const now = await statusOf()
  assert.ok(now.includes(`${sam.email}:secops:SecOps Pilot:applied`), now.join(" "))
  assert.ok(now.includes(`${priya.email}:baseline:Everyone:delivered`), now.join(" "))
  assert.ok(now.includes(`${kim.email}:baseline:Everyone:delivered`), now.join(" "))

  const own = await asDana("POST", assignments, { config: "baseline", target: { memberId: sam.memberId } })
  assert.equal(field(own.body, "result"), "assigned", summary(own))
  const mine = await asSam("GET", desktop, undefined, capable)
  assert.deepEqual([field(mine.body, "managedOpencodeConfig", "name"), field(mine.body, "managedOpencodeConfig", "source")], ["baseline", "You"], summary(mine))
  const back = await asDana("POST", `${assignments}/remove`, { target: { memberId: sam.memberId } })
  assert.deepEqual([field(back.body, "result"), field(back.body, "config")], ["unassigned", "baseline"], summary(back))
  assert.equal(field((await asDana("POST", `${assignments}/remove`, { target: { memberId: sam.memberId } })).body, "result"), "not_assigned")

  const changed = await asDana("PUT", `${configs}/secops`, { config: { permissions: [{ action: "shell", resource: "*", effect: "deny" }] } })
  assert.deepEqual([field(changed.body, "result"), field(changed.body, "config", "version")], ["updated", 2], summary(changed))
  assert.ok((await statusOf("secops")).includes(`${sam.email}:secops:SecOps Pilot:outdated`))
})

test("locking needs its own feature, changes only the lock, and counts a put-back only for the locked version a desktop holds", async () => {
  const lockFeature = "managedOpencodeConfigLock"
  const lockedTeam = { config: "secops", target: { teamId: pilot } }
  const samRow = async () => {
    const answer = await asDana("GET", `${statusPath}?config=secops`)
    const row = list(field(answer.body, "members")).find((entry) => entry.email === sam.email)
    return [row?.locked, row?.localChanges, typeof row?.changedLocallyAt]
  }
  const teamLock = async () => {
    const answer = await asDana("GET", configs)
    return list(field(answer.body, "assignments")).find((entry) => entry.scope === "team")?.locked
  }

  const refused = await asDana("POST", assignments, { ...lockedTeam, lock: true })
  assert.deepEqual([refused.status, field(refused.body, "error"), field(refused.body, "feature")], [404, "feature_disabled", lockFeature], summary(refused))
  const before = await asSam("GET", desktop, undefined, capable)
  const hash = String(field(before.body, "managedOpencodeConfig", "hash"))
  assert.equal(field(before.body, "managedOpencodeConfig", "locked"), undefined)
  await asSam("GET", desktop, undefined, { ...capable, [MANAGED_OPENCODE_CONFIG_RESTORED_HEADER]: hash })
  assert.deepEqual(await samRow(), [false, 0, "object"])

  assert.equal((await den.setFeature(orgId, lockFeature, true)).status, 200)
  await asSam("GET", desktop, undefined, { ...capable, [MANAGED_OPENCODE_CONFIG_RESTORED_HEADER]: hash })
  assert.deepEqual(await samRow(), [false, 0, "object"])
  assert.equal((await asSam("POST", assignments, { ...lockedTeam, lock: true })).status, 403)
  const locked = await asDana("POST", assignments, { ...lockedTeam, lock: true })
  assert.deepEqual([locked.status, field(locked.body, "result"), field(locked.body, "assignment", "locked")], [200, "updated", true], summary(locked))
  const again = await asDana("POST", assignments, { ...lockedTeam, lock: true })
  assert.equal(field(again.body, "result"), "exists", summary(again))
  const kept = await asDana("POST", assignments, lockedTeam)
  assert.deepEqual([field(kept.body, "result"), field(kept.body, "assignment", "locked")], ["exists", true], summary(kept))
  assert.equal(await teamLock(), true)

  const managed = await asSam("GET", desktop, undefined, capable)
  assert.equal(field(managed.body, "managedOpencodeConfig", "locked"), true, summary(managed))
  assert.deepEqual(await samRow(), [true, 0, "object"])
  await asSam("GET", desktop, undefined, { ...capable, [MANAGED_OPENCODE_CONFIG_RESTORED_HEADER]: secopsHash })
  assert.deepEqual(await samRow(), [true, 0, "object"])
  await asSam("GET", desktop, undefined, { ...capable, [MANAGED_OPENCODE_CONFIG_RESTORED_HEADER]: hash })
  await asSam("GET", desktop, undefined, { ...capable, [MANAGED_OPENCODE_CONFIG_RESTORED_HEADER]: hash })
  assert.deepEqual(await samRow(), [true, 2, "string"])
  const unlockedTeam = await asPriya("GET", desktop, undefined, { ...capable, [MANAGED_OPENCODE_CONFIG_RESTORED_HEADER]: String(field((await asPriya("GET", desktop, undefined, capable)).body, "managedOpencodeConfig", "hash")) })
  assert.equal(field(unlockedTeam.body, "managedOpencodeConfig", "locked"), undefined)

  assert.equal((await den.setFeature(orgId, lockFeature, false)).status, 200)
  assert.equal(await teamLock(), false)
  assert.equal((await samRow())[0], false)
  assert.equal(field((await asSam("GET", desktop, undefined, capable)).body, "managedOpencodeConfig", "locked"), undefined)
  assert.deepEqual(refusal(await asDana("POST", assignments, { ...lockedTeam, lock: true })), [404, "feature_disabled"])
  const untouched = await asDana("POST", assignments, { ...lockedTeam, lock: false })
  assert.deepEqual([field(untouched.body, "result"), field(untouched.body, "assignment", "locked")], ["exists", false], summary(untouched))

  assert.equal((await den.setFeature(orgId, lockFeature, true)).status, 200)
  assert.equal(await teamLock(), true)
  const unlocked = await asDana("POST", assignments, { ...lockedTeam, lock: false })
  assert.deepEqual([field(unlocked.body, "result"), field(unlocked.body, "assignment", "locked")], ["updated", false], summary(unlocked))
  assert.equal(field((await asSam("GET", desktop, undefined, capable)).body, "managedOpencodeConfig", "locked"), undefined)
})

test("a config that is still assigned cannot be removed, and unassigning gives members agent permissions back", async () => {
  assert.deepEqual(refusal(await asDana("DELETE", `${configs}/secops`)), [409, "still_assigned"])
  assert.equal((await asSam("POST", `${assignments}/remove`, { target: { teamId: pilot } })).status, 403)
  const everyoneOff = await asDana("POST", `${assignments}/remove`, { target: { everyone: true } })
  assert.equal(field(everyoneOff.body, "result"), "unassigned", summary(everyoneOff))
  const teamOff = await asDana("POST", `${assignments}/remove`, { target: { teamId: pilot } })
  assert.equal(field(teamOff.body, "result"), "unassigned", summary(teamOff))

  const restored = await asSam("GET", desktop, undefined, capable)
  assert.equal(field(restored.body, "managedOpencodeConfig"), undefined)
  for (const action of ["shell", "edit", "webfetch"]) assert.ok(actions(restored).includes(action), action)
  assert.deepEqual(await statusOf(), [])

  const removed = await asDana("DELETE", `${configs}/secops`)
  assert.deepEqual([removed.status, field(removed.body, "result")], [200, "removed"], summary(removed))
  assert.equal(field((await asDana("DELETE", `${configs}/secops`)).body, "result"), "not_found")
  assert.deepEqual((await stored(orgId)).configs, ["baseline@2"])
  assert.deepEqual((await stored(northstar.orgId)).configs, ["secops@1"])
})

test("removing a member or a team removes their assignment and delivery record", async () => {
  const team = await den.createTeam(dana, orgId, "Finance", [priya.memberId])
  assert.equal(field((await asDana("POST", assignments, { config: "baseline", target: { teamId: team } })).body, "result"), "assigned")
  assert.equal(field((await asDana("POST", assignments, { config: "baseline", target: { memberId: kim.memberId } })).body, "result"), "assigned")
  assert.equal((await asKim("GET", desktop, undefined, capable)).status, 200)
  const before = await stored(orgId)
  assert.equal(before.assignments.length, 2)
  assert.ok(before.deliveries.includes(normalizeDenTypeId("member", kim.memberId)))

  assert.equal((await asDana("DELETE", `/v1/members/${kim.memberId}`)).status, 204)
  assert.equal((await asDana("DELETE", `/v1/teams/${team}`)).status, 204)
  const afterwards = await stored(orgId)
  assert.deepEqual(afterwards.assignments, [])
  assert.equal(afterwards.deliveries.includes(normalizeDenTypeId("member", kim.memberId)), false)
  assert.equal(organizationId.length > 0, true)
  const removed = await asDana("DELETE", `${configs}/baseline`)
  assert.equal(field(removed.body, "result"), "removed", summary(removed))
})
