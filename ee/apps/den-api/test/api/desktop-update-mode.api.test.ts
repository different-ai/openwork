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
    return field(response.body, "desktopUpdateMode")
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
