import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuditEventTable } from "@openwork-ee/den-db/schema"
import { bootDen, field, text } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_AUDIT_SELF_HOSTED_ENABLED: "true" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const admin = await den.signUp("Platform Admin", `platform-admin+${den.stamp}@example.test`)
const home = await den.createOrg(admin, "Admin workspace")
const target = await den.createOrg(await den.signUp("Owner"), "Web workspace")
const token = await den.mintMcpToken(admin, home.orgId)
const call = (enabled: boolean, reason = "Evaluation", caller = token) => den.callMcpTool(caller, "execute_capability", {
  name: "admin:den_set_org_web_access", body: { organizationId: target.orgId, enabled, reason },
})

test("Web access requires a platform admin with write scope and an audit reason", async () => {
  const owner = await den.mintMcpToken(target.owner, target.orgId)
  assert.equal((await call(true, "Evaluation", owner)).isError, true)
  const issued = await den.request(admin.token, "POST", "/v1/mcp/token", { orgId: home.orgId, body: { scopes: ["mcp:read"] } })
  const read = text(field(issued.body, "token"), "read token")
  assert.equal(field((await call(true, "Evaluation", read)).body, "error"), "insufficient_mcp_scope")
  assert.equal((await call(true, "  ")).isError, true)
})

test("grant and revoke return effective access for the target organization", async () => {
  for (const enabled of [true, false]) {
    const result = await call(enabled)
    assert.equal(result.isError, false, result.raw)
    assert.equal(field(result.body, "organization", "id"), target.orgId)
    const access = field(result.body, "organization", "openworkWebAccess")
    assert.equal(field(access, "hasAccess"), enabled)
    assert.equal(field(access, "accessSource"), enabled ? "complimentary" : null)
    assert.equal(field(access, "hasOngoingSubscription"), false)
    const action = enabled ? "organization.complimentary_access.granted" : "organization.complimentary_access.revoked"
    const events = await db.select({ envelope: AuditEventTable.envelope }).from(AuditEventTable)
      .where(eq(AuditEventTable.action, action))
    assert.equal(events.length, 1)
    assert.equal(events[0].envelope?.organizationId, target.orgId)
    assert.equal(events[0].envelope?.actor.id, admin.userId)
    assert.equal(events[0].envelope?.operation.origin, "platform_admin")
  }
})
