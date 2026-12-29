import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { requestBehaviorApprovals } from "@openwork-ee/den-db/persistent-approval"
import { AuthSessionTable, ExtensionInstallationsTable as installs, MemberTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { extensionDigest, extensionRelease, MAX_EXTENSIONS, sha256, type ExtensionAudience, type ExtensionRelease } from "@openwork/types/extensions"
import { bootDen, field, list, summary, type Call } from "./harness.js"

const base = "/v1/org/extensions"
const source = `${base}/source`
const code = 'export default async function reviewedExtensionProof() { return { features: [], exports: {} } }'
const id = "meeting-panel"
const call = { action: "rpc-meeting-panel.lookup@1", input: { name: "private-invocation-input" }, request: "request-1" }

function status(response: Call, expected: number, label: string) {
  assert.equal(response.status, expected, `${label}: ${summary(response)}`)
}

const den = await bootDen({ env: {
  DEN_DEPLOYMENT: "cloud", GATEWAY_ENABLED: "false", DEN_EXTENSION_BINDINGS_FILE: "",
  DEN_AUDIT_CAPTURE_ENABLED: "true", DEN_AUDIT_SELF_HOSTED_ENABLED: "true",
} })
after(() => den.close())

test("approved extension bytes, grants, tenant pins and withdrawals remain authoritative", async t => {
  const { owner, orgId } = await den.createOrg(await den.signUp("Extension Owner"), "Extension team")
  const admin = den.as(owner, orgId)
  const limited = den.as(await den.newMember(owner, orgId, "Extension Admin", "admin"), orgId)
  const member = await den.newMember(owner, orgId, "Extension Member")
  const user = den.as(member, orgId)
  const release = extensionRelease.parse({
    id, name: "Meeting panel", version: "1.0.0", format: 1,
    permissions: [], requiredPermissions: [], client: { abi: 1, code, sha256: await sha256(code) },
  })
  const digest = await extensionDigest(release)
  const install = { audience: { mode: "everyone" }, organizationId: orgId, id, expectedRevision: 0, approvedDigest: digest, release }
  const path = `${base}/${id}/1/${digest}`
  const run = `${path}/call`

  status(await user("GET", base), 404, "discovery disabled by default")
  status(await user("GET", path), 404, "release disabled")
  status(await user("POST", run, call), 404, "invocation disabled")
  status(await admin("GET", source), 404, "management disabled")
  status(await admin("PUT", base, install), 404, "installation disabled")
  status(await den.setFeature(orgId, "openworkModules", true), 200, "targeted override")
  status(await user("PUT", base, install), 403, "ordinary member")
  status(await limited("PUT", base, install), 403, "admin missing permission")
  status(await user("GET", source), 403, "management restricted")
  status(await admin("PUT", base, { ...install, approvedDigest: "0".repeat(64) }), 400, "wrong release digest")
  const changed = { ...release, client: { ...release.client, abi: 1, sha256: await sha256("different"), code } } as const
  status(await admin("PUT", base, { ...install, approvedDigest: await extensionDigest(changed), release: changed }), 400, "wrong code digest")
  status(await admin("PUT", base, { ...install, release: { ...release, client: { ...release.client, abi: 2 } } }), 400, "unsupported host ABI")
  const service = { ...release, backend: { binding: "missing", descriptor: { id } } }
  status(await admin("PUT", base, { ...install, approvedDigest: await extensionDigest(service), release: service }), 400, "unconfigured backend")
  status(await admin("PUT", base, { ...install, release: { ...service, backend: { ...service.backend, token: "untrusted-token" } } }), 400, "no credential fields")

  const race = await Promise.all([admin("PUT", base, install), admin("PUT", base, install)])
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409])
  const catalog = await den.request(member.token, "GET", base, { orgId })
  status(catalog, 200, "direct bearer discovery")
  const pin = { id, name: release.name, version: release.version, revision: 1, digest, client: true, actions: [] }
  const identity = { organizationId: orgId, userId: member.userId, memberId: member.memberId }
  assert.deepEqual(catalog.body, { ...identity, installations: [pin] })
  assert.equal(catalog.headers.get("cache-control"), "no-store")
  assert.deepEqual(field((await admin("GET", source)).body, "installations"), [{ ...pin, audience: install.audience, audienceRevision: 1, permissions: [], requiredPermissions: [] }])
  const first = await user("GET", path)
  status(first, 200, "reviewed bundle")
  assert.deepEqual(first.body, { ...identity, release, pin })
  assert.equal(first.headers.get("cache-control"), "no-store")
  status(await user("GET", `${base}/${id}/1/${"0".repeat(64)}`), 409, "wrong snapshot digest")
  status(await user("POST", run, call), 403, "no backend")
  status(await user("POST", run, { ...call, actor: owner.userId }), 400, "cannot supply an actor")

  const other = await den.createOrg(await den.signUp("Second Owner"), "Separate team")
  const foreign = den.as(other.owner, other.orgId)
  status(await den.setFeature(other.orgId, "openworkModules", true), 200, "separate tenant")
  status(await foreign("PUT", base, install), 403, "approval bound to organization")
  status(await foreign("GET", path), 409, "foreign pin")
  status(await foreign("POST", run, call), 409, "foreign execution")
  status(await den.as(other.owner, orgId)("GET", path), 404, "selecting a tenant never grants access")
  assert.deepEqual(field((await foreign("GET", base)).body, "installations"), [])

  const { db } = await import("../../src/db.js")
  const sessions = eq(AuthSessionTable.userId, normalizeDenTypeId("user", owner.userId))
  await db.update(AuthSessionTable).set({ createdAt: new Date(Date.now() - 3 * 60 * 60_000) }).where(sessions)
  try {
    status(await admin("GET", source), 200, "list before reauthentication")
    status(await limited("GET", source), 403, "admin without management permission")
    const reauth = await admin("PUT", base, { ...install, audience: undefined, expectedRevision: 1, expectedAudienceRevision: 1 })
    status(reauth, 403, "writes still need recent authentication")
    assert.equal(field(reauth.body, "error"), "reauth")
  } finally {
    await db.update(AuthSessionTable).set({ createdAt: new Date() }).where(sessions)
  }

  const pilot = { ...release, id: "team-pilot" }
  const audience = { mode: "members", members: [member.memberId] }
  const approvedDigest = await extensionDigest(pilot)
  const start = { ...install, id: pilot.id, release: pilot, approvedDigest, audience }
  const selected = `${base}/${pilot.id}/1/${approvedDigest}`
  const audiencePath = `${base}/${pilot.id}/audience`
  const why = `${base}/${pilot.id}/status`
  const edit = { organizationId: orgId, approvedDigest, expectedRevision: 1, expectedAudienceRevision: 1, audience }
  const foreignMember = { mode: "members", members: [other.owner.memberId] }
  status(await admin("PUT", base, { ...start, audience: undefined }), 400, "never infer everyone")
  status(await admin("PUT", base, { ...start, audience: foreignMember }), 400, "reject cross-org assignment")
  const membership = eq(MemberTable.id, normalizeDenTypeId("member", member.memberId))
  await db.update(MemberTable).set({ joinedAt: null }).where(membership)
  try {
    status(await admin("PUT", base, start), 400, "pending memberships cannot be assigned")
  } finally {
    await db.update(MemberTable).set({ joinedAt: new Date() }).where(membership)
  }
  status(await admin("PUT", base, start), 200, "install just for the member")
  assert.deepEqual((await admin("GET", why)).body, { id: pilot.id, status: "not_assigned" })
  assert.deepEqual((await user("GET", why)).body, { id: pilot.id, status: "available", version: "1.0.0", client: true, backend: false })
  assert.deepEqual(field((await admin("GET", base)).body, "installations"), [pin])
  status(await admin("GET", selected), 403, "a managing owner without assignment cannot fetch")
  status(await user("GET", selected), 200, "assigned member can fetch")
  const reapply = { ...start, expectedRevision: 1, expectedAudienceRevision: 1, audience: undefined }
  status(await admin("PUT", base, { ...reapply, expectedAudienceRevision: undefined }), 400, "updates must pin the audience")
  assert.deepEqual((await admin("PUT", base, reapply)).body, { revision: 1, unchanged: true })
  status(await admin("PUT", base, { ...reapply, audience: install.audience }), 400, "upgrading never expands the audience")
  status(await user("PUT", audiencePath, edit), 403, "only a privileged admin can assign")
  status(await admin("PUT", audiencePath, { ...edit, audience: foreignMember }), 400, "cannot add a foreign membership")
  assert.deepEqual((await admin("PUT", audiencePath, edit)).body, { revision: 1, audienceRevision: 1, unchanged: true })
  const expand = { ...edit, audience: install.audience }
  const changes = await Promise.all([admin("PUT", audiencePath, expand), admin("PUT", audiencePath, expand)])
  assert.deepEqual(changes.map(response => response.status).sort(), [200, 409])
  status(await admin("GET", selected), 200, "explicit everyone")
  status(await admin("PUT", base, reapply), 409, "a stale selection cannot confirm an identical release")
  status(await user("GET", selected), 200, "unchanged pilot pin")
  status(await admin("PUT", audiencePath, edit), 409, "stale audience revision")
  const pause = { ...edit, expectedAudienceRevision: 2, audience: { mode: "members", members: [] } }
  status(await admin("PUT", audiencePath, pause), 200, "explicit empty audience")
  status(await admin("GET", selected), 403, "empty excludes the admin")
  status(await user("GET", selected), 403, "empty excludes the previous tester")
  status(await admin("PUT", audiencePath, { ...edit, expectedAudienceRevision: 3 }), 200, "resume pilot")
  const v2 = extensionRelease.parse({ ...pilot, version: "2.0.0", requiredPermissions: ["agent_permissions.manage"] })
  const change = { ...reapply, expectedAudienceRevision: 4, release: v2, approvedDigest: await extensionDigest(v2) }
  status(await admin("PUT", base, { ...change, expectedAudienceRevision: 1 }), 409, "changing back to the same audience still requires review")
  status(await admin("PUT", base, change), 200, "upgrade in place")
  assert.deepEqual((await user("GET", why)).body, { id: pilot.id, status: "permission_required" })
  status(await admin("PUT", audiencePath, { ...edit, expectedAudienceRevision: 4 }), 409, "stale release revision")
  status(await admin("PUT", base, { ...reapply, expectedRevision: 2 }), 409, "a rollback must pin the current audience")
  assert.deepEqual((await admin("PUT", base, { ...reapply, expectedRevision: 2, expectedAudienceRevision: 4 })).body, { revision: 3 })
  const rolledBack = list(field((await admin("GET", source)).body, "installations")).find(entry => entry.id === pilot.id)
  assert.deepEqual(rolledBack?.audience, audience)
  assert.equal(rolledBack?.audienceRevision, 4)
  status(await admin("GET", selected), 409, "rollback never resurrects a stale snapshot")
  status(await user("GET", `${base}/${pilot.id}/3/${approvedDigest}`), 200, "original audience after rollback")
  const finalAudience = { ...edit, expectedRevision: 3, expectedAudienceRevision: 4 }
  status(await admin("PUT", audiencePath, {
    ...finalAudience, audience: { mode: "members", members: [member.memberId, owner.memberId] },
  }), 200, "two testers")
  await db.update(MemberTable).set({ removedAt: new Date() }).where(membership)
  try {
    status(await admin("PUT", audiencePath, { ...finalAudience, expectedAudienceRevision: 5 }), 200, "a departed teammate cannot block revocation")
    const row = list(field((await admin("GET", source)).body, "installations")).find(entry => entry.id === pilot.id)
    assert.deepEqual(row?.audience, { mode: "members", members: [] })
    status(await admin("PUT", audiencePath, { ...finalAudience, expectedAudienceRevision: 6 }), 400, "departed members cannot be added again")
  } finally {
    await db.update(MemberTable).set({ removedAt: null }).where(membership)
  }
  status(await admin("PUT", base, { ...reapply, expectedRevision: 3, expectedAudienceRevision: undefined, release: null }), 200, "admin can withdraw an unassigned pilot")

  const override = (openworkModules: boolean | null) =>
    den.asPlatformAdmin("PUT", `/v1/admin/organizations/${orgId}/members/${member.memberId}/capabilities`, { capabilities: { openworkModules } })
  const originalDigest = crypto.subtle.digest.bind(crypto.subtle)
  const duringVerification = t.mock.method(crypto.subtle, "digest", async (...args: Parameters<typeof originalDigest>) => {
    const bytes = args[1]
    if (bytes instanceof Uint8Array && new TextDecoder().decode(bytes) === code) {
      status(await override(false), 200, "revoke during UI-only bundle verification")
    }
    return originalDigest(...args)
  })
  try {
    const withdrawn = await user("GET", path)
    status(withdrawn, 403, "the grant is rechecked before returning verified bytes")
    assert.ok(!withdrawn.text.includes(code))
  } finally {
    duringVerification.mock.restore()
    status(await override(null), 200, "restore after verification")
  }
  await den.production?.freeze()
  try {
    status(await override(false), 200, "revoke one member")
    for (const denied of [await user("GET", base), await user("GET", path), await user("POST", run, call)]) {
      assert.ok([403, 404].includes(denied.status), summary(denied))
      assert.ok(!denied.text.includes(code))
    }
    status(await admin("GET", path), 200, "other members unaffected")
  } finally {
    await den.production?.thaw()
  }
  status(await override(null), 200, "restore grant")
  status(await user("GET", path), 200, "restored direct fetch")

  const organizationId = normalizeDenTypeId("organization", orgId)
  const key = and(eq(installs.organizationId, organizationId), eq(installs.extensionId, id))
  await db.update(installs).set({ client: { ...release.client, code: "corrupt-stored-client" } }).where(key)
  const corrupt = await user("GET", path)
  status(corrupt, 503, "storage integrity failure")
  assert.ok(!corrupt.text.includes("corrupt-stored-client"))
  status(await user("POST", run, call), 503, "execution verifies the complete release")

  const restricted = extensionRelease.parse({ ...release, version: "2.0.0", requiredPermissions: ["agent_permissions.manage"] })
  const update = { ...install, audience: undefined, expectedRevision: 1, expectedAudienceRevision: 1, approvedDigest: await extensionDigest(restricted), release: restricted }
  const updatedPath = `${base}/${id}/2/${update.approvedDigest}`
  assert.deepEqual((await admin("PUT", base, update)).body, { revision: 2 })
  status(await user("GET", path), 409, "previous revision")
  status(await user("POST", run, call), 409, "stale backend call")
  status(await user("GET", updatedPath), 403, "direct access needs release permissions")
  assert.deepEqual(field((await user("GET", base)).body, "installations"), [])
  status(await admin("GET", updatedPath), 200, "qualified member")

  const remove = { ...update, expectedRevision: 2, expectedAudienceRevision: undefined, release: null }
  status(await admin("PUT", base, { ...remove, approvedDigest: digest }), 409, "withdrawal digest must match")
  assert.deepEqual((await admin("PUT", base, remove)).body, { revision: 3 })
  assert.deepEqual(field((await admin("GET", source)).body, "installations"), [])
  status(await admin("GET", updatedPath), 409, "withdrawn")
  assert.deepEqual((await admin("PUT", base, install)).body, { revision: 4 })
  status(await user("GET", path), 409, "a reinstall cannot resurrect a revoked pin")
  const current = `${base}/${id}/4/${digest}`
  status(await user("GET", current), 200, "fresh pin")

  await db.insert(installs).values(await Promise.all(Array.from({ length: MAX_EXTENSIONS - 1 }, async (_, n) => {
    const { client, ...manifest } = { ...release, id: `another-${n}` }
    return {
      organizationId, extensionId: manifest.id, updatedBy: normalizeDenTypeId("member", owner.memberId),
      revision: 1, audience: install.audience, digest: await extensionDigest({ ...manifest, client }), manifest, client,
    }
  })))
  const extra = { ...release, id: "overflow" }
  assert.equal(list(field((await user("GET", base)).body, "installations")).length, MAX_EXTENSIONS)
  status(await admin("PUT", base, { ...install, id: extra.id, approvedDigest: await extensionDigest(extra), release: extra }), 409, "active limit")
  status(await admin("DELETE", `/v1/members/${member.memberId}`), 204, "remove member")
  status(await user("GET", current), 401, "removal revokes the session")
  status(await den.setFeature(orgId, "openworkModules", false), 200, "disable organization")
  status(await admin("GET", source), 404, "management revoked")
  status(await admin("PUT", base, { ...remove, expectedRevision: 4, approvedDigest: digest }), 404, "mutation revoked")
  status(await admin("GET", current), 404, "all bundles withdrawn")

  const audit = await den.auditStorageText()
  assert.match(audit, /extension\.change/)
  assert.match(audit, /extension\.call/)
  assert.ok(audit.includes(digest))
  for (const hidden of ["reviewedExtensionProof", "private-invocation-input", "untrusted-token", member.token]) {
    assert.ok(!audit.includes(hidden))
  }
})

const everyone = { mode: "everyone" } as const
const members = (...members: string[]): ExtensionAudience => ({ mode: "members", members })

function plans(id: string, count: number, version = "1.0.0") {
  return extensionRelease.parse({
    id, version, name: id, format: 1, permissions: [], requiredPermissions: [],
    behaviorPermissions: ["models.request.modify"],
    behaviors: Array.from({ length: count }, (_, n) => ({
      id: id + "_" + n, label: id + " " + n, protocol: "openai.responses", effort: "low",
    })),
  })
}

function atLimit(response: Call) {
  status(response, 409, "per-member behavior limit")
  assert.equal(field(response.body, "error"), "custom_model_behavior_limit")
  assert.match(String(field(response.body, "message")), /32 custom model behaviors per member.*narrow the audience/i)
}

async function behaviorTeam(name: string) {
  const { db } = await import("../../src/db.js")
  const { orgId, owner } = await den.createOrg(await den.signUp(name + " Owner"), name)
  const member = await den.newMember(owner, orgId, name + " Member")
  const admin = den.as(owner, orgId)
  status(await den.setFeature(orgId, "openworkModules", true), 200, "enable extensions")
  const grants = (orgMembershipId = member.memberId) => requestBehaviorApprovals(db, { deployment: "cloud", locks: {} },
    { organizationId: orgId, orgMembershipId })
  const install = async (release: ExtensionRelease, audience: ExtensionAudience) => admin("PUT", base, {
    organizationId: orgId, id: release.id, expectedRevision: 0, approvedDigest: await extensionDigest(release), release, audience,
  })
  const update = async (release: ExtensionRelease, expectedRevision = 1) => admin("PUT", base, {
    organizationId: orgId, id: release.id, expectedRevision, expectedAudienceRevision: 1, approvedDigest: await extensionDigest(release), release,
  })
  const assign = async (release: ExtensionRelease, audience: ExtensionAudience, expectedRevision = 1) =>
    admin("PUT", base + "/" + release.id + "/audience", {
      organizationId: orgId, expectedRevision, expectedAudienceRevision: 1, approvedDigest: await extensionDigest(release), audience,
    })
  for (const id of ["first", "second", "third"]) status(await install(plans(id, 8), everyone), 200, id)
  return { db, orgId, owner, member, admin, grants, install, update, assign }
}

test("ordinary behavior installations stop at 32 plans per member and leave Persistent separate", async () => {
  const { member, admin, grants, install } = await behaviorTeam("Install")
  const scheduled = extensionRelease.parse({
    id: "scheduled", name: "Scheduled", version: "1.0.0", format: 1, permissions: [], requiredPermissions: [],
    variants: [{ id: "persistent", behavior: "openai.responses.persistent", model: "gpt-6.3-astra", deadline: "24h" }],
    behaviorPermissions: ["models.request.modify", "sessions.schedule"],
    behaviors: [{ id: "persistent", label: "Persistent", protocol: "openai.responses", capability: "persistent-reasoning",
      persistent: { deadline: "24h", clock: true, sleepUntilWake: true } }],
  })
  status(await install(scheduled, everyone), 200, "scheduled plan")
  status(await install(plans("fourth", 8), everyone), 200, "32 ordinary plans")
  const before = await grants()
  assert.equal(before.length, 32)
  const catalog = await admin("GET", source)
  const extra = plans("fifth", 1)
  atLimit(await install(extra, everyone))
  atLimit(await install(extra, members(member.memberId)))
  assert.deepEqual((await admin("GET", source)).body, catalog.body)
  assert.deepEqual(await grants(), before)
  status(await install(extra, members()), 200, "empty audience")
})

test("ordinary behavior updates replace a pin and audience edits count only overlapping assignments", async () => {
  const { owner, member, admin, grants, install, update, assign } = await behaviorTeam("Audience")
  const pilot = members(member.memberId)
  const extra = plans("extra", 1)
  status(await install(plans("pilot", 7), pilot), 200, "pilot")
  status(await install(extra, pilot), 200, "overlap at 32")
  atLimit(await install(plans("shared", 1), everyone))
  const other = plans("other", 8)
  status(await install(other, members(owner.memberId)), 200, "disjoint audience")
  status(await update(plans("pilot", 7, "2.0.0")), 200, "replace seven with seven")
  const before = await grants()
  assert.equal(before.length, 32)
  assert.equal((await grants(owner.memberId)).length, 32)
  const catalog = await admin("GET", source)
  atLimit(await update(plans("extra", 2)))
  atLimit(await assign(other, members(owner.memberId, member.memberId)))
  atLimit(await assign(other, everyone))
  assert.deepEqual((await admin("GET", source)).body, catalog.body)
  assert.deepEqual(await grants(), before)
  status(await assign(extra, members()), 200, "pause")
  assert.equal((await grants()).length, 31)
})

test("ordinary behavior writes serialize two different extensions competing for the last slot", async () => {
  const { member, install, assign, grants } = await behaviorTeam("Concurrent")
  status(await install(plans("fourth", 7), everyone), 200, "31 plans")
  const paused = plans("paused", 1)
  status(await install(paused, members()), 200, "paused")
  const race = await Promise.all([install(plans("another", 1), everyone), assign(paused, members(member.memberId))])
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409])
  assert.equal(field(race.find(r => r.status === 409)?.body, "error"), "custom_model_behavior_limit")
  assert.equal((await grants()).length, 32)
})

test("ordinary behavior assignments above the limit can recover in steps", async () => {
  const { db, orgId, owner, member, admin, grants, install, update, assign } = await behaviorTeam("Recovery")
  const pilot = members(member.memberId)
  const fourth = plans("fourth", 8)
  status(await install(fourth, pilot), 200, "32 plans")
  const legacy = plans("legacy", 2)
  await db.insert(installs).values({
    organizationId: normalizeDenTypeId("organization", orgId), extensionId: legacy.id, manifest: legacy, audience: pilot,
    updatedBy: normalizeDenTypeId("member", owner.memberId), digest: await extensionDigest(legacy), revision: 1,
  })
  assert.deepEqual(await grants(), [])
  atLimit(await update(plans("legacy", 3)))
  status(await update(plans("legacy", 2, "2.0.0")), 200, "replace without increasing the overage")
  assert.deepEqual(await grants(), [])
  status(await assign(fourth, everyone), 200, "only the newly assigned owner gains plans")
  assert.equal((await grants(owner.memberId)).length, 32)
  const smaller = plans("legacy", 1, "3.0.0")
  status(await update(smaller, 2), 200, "reduce to 33")
  assert.deepEqual(await grants(), [])
  status(await assign(smaller, members(), 3), 200, "contract to 32")
  assert.equal((await grants()).length, 32)
  status(await admin("PUT", base, {
    organizationId: orgId, id: fourth.id, expectedRevision: 1, approvedDigest: await extensionDigest(fourth), release: null,
  }), 200, "withdraw")
  assert.equal((await grants()).length, 24)
  status(await install(plans("replacement", 8), everyone), 200, "withdrawn plans no longer count")
  atLimit(await install(fourth, pilot))
})
