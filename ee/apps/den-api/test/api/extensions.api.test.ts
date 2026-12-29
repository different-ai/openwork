import assert from "node:assert/strict"
import { test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { ExtensionInstallationsTable as installs } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { extensionDigest, extensionRelease, MAX_EXTENSIONS, sha256 } from "@openwork/types/extensions"
import { bootDen, field, list, summary, type Call } from "./harness.js"

const base = "/v1/org/extensions"
const source = `${base}/source`
const code = 'export default async function reviewedExtensionProof() { return { features: [], exports: {} } }'
const id = "meeting-panel"
const call = { action: "rpc-meeting-panel.lookup@1", input: { name: "private-invocation-input" }, request: "request-1" }

function status(response: Call, expected: number, label: string) {
  assert.equal(response.status, expected, `${label}: ${summary(response)}`)
}

test("approved extension bytes, grants, tenant pins and withdrawals remain authoritative", async t => {
  const den = await bootDen({ env: {
    DEN_DEPLOYMENT: "cloud", GATEWAY_ENABLED: "false", DEN_EXTENSION_BINDINGS_FILE: "",
    DEN_AUDIT_CAPTURE_ENABLED: "true", DEN_AUDIT_SELF_HOSTED_ENABLED: "true",
  } })
  t.after(() => den.close())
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
  const install = { organizationId: orgId, id, expectedRevision: 0, approvedDigest: digest, release }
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
  assert.deepEqual(field((await admin("GET", source)).body, "installations"), [pin])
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

  const override = (openworkModules: boolean | null) =>
    den.asPlatformAdmin("PUT", `/v1/admin/organizations/${orgId}/members/${member.memberId}/capabilities`, { capabilities: { openworkModules } })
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

  const { db } = await import("../../src/db.js")
  const organizationId = normalizeDenTypeId("organization", orgId)
  const key = and(eq(installs.organizationId, organizationId), eq(installs.extensionId, id))
  await db.update(installs).set({ client: { ...release.client, code: "corrupt-stored-client" } }).where(key)
  const corrupt = await user("GET", path)
  status(corrupt, 503, "storage integrity failure")
  assert.ok(!corrupt.text.includes("corrupt-stored-client"))
  status(await user("POST", run, call), 503, "execution verifies the complete release")

  const restricted = extensionRelease.parse({ ...release, version: "2.0.0", requiredPermissions: ["agent_permissions.manage"] })
  const update = { ...install, expectedRevision: 1, approvedDigest: await extensionDigest(restricted), release: restricted }
  const updatedPath = `${base}/${id}/2/${update.approvedDigest}`
  assert.deepEqual((await admin("PUT", base, update)).body, { revision: 2 })
  status(await user("GET", path), 409, "previous revision")
  status(await user("POST", run, call), 409, "stale backend call")
  status(await user("GET", updatedPath), 403, "direct access needs release permissions")
  assert.deepEqual(field((await user("GET", base)).body, "installations"), [])
  status(await admin("GET", updatedPath), 200, "qualified member")

  const remove = { ...update, expectedRevision: 2, release: null }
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
      revision: 1, digest: await extensionDigest({ ...manifest, client }), manifest, client,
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
