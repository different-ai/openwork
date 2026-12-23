import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq, inArray } from "@openwork-ee/den-db/drizzle"
import {
  AuditEventTable, ConnectorAccessRequestTable, ExternalMcpConnectionAccessGrantTable, ExternalMcpConnectionTable, OrganizationTable,
} from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, summary, text } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "self_hosted", DEN_AUDIT_SELF_HOSTED_ENABLED: "false" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const base = "/v1/mcp-connections/access-requests"
const adminQueue = `${base}?scope=admin`
const workspace = await den.createOrg(await den.signUp("Request Owner"), "Connector request workspace")
const requester = await den.newMember(workspace.owner, workspace.orgId, "Request Member")
const peer = await den.newMember(workspace.owner, workspace.orgId, "Request Peer")
const admin = await den.newMember(workspace.owner, workspace.orgId, "Request Admin", "admin")
const other = await den.createOrg(requester, "Other connector request workspace")
const owner = den.as(workspace.owner, workspace.orgId)
const manage = den.as(admin, workspace.orgId)
const member = den.as(requester, workspace.orgId)
const otherMember = den.as(peer, workspace.orgId)
const foreign = den.as(other.owner, other.orgId)
const organizationId = normalizeDenTypeId("organization", workspace.orgId)
const workspaceFilter = eq(ConnectorAccessRequestTable.organizationId, organizationId)

async function enable(orgId: string, enabled = true) {
  const result = await den.setFeature(orgId, "onboardingImprovement", enabled)
  assert.equal(result.status, 200, summary(result))
}

async function items(call: typeof owner, path: string) {
  const result = await call("GET", path)
  assert.equal(result.status, 200, summary(result))
  assert.match(result.headers.get("cache-control") ?? "", /no-store/)
  return list(field(result.body, "items"))
}

async function create(presetId: string, name: string, call = member) {
  const result = await call("POST", base, { presetId, name })
  assert.equal(result.status, 200, summary(result))
  return { id: text(field(result.body, "item", "id"), "connector access request ID"), item: field(result.body, "item") }
}

const decide = (id: string, action: "approve" | "decline", call = manage) => call("POST", `${base}/${id}/${action}`)

await enable(workspace.orgId, false)

test("requires a signed-in organization member and onboarding improvement", async () => {
  assert.equal((await den.request(null, "GET", base, { orgId: workspace.orgId })).status, 401)
  assert.equal((await member("GET", base)).status, 404)
  assert.equal((await manage("GET", adminQueue)).status, 404)
  assert.equal((await member("POST", base, { presetId: "microsoft-365", name: "Microsoft 365" })).status, 404)
  await enable(workspace.orgId)
  await enable(other.orgId)
  assert.equal((await den.request(peer.token, "GET", base, { orgId: other.orgId })).status, 404)
})

test("deduplicates concurrent requests, canonicalizes preset labels, and prevents forgery and tenant leaks", async () => {
  for (const input of [
    { presetId: "not-a-preset", name: "Test connector" },
    { presetId: "custom", name: "  " },
    { presetId: "custom", name: "bad\nname" },
    { presetId: "custom", name: "Test connector", requesterMemberId: peer.memberId },
    { presetId: "custom", name: "Test connector", status: "approved" },
  ]) assert.equal((await member("POST", base, input)).status, 400)
  const created = await Promise.all(Array.from({ length: 4 }, () => create("google-workspace", "Spoofed label")))
  const request = created[0]!
  for (const duplicate of created) assert.deepEqual(duplicate.item, request.item)
  assert.deepEqual({ ...request.item as object, createdAt: undefined }, {
    id: request.id, presetId: "google-workspace", name: "Google Workspace", requesterName: requester.name,
    requesterMemberId: normalizeDenTypeId("member", requester.memberId), status: "pending", createdAt: undefined,
  })
  assert.ok(Number.isFinite(Date.parse(text(field(request.item, "createdAt"), "timestamp"))))
  assert.deepEqual(await items(member, base), [request.item])
  assert.deepEqual(await items(otherMember, base), [])
  assert.deepEqual(await items(foreign, base), [])
  assert.deepEqual(await items(foreign, adminQueue), [])
  assert.deepEqual(await items(manage, adminQueue), [request.item])
  assert.deepEqual(await items(manage, base), [])
  assert.equal((await otherMember("GET", adminQueue)).status, 403)
  assert.equal((await decide(request.id, "approve", member)).status, 403)
  assert.equal((await decide(request.id, "decline", foreign)).status, 404)
  assert.equal((await decide("no-id", "approve")).status, 400)
  assert.equal((await member("GET", `${base}?scope=anything-else`)).status, 400)
})

test("one connector permission alone cannot list the queue or decide", async () => {
  const request = await create("google-workspace", "Google Workspace")
  for (const key of ["connections.view", "connections.manage"]) {
    const grantedMember = await den.newMember(workspace.owner, workspace.orgId, `Fixture ${key}`)
    const teamId = await den.createTeam(workspace.owner, workspace.orgId, `Fixture role ${key}`, [grantedMember.memberId])
    const result = await owner("POST", "/v1/permissions/sets", {
      name: `Fixture role ${key}`, teamIds: [teamId], permissions: [{ key, status: "allow" }],
    })
    assert.equal(result.status, 201, summary(result))
    const limited = den.as(grantedMember, workspace.orgId)
    const missing = key === "connections.view" ? "connections.manage" : "connections.view"
    for (const result of [await limited("GET", adminQueue), await decide(request.id, "approve", limited)]) {
      assert.equal(result.status, 403, summary(result))
      assert.equal(field(result.body, "requiredPermission"), missing)
    }
  }
})

test("decisions are terminal, race-safe, visible to members, and never grant connector access", async () => {
  const fixture = await create("microsoft-365", "Microsoft 365")
  const custom = await create("custom", " Team   Notes ")
  assert.deepEqual((await create("custom", "team notes")).item, custom.item)
  assert.notEqual((await create("custom", "Team Calendar")).id, custom.id)
  const before = async () => ({
    connections: await db.$primary.select().from(ExternalMcpConnectionTable),
    grants: await db.$primary.select().from(ExternalMcpConnectionAccessGrantTable),
  })
  const baseline = await before()
  const [approved, declined] = await Promise.all([decide(fixture.id, "approve"), decide(fixture.id, "decline")])
  assert.deepEqual([approved.status, declined.status].sort(), [200, 409])
  const winner = approved.status === 200 ? approved : declined
  const status = field(winner.body, "item", "status")
  const action = status === "approved" ? "approve" : "decline"
  assert.deepEqual((await decide(fixture.id, action)).body, winner.body)
  assert.deepEqual((await create("microsoft-365", "Rename retry")).item, field(winner.body, "item"))
  assert.equal((await decide(custom.id, "approve")).status, 200)
  const explicitlyDeclined = await create("custom", "Other Fixture")
  assert.equal((await decide(explicitlyDeclined.id, "decline")).status, 200)
  assert.deepEqual(await before(), baseline)
  assert.equal((await items(member, base)).find((item) => item.id === custom.id)?.status, "approved")
  assert.equal((await items(member, base)).find((item) => item.id === explicitlyDeclined.id)?.status, "declined")
  const queue = await items(manage, adminQueue)
  assert.equal(queue.find((item) => item.id === custom.id)?.status, "approved")
  assert.equal(queue.find((item) => item.id === explicitlyDeclined.id), undefined)
  await db.update(ConnectorAccessRequestTable).set({ decidedAt: new Date(Date.now() - 31 * 86_400_000) })
    .where(and(workspaceFilter, eq(ConnectorAccessRequestTable.id, custom.id)))
  assert.equal((await items(manage, adminQueue)).find((item) => item.id === custom.id), undefined)
  assert.equal((await items(member, base)).find((item) => item.id === custom.id)?.status, "approved")
})

test("member pages preserve order, hide other requests and reject invalid cursors", async () => {
  const all = await items(member, base)
  assert.ok(all.length > 1)
  const first = await member("GET", `${base}?limit=1`)
  const cursor = text(field(first.body, "nextCursor"), "next cursor")
  const rest = await member("GET", `${base}?cursor=${encodeURIComponent(cursor)}`)
  assert.deepEqual([...list(field(first.body, "items")), ...list(field(rest.body, "items"))], all)
  assert.equal(field(rest.body, "nextCursor"), null)
  assert.equal((await member("GET", `${base}?cursor=invalid`)).status, 400)
  assert.equal((await member("GET", `${base}?limit=0`)).status, 400)
})

test("captures each durable transition exactly once in the tenant audit log", async () => {
  await db.update(OrganizationTable).set({ metadata: { plan: { tier: "enterprise", source: "manual" } } })
    .where(eq(OrganizationTable.id, organizationId))
  const approved = await create("custom", "Audit Approval Fixture")
  await create("custom", "Audit Approval Fixture")
  const declined = await create("custom", "Audit Decline Fixture")
  for (const action of ["approve", "decline"] as const) {
    const id = action === "approve" ? approved.id : declined.id
    assert.equal((await decide(id, action)).status, 200)
    assert.equal((await decide(id, action)).status, 200)
  }
  const prefix = "mcp_connection.access_request."
  const names = ["create", "approve", "decline"].map((action) => `${prefix}${action}.record`)
  const events = await db.$primary.select({ action: AuditEventTable.action }).from(AuditEventTable).where(and(
    eq(AuditEventTable.org_id, organizationId), inArray(AuditEventTable.action, names),
  ))
  assert.deepEqual(events.map((row) => row.action).sort(), [names[0], names[0], names[1], names[2]].sort())
})
