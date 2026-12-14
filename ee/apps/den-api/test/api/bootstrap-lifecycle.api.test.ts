import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq, inArray } from "@openwork-ee/den-db/drizzle"
import { MemberTable, WorkspaceBootstrapTable } from "@openwork-ee/den-db/schema"
import { gatewayBearerKey } from "@openwork-ee/utils/gateway-bearer-key"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, summary, text } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { db } = await import("../../src/db.js")
const { exchangePreclaimAssertion, preclaimActionAllowed } = await import("../../src/workspace-preclaim.js")

async function bootstrap() {
  const result = await den.request(null, "POST", "/v1/bootstrap/workspace", { body: { workspaceName: "Fixture workspace" } })
  assert.equal(result.status, 200, summary(result))
  const id = normalizeDenTypeId("workspaceBootstrap", text(field(result.body, "setup", "id"), "bootstrap id"))
  const token = text(list(field(result.body, "claimLinks"))[0]?.token, "claim token")
  const assertion = text(field(result.body, "identity", "assertion"), "assertion")
  return { id, token, assertion }
}

test("provisional agents cannot read organization or worker lists, but can read setup content", async () => {
  const allowed = (method: string, path: string) => preclaimActionAllowed({ method, path, readJson: async () => null })
  for (const method of ["GET", "HEAD"]) {
    assert.equal(await allowed(method, "/v1/me/orgs"), false)
    assert.equal(await allowed(method, "/v1/workers"), false)
    assert.equal(await allowed(method, "/v1/config-objects"), true)
  }
})

test("multi-org claim retires all memberships and Gateway access of the setup identity", async (t) => {
  const { client } = await import("../../../gateway/src/db.js")
  if ("end" in client) t.after(() => client.end())
  const { findActiveGatewayKey } = await import("../../../gateway/src/keys.js")
  const { ensureMemberGatewayKey } = await import("../../src/gateway-keys.js")
  const owner = await den.signUp("Fixture owner")
  const other = await den.createOrg(owner, "Other fixture workspace")
  const { id, token, assertion } = await bootstrap()
  assert.equal((await exchangePreclaimAssertion(assertion)).ok, true)

  const [row] = await db.select().from(WorkspaceBootstrapTable).where(eq(WorkspaceBootstrapTable.id, id))
  assert.ok(row?.agentUserId)
  const extraId = createDenTypeId("member")
  const organizationId = normalizeDenTypeId("organization", other.orgId)
  await db.insert(MemberTable).values({ id: extraId, organizationId, userId: row.agentUserId })
  const setupKey = gatewayBearerKey(await ensureMemberGatewayKey({ organizationId, memberId: extraId }))
  const humanId = normalizeDenTypeId("member", other.owner.memberId)
  const humanKey = gatewayBearerKey(await ensureMemberGatewayKey({ organizationId, memberId: humanId }))
  assert.equal((await findActiveGatewayKey(setupKey))?.org_membership_id, extraId)

  const result = await den.request(owner.token, "POST", "/v1/bootstrap/claims/accept", { body: { token } })
  assert.equal(result.status, 200, summary(result))
  const memberships = await db.select().from(MemberTable).where(inArray(MemberTable.id, [row.setupMemberId, extraId]))
  assert.equal(memberships.length, 2)
  for (const membership of memberships) {
    assert.ok(membership.removedAt instanceof Date)
    assert.equal(membership.userId, null)
  }
  const [human] = await db.select().from(MemberTable).where(eq(MemberTable.id, humanId))
  assert.equal(human?.removedAt, null)
  assert.equal(human?.userId, normalizeDenTypeId("user", owner.userId))
  assert.equal(await findActiveGatewayKey(setupKey), null)
  assert.equal((await findActiveGatewayKey(humanKey))?.org_membership_id, humanId)
})

test("legacy links require a provisional, unexpired workspace as well as a valid token", async () => {
  const owner = await den.signUp("Fixture claimant")
  for (const state of [{ status: "claimed" }, { expiresAt: new Date("2020-01-01T00:00:00.000Z") }]) {
    const { id, token } = await bootstrap()
    await db.update(WorkspaceBootstrapTable).set(state).where(eq(WorkspaceBootstrapTable.id, id))
    const result = await den.request(owner.token, "POST", "/v1/bootstrap/claims/accept", { body: { token } })
    assert.equal(result.status, 404, summary(result))
    assert.equal(field(result.body, "error"), "claim_not_found")
  }
})

test("short codes require a provisional, unexpired workspace", async () => {
  const owner = await den.signUp("Short code claimant")
  async function issueCode() {
    const { id, assertion } = await bootstrap()
    const issued = await den.request(null, "POST", `/v1/bootstrap/workspace/${id}/claim`, {
      headers: { authorization: `Bearer ${assertion}` },
    })
    assert.equal(issued.status, 200, summary(issued))
    return { id, userCode: text(field(issued.body, "user_code"), "user code") }
  }
  const accept = (userCode: string) => den.request(owner.token, "POST", "/v1/bootstrap/claim-codes/accept", { body: { userCode } })

  const valid = await issueCode()
  const accepted = await accept(valid.userCode)
  assert.equal(accepted.status, 200, summary(accepted))
  assert.equal(field(accepted.body, "organization", "role"), "owner")
  const [claimed] = await db.select().from(WorkspaceBootstrapTable).where(eq(WorkspaceBootstrapTable.id, valid.id))
  assert.equal(claimed?.status, "claimed")

  const invalid = await issueCode()
  const [pending] = await db.select().from(WorkspaceBootstrapTable).where(eq(WorkspaceBootstrapTable.id, invalid.id))
  assert.ok(pending)
  for (const state of [{ expiresAt: new Date("2020-01-01T00:00:00.000Z") }, { status: "claimed", expiresAt: pending.expiresAt }]) {
    await db.update(WorkspaceBootstrapTable).set(state).where(eq(WorkspaceBootstrapTable.id, invalid.id))
    const rejected = await accept(invalid.userCode)
    assert.equal(rejected.status, 404, summary(rejected))
    assert.equal(field(rejected.body, "error"), "invalid_user_code")
  }
})
