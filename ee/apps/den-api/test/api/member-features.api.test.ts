import assert from "node:assert/strict"
import { after, test } from "node:test"
import { FEATURE_KEYS, featureGraduatedOn } from "@openwork/features"
import { and, eq, inArray } from "@openwork-ee/den-db/drizzle"
import { FeatureRolloutTable, MemberFeatureTable, OrganizationFeatureTable, PlatformAuditEventTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, summary, text } from "./harness.js"

const retiredCloudFeatures = [
  "adminComputerSetup", "agentSlackDm", "browserToolApprovals", "clientAccessControls",
  "computerGrants", "durableDesktopAnalytics", "gatewayIpNotifications", "toolActivityHistory",
  "artifactStorage", "landingAdConsent", "landingDownloadLinkEmail", "mcpLibrary",
  "onboardingEmails", "poppyDiscovery", "toolPermissions", "usageAlertEmails",
]
const oldLocks = Object.fromEntries(retiredCloudFeatures.map((key) => [
  `DEN_FEATURE_${key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase()}`, "false",
]))
const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", ...oldLocks } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const org = await den.createOrg(await den.signUp("Feature Owner"), "Member feature workspace")
const target = await den.newMember(org.owner, org.orgId, "Selected Member")
const peer = await den.newMember(org.owner, org.orgId, "Unchanged Member")
const other = await den.createOrg(target, "Other feature workspace")
assert.equal((await den.setFeature(org.orgId, "browserDemonstrations", false)).status, 200)
const signedIn = await den.signIn(`platform-admin+${den.stamp}@example.test`)
const adminToken = text(field(signedIn.body, "token"), "platform admin session")
const path = (organizationId = org.orgId, memberId = target.memberId) => `/v1/admin/organizations/${organizationId}/members/${memberId}/capabilities`
const change = (value: boolean | null) => den.request(adminToken, "PUT", path(), { body: { capabilities: { browserDemonstrations: value } } })
const feature = async (token: string, orgId = org.orgId) => {
  const result = await den.request(token, "GET", "/v1/org", { orgId })
  assert.equal(result.status, 200, summary(result))
  return field(result.body, "features", "browserDemonstrations")
}

test("published clients still receive fixed values for graduated features", async () => {
  const signedOut = await den.request(null, "GET", "/v1/features")
  const signedIn = await den.request(target.token, "GET", "/v1/org", { orgId: org.orgId })
  const admin = await den.request(adminToken, "GET", path())
  for (const result of [signedOut, signedIn, admin]) assert.equal(result.status, 200, summary(result))
  for (const key of ["chatRunCommands", "chatTableExpand", "sessionMultiSelect", "followUpSuggestions", "sideChatPanel", "sandboxTools"]) {
    assert.equal(field(signedOut.body, "features", key), true, key)
    assert.equal(field(signedIn.body, "features", key), true, key)
    assert.equal(field(admin.body, "featureStates", key), undefined, key)
  }
})

test("cloud-only graduated features stay on for old clients but cannot be configured", async () => {
  const signedOut = await den.request(null, "GET", "/v1/features")
  const signedIn = await den.request(target.token, "GET", "/v1/org", { orgId: org.orgId })
  const admin = await den.request(adminToken, "GET", path())
  for (const result of [signedOut, signedIn, admin]) assert.equal(result.status, 200, summary(result))
  for (const key of retiredCloudFeatures) {
    assert.equal(field(signedOut.body, "features", key), true, key)
    assert.equal(field(signedIn.body, "features", key), true, key)
    assert.equal(field(admin.body, "featureStates", key), undefined, key)
    const update = await den.request(adminToken, "PUT", `/v1/admin/features/${key}`, { body: { killed: true } })
    assert.equal(update.status, 400, summary(update))
    assert.equal(field(update.body, "message"), "Unknown feature.", key)
  }
})

test("retired administrator recovery inputs and historical rows do not enable recovery", async () => {
  const key = "administratorRecovery"
  const organizationId = normalizeDenTypeId("organization", org.orgId)
  const memberId = normalizeDenTypeId("member", target.memberId)
  await db.insert(FeatureRolloutTable).values({ feature_key: key, enabled: true })
  await db.insert(OrganizationFeatureTable).values({ organization_id: organizationId, feature_key: key, enabled: true, source: "platform" })
  await db.insert(MemberFeatureTable).values({ member_id: memberId, feature_key: key, enabled: true })

  const readRows = () => Promise.all([
    db.$primary.select().from(FeatureRolloutTable).where(eq(FeatureRolloutTable.feature_key, key)),
    db.$primary.select().from(OrganizationFeatureTable).where(and(
      eq(OrganizationFeatureTable.organization_id, organizationId), eq(OrganizationFeatureTable.feature_key, key),
    )),
    db.$primary.select().from(MemberFeatureTable).where(and(
      eq(MemberFeatureTable.member_id, memberId), eq(MemberFeatureTable.feature_key, key),
    )),
  ])
  const before = await readRows()
  assert.deepEqual(before.map(([row]) => row?.enabled), [true, true, true])
  for (const enabled of [false, true]) {
    const oldInput = await den.setFeature(org.orgId, key, enabled)
    assert.equal(oldInput.status, 200, summary(oldInput))
    assert.equal(field(oldInput.body, "capabilities", key), undefined)
    assert.equal(field(oldInput.body, "featureStates", key), undefined)
    assert.deepEqual(await readRows(), before)
  }

  const signedOut = await den.request(null, "GET", "/v1/features")
  const signedIn = await den.request(target.token, "GET", "/v1/org", { orgId: org.orgId })
  const memberState = await den.request(adminToken, "GET", path())
  for (const result of [signedOut, signedIn, memberState]) assert.equal(result.status, 200, summary(result))
  for (const result of [signedOut, signedIn]) assert.equal(field(result.body, "features", key), undefined)
  assert.equal(field(memberState.body, "featureStates", key), undefined)
  assert.deepEqual(await readRows(), before)
})

test("Cloud graduations stay on without deployment, organization or member controls", async () => {
  const catalog = await den.request(adminToken, "GET", "/v1/admin/features")
  const items = field(catalog.body, "features")
  assert.ok(Array.isArray(items), summary(catalog))
  const publicState = await den.request(null, "GET", "/v1/features")
  const memberState = await den.request(target.token, "GET", "/v1/org", { orgId: org.orgId })
  for (const key of FEATURE_KEYS.filter((key) => featureGraduatedOn(key, "cloud"))) {
    assert.equal(items.some((item) => field(item, "key") === key), false)
    assert.equal(field(publicState.body, "features", key), true)
    assert.equal(field(memberState.body, "features", key), true)
    assert.equal((await den.request(adminToken, "PUT", `/v1/admin/features/${key}`, { body: { killed: true } })).status, 400)
    assert.equal((await den.setFeature(org.orgId, key, false)).status, 400)
    assert.equal((await den.request(adminToken, "PUT", path(), { body: { capabilities: { [key]: false } } })).status, 400)
  }
})

test("public feature and version polls write no audit rows, while other public reads still do", async () => {
  const audited = async () => {
    const rows = await db.$primary.select({ route: PlatformAuditEventTable.route }).from(PlatformAuditEventTable)
      .where(inArray(PlatformAuditEventTable.route, ["/v1/features", "/v1/app-version", "/v1/auth/bootstrap/status"]))
    return {
      features: rows.filter((row) => row.route === "/v1/features").length,
      versions: rows.filter((row) => row.route === "/v1/app-version").length,
      bootstrap: rows.filter((row) => row.route === "/v1/auth/bootstrap/status").length,
    }
  }
  const before = await audited()
  for (let poll = 0; poll < 3; poll++) {
    assert.equal((await den.request(null, "GET", "/v1/features")).status, 200)
    assert.equal((await den.request(null, "GET", "/v1/app-version")).status, 200)
  }
  assert.equal((await den.request(null, "GET", "/v1/auth/bootstrap/status")).status, 200)
  const afterReads = await audited()
  assert.equal(afterReads.features, 0)
  assert.equal(afterReads.versions, 0)
  assert.equal(afterReads.bootstrap, before.bootstrap + 1)
})

test("only a platform administrator can read or change a member's features", async () => {
  for (const token of [null, org.owner.token, target.token]) {
    const expected = token ? 403 : 401
    for (const method of ["GET", "PUT"] as const) {
      const result = await den.request(token, method, path(), { body: method === "PUT" ? { capabilities: { browserDemonstrations: true } } : undefined })
      assert.equal(result.status, expected, summary(result))
    }
  }
})

test("one member's override persists, stays within their organization, and resets to inheritance", async () => {
  assert.equal((await den.setFeature(org.orgId, "browserDemonstrations", false)).status, 200)
  assert.equal((await den.setFeature(other.orgId, "browserDemonstrations", false)).status, 200)
  assert.equal(await feature(target.token), false)
  const saved = await change(true)
  assert.equal(saved.status, 200, summary(saved))
  assert.equal(field(saved.body, "featureStates", "browserDemonstrations", "source"), "member")
  assert.equal(await feature(target.token), true)
  const runner = await den.as(target, org.orgId)("POST", "/v1/session-runners/token", {
    runnerId: "member-pilot-runner", protocolVersion: 1, supportedExecutionTargets: ["desktop"], capabilities: [],
    appVersion: "0.0.0-test", platform: "darwin", concurrency: 1,
  })
  assert.equal(runner.status, 200, summary(runner))
  const runnerToken = text(field(runner.body, "token"), "runner token")
  const work = await den.request(runnerToken, "GET", "/v1/session-runners/work")
  assert.equal(work.status, 200, summary(work))
  assert.deepEqual(field(work.body, "enginePolicy"), { upgrade: true })
  assert.equal(await feature(peer.token), false)
  assert.equal(await feature(target.token, other.orgId), false)
  const read = await den.request(adminToken, "GET", path())
  assert.equal(field(read.body, "featureStates", "browserDemonstrations", "override"), true)
  const reset = await change(null)
  assert.equal(reset.status, 200, summary(reset))
  assert.equal(field(reset.body, "featureStates", "browserDemonstrations", "override"), null)
  assert.equal(await feature(target.token), false)
  assert.equal((await den.setFeature(org.orgId, "browserDemonstrations", true)).status, 200)
  assert.equal((await change(false)).status, 200)
  assert.equal(await feature(target.token), false)
  assert.equal(await feature(peer.token), true)
  assert.equal((await change(null)).status, 200)
  assert.equal(await feature(target.token), true)
})

test("a member override cannot bypass the deployment kill switch", async () => {
  assert.equal((await change(true)).status, 200)
  const kill = await den.request(adminToken, "PUT", "/v1/admin/features/browserDemonstrations", { body: { killed: true } })
  assert.equal(kill.status, 200, summary(kill))
  assert.equal(await feature(target.token), false)
  const state = await den.request(adminToken, "GET", path())
  assert.equal(field(state.body, "featureStates", "browserDemonstrations", "source"), "killed")
  assert.equal((await den.request(adminToken, "PUT", "/v1/admin/features/browserDemonstrations", { body: { killed: false } })).status, 200)
})

test("foreign, nonexistent, pending and removed memberships cannot receive overrides", async () => {
  for (const memberId of [other.owner.memberId, createDenTypeId("member")]) {
    const result = await den.request(adminToken, "PUT", path(org.orgId, memberId), { body: { capabilities: { browserDemonstrations: true } } })
    assert.equal(result.status, 404, summary(result))
  }
  const { client } = await import("../../src/db.js")
  if (!("getConnection" in client)) throw new Error("API test requires isolated MySQL")
  const pendingId = createDenTypeId("member")
  await client.execute("INSERT INTO member (id, organization_id, role) VALUES (?, ?, 'member')", [pendingId, org.orgId])
  assert.equal((await den.request(adminToken, "PUT", path(org.orgId, pendingId), { body: { capabilities: { browserDemonstrations: true } } })).status, 404)
  await client.execute("UPDATE member SET removed_at = NOW(3) WHERE id = ?", [target.memberId])
  for (const method of ["GET", "PUT"] as const) {
    const result = await den.request(adminToken, method, path(), { body: method === "PUT" ? { capabilities: { browserDemonstrations: true } } : undefined })
    assert.equal(result.status, 404, summary(result))
  }
})

test("invalid identifiers and unknown feature keys are rejected", async () => {
  assert.equal((await den.request(adminToken, "GET", path("invalid"))).status, 400)
  assert.equal((await den.request(adminToken, "PUT", path(), { body: { capabilities: { unknownFeature: true } } })).status, 400)
})
