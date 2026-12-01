import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen()
after(() => den.close())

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
