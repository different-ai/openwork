import assert from "node:assert/strict"
import { beforeEach, mock, test } from "node:test"
import { AuthUserTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId } from "@openwork-ee/utils/typeid"

const actor = {
  organizationId: createDenTypeId("organization"),
  userId: createDenTypeId("user"),
  memberId: createDenTypeId("member"),
}
const member = { organizationId: actor.organizationId, memberId: actor.memberId }
const signal = new AbortController().signal
const user = { id: actor.userId, name: "Member", email: "member@example.test" }
const select = mock.fn((_fields: unknown) => ({
  from: (_table: unknown) => ({ where: (_condition: unknown) => ({ limit: async (_limit: number) => [user] }) }),
}))
const database = { select }
const enabled = mock.fn(async (_organizationId: string, _feature: string, _options: unknown) => true)
const computers = mock.fn(async (_member: typeof member) => ({ computers: [
  { id: "mine", label: "My computer", reach: { outcome: "allow" }, externalId: "provider-id" },
  { id: "off", label: "Unavailable", reach: { outcome: "refuse" } },
] }))
const agents = mock.fn(async (_member: typeof member, _filter: unknown, _limit: number, _fresh: boolean) => [
  { agent: { id: "accessible", name: "Notes agent", owner_member_id: "another-member" }, role: "collaborator" },
])
const check = mock.fn(async () => {})

mock.module(new URL("../src/db.ts", import.meta.url), { exports: { db: { $primary: database } } })
mock.module(new URL("../src/features.ts", import.meta.url), { exports: { organizationFeatureEnabled: enabled } })
mock.module(new URL("../src/computers/member.ts", import.meta.url), { exports: { listMemberComputers: computers } })
mock.module(new URL("../src/personal-agents/access.ts", import.meta.url), { exports: { personalAgentAccessRows: agents } })

const { currentUser, listComputers, listAgents } = await import("../src/modules/inventory.js")

beforeEach(() => {
  for (const fn of [select, enabled, computers, agents, check]) fn.mock.resetCalls()
})

test("projects the current user without email or session data", async () => {
  assert.deepEqual(await currentUser(actor, {}, signal, check), { id: actor.userId, name: "Member" })
  assert.deepEqual(select.mock.calls[0]?.arguments, [{ id: AuthUserTable.id, name: AuthUserTable.name }])
  assert.equal(check.mock.callCount(), 2)
})

test("projects only reachable computers and member-accessible agents", async () => {
  assert.deepEqual(await listComputers(actor, {}, signal, check), { computers: [{ id: "mine", name: "My computer" }] })
  assert.deepEqual(await listAgents(actor, {}, signal, check), { agents: [{ id: "accessible", name: "Notes agent" }] })
  assert.deepEqual(computers.mock.calls[0]?.arguments, [member])
  assert.deepEqual(agents.mock.calls[0]?.arguments[0], member)
  assert.equal(agents.mock.calls[0]?.arguments[3], true)
  assert.deepEqual(enabled.mock.calls.map((call) => call.arguments), [
    [actor.organizationId, "computers", { userId: actor.userId, database }],
    [actor.organizationId, "personalAgents", { userId: actor.userId, database }],
  ])
})

test("never reads inventory when the corresponding member feature is disabled", async () => {
  enabled.mock.mockImplementationOnce(async () => false)
  await assert.rejects(listComputers(actor, {}, signal, check), /module_inventory_feature_disabled/)
  enabled.mock.mockImplementationOnce(async () => false)
  await assert.rejects(listAgents(actor, {}, signal, check), /module_inventory_feature_disabled/)
  assert.equal(computers.mock.callCount(), 0)
  assert.equal(agents.mock.callCount(), 0)
})

test("rejects caller-supplied identity and checks revocation before and after reads", async () => {
  await assert.rejects(listComputers(actor, { memberId: "other" }, signal, check), /module_inventory_invalid_arguments/)
  const revoked = new Error("revoked")
  check.mock.mockImplementationOnce(async () => { throw revoked })
  await assert.rejects(listComputers(actor, {}, signal, check), revoked)
  assert.equal(enabled.mock.callCount(), 0)
  assert.equal(computers.mock.callCount(), 0)
  let checks = 0
  await assert.rejects(listAgents(actor, {}, signal, async () => { if (++checks === 2) throw revoked }), revoked)
  assert.equal(agents.mock.callCount(), 1)
})

test("does not read inventory after cancellation", async () => {
  const controller = new AbortController()
  await assert.rejects(listComputers(actor, {}, controller.signal, async () => controller.abort()), { name: "AbortError" })
  assert.equal(enabled.mock.callCount(), 0)
  assert.equal(computers.mock.callCount(), 0)
})
