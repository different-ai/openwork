import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, isRecord, list, summary, text } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { runConfigBlobWorkerOnce } = await import("../../src/config-blobs/worker.js")

type Api = ReturnType<typeof den.as>

async function exportGeneralSettings(api: Api) {
  const result = await api("GET", "/v1/config-blobs/export?areas=settings.general")
  assert.equal(result.status, 200, summary(result))
  const [item] = list(field(result.body, "areas", "settings", "general", "items"))
  assert.ok(isRecord(item?.spec), "the export contains General settings")
  return { blob: result.body, spec: item.spec }
}

async function importGeneralSettings(api: Api, blob: unknown) {
  const submitted = await api("POST", "/v1/config-blobs/change-requests", { blob, mode: "merge" })
  assert.equal(submitted.status, 202, summary(submitted))
  const id = text(field(submitted.body, "changeRequest", "id"), "change request ID")
  const path = `/v1/config-blobs/change-requests/${id}`
  async function settle() {
    for (let attempt = 0; attempt < 30; attempt++) {
      await runConfigBlobWorkerOnce()
      const detail = await api("GET", path)
      assert.equal(detail.status, 200, summary(detail))
      if (!["uploaded", "analyzing", "queued", "applying", "stale"].includes(String(field(detail.body, "changeRequest", "status")))) return detail.body
    }
    throw new Error("General settings import did not settle")
  }
  const analyzed = await settle()
  assert.equal(field(analyzed, "changeRequest", "status"), "needs_review", JSON.stringify(analyzed))
  const plan = await api("GET", `${path}/plan`)
  assert.equal(plan.status, 200, summary(plan))
  assert.equal(field(plan.body, "plan", "summary", "blocking"), 0, summary(plan))
  const apply = await api("POST", `${path}/apply`, { planHash: text(field(plan.body, "plan", "planHash"), "plan hash") })
  assert.equal(apply.status, 200, summary(apply))
  return settle()
}

async function currentMode(api: Api) {
  const response = await api("GET", "/v1/me/desktop-config")
  assert.equal(response.status, 200, summary(response))
  return field(response.body, "desktopUpdatePolicy", "mode")
}

test("owner restores both desktop update modes through General settings snapshots", async () => {
  const source = await den.createOrg(await den.signUp("Snapshot source owner"), "Snapshot source")
  const target = await den.createOrg(await den.signUp("Snapshot target owner"), "Snapshot target")
  const sourceOwner = den.as(source.owner, source.orgId)
  const owner = den.as(target.owner, target.orgId)
  for (const [mode, otherMode] of [["managed", "in_app"], ["in_app", "managed"]]) {
    const saved = await sourceOwner("PATCH", "/v1/org", { desktopUpdateMode: mode })
    assert.equal(saved.status, 200, summary(saved))
    const snapshot = await exportGeneralSettings(sourceOwner)
    assert.equal(snapshot.spec.desktopUpdateMode, mode)
    const changed = await owner("PATCH", "/v1/org", { desktopUpdateMode: otherMode })
    assert.equal(changed.status, 200, summary(changed))
    assert.equal(await currentMode(owner), otherMode)
    const applied = await importGeneralSettings(owner, snapshot.blob)
    assert.equal(field(applied, "changeRequest", "status"), "applied", JSON.stringify(applied))
    assert.equal(await currentMode(owner), mode)
  }
})

test("a legacy General settings snapshot preserves the current update mode", async () => {
  const org = await den.createOrg(await den.signUp("Legacy snapshot owner"), "Legacy snapshot workspace")
  const owner = den.as(org.owner, org.orgId)
  const source = await den.createOrg(await den.signUp("Legacy source owner"), "Legacy source workspace")
  const sourceOwner = den.as(source.owner, source.orgId)
  const edited = await sourceOwner("PATCH", "/v1/org", { allowedEmailDomains: ["example.test"] })
  assert.equal(edited.status, 200, summary(edited))
  const snapshot = await exportGeneralSettings(sourceOwner)
  delete snapshot.spec.desktopUpdateMode
  const changed = await owner("PATCH", "/v1/org", { desktopUpdateMode: "managed" })
  assert.equal(changed.status, 200, summary(changed))
  const applied = await importGeneralSettings(owner, snapshot.blob)
  assert.equal(field(applied, "changeRequest", "status"), "applied", JSON.stringify(applied))
  assert.deepEqual((await exportGeneralSettings(owner)).spec.allowedEmailDomains, ["example.test"])
  assert.equal(await currentMode(owner), "managed")
})

test("delegated settings editors cannot change desktop update mode through a snapshot", async () => {
  const org = await den.createOrg(await den.signUp("Delegation owner"), "Delegation workspace")
  const member = await den.newMember(org.owner, org.orgId, "Snapshot editor")
  const owner = den.as(org.owner, org.orgId)
  const editor = den.as(member, org.orgId)
  const teamId = await den.createTeam(org.owner, org.orgId, "Snapshot editors", [member.memberId])
  const grant = await owner("POST", "/v1/permissions/sets", {
    name: "Edit organization", teamIds: [teamId], permissions: [{ key: "organization.update", status: "allow" }],
  })
  assert.equal(grant.status, 201, summary(grant))
  const permitted = await editor("PATCH", "/v1/org", { name: "Delegated settings workspace" })
  assert.equal(permitted.status, 200, summary(permitted))
  const snapshot = await exportGeneralSettings(editor)
  assert.equal(snapshot.spec.desktopUpdateMode, "in_app")
  snapshot.spec.desktopUpdateMode = "managed"
  const rejected = await importGeneralSettings(editor, snapshot.blob)
  const [run] = list(field(rejected, "runs"))
  const failure = field(run, "failure", "failure")
  assert.equal(field(run, "status"), "failed", JSON.stringify(rejected))
  assert.equal(field(failure, "status"), 403, JSON.stringify(failure))
  assert.match(JSON.stringify(failure), /Only organization admins/)
  assert.equal(await currentMode(owner), "in_app")
})

test("desktop update mode defaults to in-app and is readable by members but editable only by admins", async () => {
  const org = await den.createOrg(await den.signUp("Updates Owner"), "Updates workspace")
  const member = await den.newMember(org.owner, org.orgId, "Updates Member")
  const admin = den.as(org.owner, org.orgId)
  const client = den.as(member, org.orgId)
  const path = "/v1/me/desktop-config"
  assert.equal((await den.request(null, "GET", path)).status, 401)
  const readMode = async () => {
    const response = await client("GET", path)
    assert.equal(response.status, 200, summary(response))
    assert.equal(field(response.body, "desktopUpdatePolicy", "organizationId"), org.orgId)
    assert.equal(field(response.body, "desktopUpdatePolicy", "memberId"), member.memberId)
    return field(response.body, "desktopUpdatePolicy", "mode")
  }
  assert.equal(await readMode(), "in_app")
  assert.equal((await client("PATCH", "/v1/org", { desktopUpdateMode: "managed" })).status, 403)
  for (const invalid of ["self", "MANAGED", null, true]) {
    assert.equal((await admin("PATCH", "/v1/org", { desktopUpdateMode: invalid })).status, 400)
  }
  for (const mode of ["managed", "in_app"]) {
    const saved = await admin("PATCH", "/v1/org", { desktopUpdateMode: mode })
    assert.equal(saved.status, 200, summary(saved))
    assert.equal(await readMode(), mode)
  }
})

test("a delegated settings editor cannot change update mode; privileged roles can", async () => {
  const org = await den.createOrg(await den.signUp("Policy Owner"), "Policy workspace")
  const editor = await den.newMember(org.owner, org.orgId, "Settings editor")
  const teamAdmin = await den.newMember(org.owner, org.orgId, "Team admin")
  const superAdmin = await den.newMember(org.owner, org.orgId, "Legacy super-admin")
  const owner = den.as(org.owner, org.orgId)
  const teamId = await den.createTeam(org.owner, org.orgId, "Settings editors", [editor.memberId, teamAdmin.memberId, superAdmin.memberId])
  const grant = await owner("POST", "/v1/permissions/sets", {
    name: "Edit organization", teamIds: [teamId], permissions: [{ key: "organization.update", status: "allow" }],
  })
  assert.equal(grant.status, 201, summary(grant))
  const edit = den.as(editor, org.orgId)
  const rename = await edit("PATCH", "/v1/org", { name: "Renamed workspace" })
  assert.equal(rename.status, 200, summary(rename))
  const blocked = await edit("PATCH", "/v1/org", { desktopUpdateMode: "managed" })
  assert.equal(blocked.status, 403, summary(blocked))
  assert.match(blocked.text, /Only organization admins/)
  await den.createTeam(org.owner, org.orgId, "Organization administrators", [teamAdmin.memberId], { grantsOrganizationAdmin: true })
  const { db } = await import("../../src/db.js")
  const { MemberTable } = await import("@openwork-ee/den-db/schema")
  const { eq } = await import("@openwork-ee/den-db/drizzle")
  const { normalizeDenTypeId } = await import("@openwork-ee/utils/typeid")
  await db.update(MemberTable).set({ role: "super-admin" }).where(eq(MemberTable.id, normalizeDenTypeId("member", superAdmin.memberId)))
  for (const [person, mode] of [[teamAdmin, "managed"], [superAdmin, "in_app"]] as const) {
    const saved = await den.as(person, org.orgId)("PATCH", "/v1/org", { desktopUpdateMode: mode })
    assert.equal(saved.status, 200, summary(saved))
  }
})
