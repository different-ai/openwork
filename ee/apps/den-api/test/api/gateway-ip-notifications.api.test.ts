import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen } from "./harness.js"
import { recipients } from "../../src/gateway-ip-notifications.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())

test("only settings editors see contacts; rollout, isolation, validation and removal", async () => {
  const owner = await den.signUp("Platform Admin", `platform-admin+${den.stamp}@example.test`)
  const { orgId, owner: membership } = await den.createOrg(owner, "First workspace")
  const member = await den.newMember(owner, orgId, "Member")
  const other = await den.createOrg(owner, "Second workspace")
  const path = "/v1/org/gateway-ip-notifications"
  const get = (id = orgId) => den.request(owner.token, "GET", path, { orgId: id })
  const save = (contacts: string[], notifyAdmins = false) => den.request(owner.token, "PUT", path, { orgId, body: { contacts, notifyAdmins } })
  const rollout = async (id: string, enabled: boolean) => {
    const result = await den.request(owner.token, "PUT", `/v1/admin/organizations/${id}/capabilities`, { body: { capabilities: { gatewayIpNotifications: enabled } } })
    assert.equal(result.status, 200)
  }
  assert.equal((await get()).status, 404)
  assert.equal((await save([], true)).status, 404)
  await rollout(orgId, true)
  await rollout(other.orgId, true)
  const defaults = { notifyAdmins: true, contacts: [] }
  assert.deepEqual((await get()).body, defaults)
  for (const contacts of [[], ["not an email"], ["a@example.com", "A@example.com"], Array.from({ length: 11 }, (_, i) => `${i}@example.com`)]) {
    assert.equal((await save(contacts)).status, 400)
  }
  assert.equal((await save([" Network@example.com "])).status, 200)
  assert.deepEqual((await get()).body, { notifyAdmins: false, contacts: ["network@example.com"] })
  assert.deepEqual((await get(other.orgId)).body, defaults)
  assert.equal((await den.request(member.token, "GET", path, { orgId })).status, 403)
  assert.equal((await den.request(member.token, "PUT", path, { orgId, body: defaults })).status, 403)
  assert.doesNotMatch(JSON.stringify((await den.request(member.token, "GET", "/v1/org", { orgId })).body), /network@example.com|gatewayIpContacts/)
  const { gatewayIpNotice } = await import("../../scripts/gateway-ip-notice.js")
  const { db } = await import("../../src/db.js")
  const { GatewayProviderTable, LifecycleEmailTable } = await import("@openwork-ee/den-db/schema")
  const { normalizeDenTypeId, createDenTypeId } = await import("@openwork-ee/utils/typeid")
  const args = ["--date", "2027-01-31", "--phase", "planned", "--org", orgId]
  await assert.rejects(gatewayIpNotice(args), /active organization/)
  await db.insert(GatewayProviderTable).values({
    id: createDenTypeId("inferenceProvider"), organization_id: normalizeDenTypeId("organization", orgId),
    created_by_org_membership_id: normalizeDenTypeId("member", membership.memberId),
    name: "Demo", provider_id: "openai", provider_config: {}, settings: {},
  })
  const preview = await gatewayIpNotice(args)
  assert.equal(preview?.count, 1)
  assert.equal((await save(["other@example.com"])).status, 200)
  await assert.rejects(gatewayIpNotice([...args, "--send", preview!.approval]), /Preview recipients/)
  assert.equal((await db.select().from(LifecycleEmailTable)).filter(row => row.kind.startsWith("gateway_ip_")).length, 0)
  await rollout(orgId, false)
  await assert.rejects(gatewayIpNotice(args), /rollout disabled/)
  assert.equal((await get()).status, 404)
  await rollout(orgId, true)
  assert.equal((await save([], true)).status, 200)
  assert.deepEqual((await get()).body, defaults)
})

test("deduplicate aliases and exclude ordinary members", () => {
  const people = ["owner", "admin", "super-admin", "member"].map(role => ({ role, email: `${role}@example.com` }))
  const contacts = ["ADMIN@example.com", "team@example.com"]
  assert.deepEqual(recipients({ notifyAdmins: true, contacts }, people), ["admin@example.com", "owner@example.com", "super-admin@example.com", "team@example.com"])
  assert.deepEqual(recipients({ notifyAdmins: false, contacts }, people), ["admin@example.com", "team@example.com"])
})
