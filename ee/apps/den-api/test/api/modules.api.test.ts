import assert from "node:assert/strict"
import { test } from "node:test"
import { bootDen, field, list, summary, type Call } from "./harness.js"

const modules = "/v1/org/modules"
const source = `${modules}/source`
const run = `${modules}/run`
const code = 'const me = await tools.users.me({}); return `${input.text}:${me.userId ?? me.user?.id ?? me.id}`;'
const manifest = {
  id: "member-profile",
  name: "Member profile",
  version: "1.0.0",
  permissions: ["users.me"],
  reason: "Show the signed-in member their own identity.",
  actions: [{ id: "identify", title: "Identify", kind: "run", input: "text", result: "show" }],
  server: { identify: code },
}
const install = { expectedRevision: 0, moduleId: manifest.id, manifest }
const request = { revision: 1, moduleId: manifest.id, action: "identify", text: "hello" }

function status(call: Call, expected: number, label: string) {
  assert.equal(call.status, expected, `${label}: ${summary(call)}`)
}

function deniedRun(call: Call, label: string) {
  assert.ok([403, 404, 409].includes(call.status), `${label}: ${summary(call)}`)
  assert.equal(field(call.body, "text"), undefined, `${label}: no action output`)
}

test("modules are opt-in, admin-managed, and run only for the current member and tenant revision", async (t) => {
  const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", GATEWAY_ENABLED: "false" } })
  t.after(() => den.close())
  const { owner, orgId } = await den.createOrg(await den.signUp("Module Owner"), "Module team")
  const limited = den.as(await den.newMember(owner, orgId, "Module Admin", "admin"), orgId)
  const admin = den.as(owner, orgId)
  const member = await den.newMember(owner, orgId, "Module Member")
  const user = den.as(member, orgId)

  status(await user("GET", modules), 404, "disabled discovery")
  status(await admin("GET", source), 404, "disabled source")
  status(await admin("PUT", modules, install), 404, "disabled install")
  status(await user("POST", run, request), 404, "disabled run")
  status(await den.setFeature(orgId, "openworkModules", true), 200, "enable modules")

  status(await user("PUT", modules, install), 403, "member cannot install")
  status(await limited("PUT", modules, install), 403, "admin without management permission cannot install")
  const published = await admin("PUT", modules, install)
  status(published, 200, "admin installs")
  assert.deepEqual(published.body, { revision: 1 })
  const readSource = await admin("GET", source)
  status(readSource, 200, "admin can view source")
  assert.equal(field(list(field(readSource.body, "modules"))[0], "server", "identify"), code)
  const deniedSource = await user("GET", source)
  status(deniedSource, 403, "member cannot view source")
  assert.ok(!deniedSource.text.includes("tools.users.me"))

  const discovery = await user("GET", modules)
  status(discovery, 200, "member can discover installed module")
  assert.equal(field(discovery.body, "revision"), 1)
  const views = list(field(discovery.body, "modules"))
  assert.deepEqual(views.map((view) => view.id), [manifest.id])
  assert.equal(views[0]?.hosting, "sandbox")
  assert.ok(!Object.hasOwn(views[0]!, "server"))
  assert.ok(!discovery.text.includes("tools.users.me"))
  const answer = await user("POST", run, request)
  status(answer, 200, "member can invoke confined action")
  assert.deepEqual(answer.body, { text: `hello:${member.userId}` })

  const settings = "/v1/org?view=settings"
  const override = (memberId: string, openworkModules: boolean | null) =>
    den.asPlatformAdmin("PUT", `/v1/admin/organizations/${orgId}/members/${memberId}/capabilities`, { capabilities: { openworkModules } })
  status(await override(member.memberId, false), 200, "revoke one member")
  assert.equal(field((await user("GET", settings)).body, "features", "openworkModules"), false)
  status(await user("GET", modules), 404, "member discovery revoked")
  status(await user("POST", run, request), 404, "member execution revoked")
  status(await admin("GET", source), 200, "owner still has access")
  status(await den.setFeature(orgId, "openworkModules", false), 200, "disable for the organization")
  status(await admin("GET", source), 404, "source revoked")
  status(await admin("PUT", modules, { ...install, expectedRevision: 1 }), 404, "publication revoked")
  status(await admin("PUT", modules, { ...install, expectedRevision: 1, manifest: null }), 404, "removal revoked")
  status(await override(member.memberId, true), 200, "grant one member")
  assert.equal(field((await user("GET", settings)).body, "features", "openworkModules"), true)
  status(await user("GET", modules), 200, "member-specific discovery")
  status(await user("POST", run, request), 200, "member-specific execution")
  status(await user("GET", source), 403, "opt-in does not grant management")
  status(await override(member.memberId, null), 200, "remove member grant")
  status(await user("GET", modules), 404, "access follows the disabled organization")
  status(await den.setFeature(orgId, "openworkModules", true), 200, "restore organization access")

  const other = await den.createOrg(await den.signUp("Separate Owner"), "Separate team")
  const foreign = den.as(other.owner, other.orgId)
  status(await den.setFeature(other.orgId, "openworkModules", true), 200, "enable modules in separate tenant")
  const otherModule = { ...manifest, id: "separate-profile" }
  const foreignInstall = await foreign("PUT", modules, { ...install, moduleId: otherModule.id, manifest: otherModule })
  status(foreignInstall, 200, "separate tenant reaches the same revision")
  assert.deepEqual(foreignInstall.body, { revision: 1 })
  for (const path of [modules, source]) {
    const catalog = await foreign("GET", path)
    status(catalog, 200, `separate tenant reads ${path}`)
    assert.deepEqual(list(field(catalog.body, "modules")).map((entry) => entry.id), [otherModule.id])
  }
  deniedRun(await foreign("POST", run, request), "separate tenant cannot run a module at the same revision")
  status(await den.as(other.owner, orgId)("GET", source), 404, "outsider cannot select the module tenant")

  const updated = await admin("PUT", modules, {
    ...install, expectedRevision: 1, manifest: { ...manifest, version: "1.0.1" },
  })
  status(updated, 200, "admin updates the installed module")
  assert.deepEqual(updated.body, { revision: 2 })
  deniedRun(await user("POST", run, request), "stale revision cannot run a still-installed module")
  const rerun = await user("POST", run, { ...request, revision: 2 })
  status(rerun, 200, "same member and action at the current revision")
  assert.deepEqual(rerun.body, answer.body)

  const remove = { expectedRevision: 2, moduleId: manifest.id, manifest: null }
  status(await user("PUT", modules, remove), 403, "member cannot remove")
  const removed = await admin("PUT", modules, remove)
  status(removed, 200, "admin removes")
  assert.deepEqual(removed.body, { revision: 3 })
  deniedRun(await user("POST", run, { ...request, revision: 3 }), "removed module cannot run at current revision")
  const after = await user("GET", modules)
  status(after, 200, "updated discovery")
  assert.deepEqual(after.body, { revision: 3, modules: [] })
})
