import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuditEventTable } from "@openwork-ee/den-db/schema"
import { bootDen, field, list, text } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_FEATURE_PERSONAL_AGENTS: "false", DEN_AUDIT_SELF_HOSTED_ENABLED: "true" } })
after(() => den.close())
const { client, db } = await import("../../src/db.js")
if (!("getConnection" in client)) throw new Error("Member capability fixtures require isolated MySQL")
const admin = await den.signUp("Platform Admin", `platform-admin+${den.stamp}@example.test`)
const adminOrg = await den.createOrg(admin, "Admin workspace")
const org = await den.createOrg(await den.signUp("Owner"), "Feature workspace")
const target = await den.newMember(org.owner, org.orgId, "Selected member")
const peer = await den.newMember(org.owner, org.orgId, "Peer member")
const other = await den.createOrg(target, "Other workspace")
const token = await den.mintMcpToken(admin, adminOrg.orgId)
const ownerToken = await den.mintMcpToken(org.owner, org.orgId)
const setFeature = (organizationId: string, capability: string, enabled: boolean) => den.request(admin.token, "PUT", `/v1/admin/organizations/${organizationId}/capabilities`, { body: { capabilities: { [capability]: enabled } } })
const rollout = (killed: boolean) => den.request(admin.token, "PUT", "/v1/admin/features/browserDemonstrations", { body: { killed } })
const capabilityName = "admin:den_set_member_capability"
const input = (enabled: boolean | null) => ({ organizationId: org.orgId, memberId: target.memberId, capability: "browserDemonstrations", enabled })
const call = (args: Record<string, unknown>, caller = token) => den.callMcpTool(caller, "execute_capability", { name: capabilityName, body: args })
async function saved(enabled: boolean | null, extra: Record<string, unknown> = {}) {
  const result = await call({ ...input(enabled), ...extra })
  assert.equal(result.isError, false, result.raw)
  assert.equal(field(result.body, "ok"), true, result.raw)
  return result.body
}
async function feature(caller: string, orgId = org.orgId) {
  const result = await den.request(caller, "GET", "/v1/org", { orgId })
  assert.equal(result.status, 200, result.text)
  return field(result.body, "features", "browserDemonstrations")
}
async function direct(caller: string | null, args: Record<string, unknown>, method = "tools/call") {
  const response = await den.request(caller, "POST", "/mcp/admin", {
    headers: { accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method, params: method === "tools/call" ? { name: "den_set_member_capability", arguments: args } : {} },
  })
  const line = response.text.split("\n").find((entry) => entry.startsWith("data:"))
  const envelope: unknown = line ? JSON.parse(line.slice(5)) : response.body
  return { ...response, result: field(envelope, "result") }
}

test("platform admins discover the member tool and its required nullable input schema", async () => {
  const result = await den.callMcpTool(token, "search_capabilities", { query: "den_set_member_capability", type: "admin", limit: 20 })
  assert.equal(result.isError, false, result.raw)
  const match = list(field(result.body, "matches")).find((entry) => entry.name === capabilityName)
  assert.ok(match, result.raw)
  assert.deepEqual(field(match, "argumentsSchema", "required"), ["organizationId", "memberId", "capability", "enabled"])
  assert.deepEqual(field(match, "argumentsSchema", "properties", "enabled", "type"), ["boolean", "null"])
  const tools = await direct(token, {}, "tools/list")
  assert.equal(tools.status, 200, tools.text)
  assert.ok(list(field(tools.result, "tools")).some((tool) => tool.name === "den_set_member_capability"))
  const hidden = await den.callMcpTool(ownerToken, "search_capabilities", { query: "den_set_member_capability", type: "admin" })
  assert.deepEqual(field(hidden.body, "matches"), [])
})

test("platform admin authentication and mcp:write are required on both MCP paths", async () => {
  const denied = await call(input(true), ownerToken)
  assert.equal(denied.isError, true, denied.raw)
  assert.equal(field(denied.body, "error"), "unknown_capability")
  assert.equal((await direct(ownerToken, input(true))).status, 403)
  assert.equal((await direct(null, input(true))).status, 401)
  const issued = await den.request(admin.token, "POST", "/v1/mcp/token", { orgId: adminOrg.orgId, body: { scopes: ["mcp:read"] } })
  assert.equal(issued.status, 200, issued.text)
  const readToken = text(field(issued.body, "token"), "read-scoped token")
  const scoped = await call(input(true), readToken)
  assert.equal(scoped.isError, true, scoped.raw)
  assert.equal(field(scoped.body, "error"), "insufficient_mcp_scope")
  const scopedDirect = await direct(readToken, input(true))
  assert.equal(field(scopedDirect.result, "isError"), true, scopedDirect.text)
  assert.match(scopedDirect.text, /insufficient_mcp_scope/)
  const [rows] = await client.execute("SELECT * FROM member_feature WHERE member_id = ?", [target.memberId])
  assert.deepEqual(rows, [])
})

test("true, false and null affect only the selected membership, not the org, peer or other org", async () => {
  assert.equal((await setFeature(org.orgId, "browserDemonstrations", false)).status, 200)
  assert.equal((await setFeature(other.orgId, "browserDemonstrations", false)).status, 200)
  const enabled = await saved(true)
  assert.equal(field(enabled, "enabled"), true)
  assert.equal(field(enabled, "override"), true)
  assert.equal(field(enabled, "source"), "member")
  assert.equal(field(enabled, "everyone"), false)
  assert.equal(field(enabled, "inherited", "enabled"), false)
  assert.equal(field(enabled, "inherited", "source"), "override")
  assert.equal(await feature(target.token), true)
  assert.equal(await feature(peer.token), false)
  assert.equal(await feature(org.owner.token), false)
  assert.equal(await feature(target.token, other.orgId), false)
  const reset = await saved(null)
  assert.equal(field(reset, "enabled"), false)
  assert.equal(field(reset, "override"), null)
  assert.equal(field(reset, "source"), "override")
  assert.equal(await feature(target.token), false)
  assert.equal((await setFeature(org.orgId, "browserDemonstrations", true)).status, 200)
  const disabled = await saved(false)
  assert.equal(field(disabled, "enabled"), false)
  assert.equal(field(disabled, "override"), false)
  assert.equal(field(disabled, "everyone"), true)
  assert.equal(await feature(target.token), false)
  assert.equal(await feature(peer.token), true)
  const directReset = await direct(token, input(null))
  assert.notEqual(field(directReset.result, "isError"), true, directReset.text)
  assert.match(directReset.text, /override/)
  assert.equal(await feature(target.token), true)
  const [orgRows] = await client.execute("SELECT enabled FROM organization_feature WHERE organization_id = ? AND feature_key = 'browserDemonstrations'", [org.orgId])
  assert.deepEqual(orgRows, [{ enabled: 1 }])
  const [memberRows] = await client.execute("SELECT * FROM member_feature WHERE member_id IN (?, ?)", [target.memberId, peer.memberId])
  assert.deepEqual(memberRows, [])
})

test("reset inherits the deployment rollout when there is no org override", async () => {
  assert.equal((await den.request(admin.token, "PUT", `/v1/admin/organizations/${org.orgId}/capabilities`, { body: { capabilities: { browserDemonstrations: null } } })).status, 200)
  assert.equal((await den.request(admin.token, "PUT", "/v1/admin/features/browserDemonstrations", { body: { enabled: true } })).status, 200)
  const disabled = await saved(false)
  assert.equal(field(disabled, "enabled"), false)
  assert.equal(field(disabled, "inherited", "enabled"), true)
  const reset = await saved(null)
  assert.equal(field(reset, "enabled"), true)
  assert.equal(field(reset, "source"), "everyone")
  assert.equal(field(reset, "override"), null)
  assert.equal(field(reset, "inherited", "source"), "everyone")
  assert.equal((await setFeature(org.orgId, "browserDemonstrations", true)).status, 200)
})

test("kill switches and operator locks outrank the stored member and org overrides", async () => {
  assert.equal((await rollout(true)).status, 200)
  try {
    const killed = await saved(true)
    assert.equal(field(killed, "enabled"), false)
    assert.equal(field(killed, "override"), true)
    assert.equal(field(killed, "killed"), true)
    assert.equal(field(killed, "source"), "killed")
    assert.equal(field(killed, "overrideApplies"), false)
    assert.equal(await feature(target.token), false)
  } finally {
    assert.equal((await rollout(false)).status, 200)
  }
  const locked = await saved(true, { capability: "personalAgents" })
  assert.equal(field(locked, "enabled"), false)
  assert.equal(field(locked, "override"), true)
  assert.equal(field(locked, "source"), "lock")
  assert.equal(field(locked, "lock"), false)
  assert.equal(field(locked, "overrideApplies"), false)
  await saved(null, { capability: "personalAgents" })
  await saved(null)
})

test("unavailable features reject true and false but permit null to clear a stale override", async () => {
  for (const value of [true, false]) {
    const rejected = await call({ ...input(value), capability: "workbotConfiguredEntry" })
    assert.equal(rejected.isError, true, rejected.raw)
    assert.match(rejected.text, /not part of this deployment/)
  }
  await client.execute("INSERT INTO member_feature (member_id, feature_key, enabled) VALUES (?, 'workbotConfiguredEntry', true)", [target.memberId])
  const reset = await saved(null, { capability: "workbotConfiguredEntry" })
  assert.equal(field(reset, "source"), "unavailable")
  assert.equal(field(reset, "enabled"), false)
  assert.equal(field(reset, "override"), null)
  const [rows] = await client.execute("SELECT * FROM member_feature WHERE member_id = ? AND feature_key = 'workbotConfiguredEntry'", [target.memberId])
  assert.deepEqual(rows, [])
})

test("organization policy features direct writes to the org tool and allow member cleanup", async () => {
  for (const capability of ["bedrockGuardrails", "toolPermissions"]) {
    for (const enabled of [true, false]) {
      const rejected = await call({ ...input(enabled), capability })
      assert.equal(rejected.isError, true, rejected.raw)
      assert.match(rejected.text, /organization policy.*den_set_org_capability/)
    }
    assert.equal((await setFeature(org.orgId, capability, true)).status, 200)
    await client.execute("INSERT INTO member_feature (member_id, feature_key, enabled) VALUES (?, ?, false)", [target.memberId, capability])
    const reset = await saved(null, { capability })
    assert.equal(field(reset, "enabled"), true)
    assert.equal(field(reset, "override"), null)
    assert.equal(field(reset, "source"), "override")
    assert.equal(field(reset, "inherited", "enabled"), true)
  }
})

test("malformed IDs, unknown keys, missing enabled and non-boolean settings are rejected", async () => {
  for (const extra of [
    { organizationId: "invalid" }, { organizationId: "org_invalid" }, { memberId: "om_invalid" },
    { memberId: target.userId }, { capability: "unknownFeature" }, { enabled: "true" },
  ]) {
    const result = await call({ ...input(true), ...extra })
    assert.equal(result.isError, true, result.raw)
  }
  const result = await call({ organizationId: org.orgId, memberId: target.memberId, capability: "browserDemonstrations" })
  assert.equal(result.isError, true, result.raw)
})

test("missing, foreign, pending, removed and setup-agent memberships cannot receive overrides", async () => {
  const pendingId = createDenTypeId("member")
  await client.execute("INSERT INTO member (id, organization_id, role) VALUES (?, ?, 'member')", [pendingId, org.orgId])
  const removed = await den.newMember(org.owner, org.orgId, "Removed member")
  const setup = await den.newMember(org.owner, org.orgId, "Setup member")
  await client.execute("UPDATE member SET removed_at = NOW(3) WHERE id = ?", [removed.memberId])
  await client.execute("UPDATE member SET is_setup_agent = true WHERE id = ?", [setup.memberId])
  for (const memberId of [createDenTypeId("member"), other.owner.memberId, pendingId, removed.memberId, setup.memberId]) {
    const result = await call({ ...input(true), memberId })
    assert.equal(result.isError, true, result.raw)
    assert.match(result.text, /Active organization member not found/)
    const [rows] = await client.execute("SELECT * FROM member_feature WHERE member_id = ?", [memberId])
    assert.deepEqual(rows, [])
  }
  const missingOrg = await call({ ...input(true), organizationId: createDenTypeId("organization") })
  assert.equal(missingOrg.isError, true, missingOrg.raw)
  assert.match(missingOrg.text, /No organization found/)
})

test("writes and resets record the platform admin actor, target tenant and member feature history", async () => {
  await saved(true)
  await saved(false)
  await saved(null)
  const [history] = await client.execute("SELECT action, changed_by_user_id FROM feature_change WHERE organization_id = ? AND member_id = ? AND feature_key = 'browserDemonstrations' ORDER BY id DESC LIMIT 3", [org.orgId, target.memberId])
  assert.deepEqual(history, ["reset", "off", "on"].map((action) => ({ action, changed_by_user_id: admin.userId })))
  const audits = await db.select({ envelope: AuditEventTable.envelope }).from(AuditEventTable)
    .where(eq(AuditEventTable.action, "organization.member.capability.set.succeeded"))
  assert.ok(audits.length >= 3)
  for (const { envelope } of audits) {
    assert.equal(envelope?.organizationId, org.orgId)
    assert.equal(envelope?.actor.type, "user")
    assert.equal(envelope?.actor.id, admin.userId)
    assert.equal(field(envelope?.actor, "memberId"), undefined)
    assert.equal(envelope?.operation.origin, "platform_admin")
  }
})
