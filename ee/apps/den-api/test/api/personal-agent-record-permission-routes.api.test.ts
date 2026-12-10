import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, asc, eq } from "@openwork-ee/den-db/drizzle"
import { AuthSessionTable, PersonalAgentEventTable, RecordPermissionTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import {
  personalAgentDetailSchema,
  personalAgentRecordPermissionListSchema,
  personalAgentRecordPermissionResponseSchema,
  type GrantPersonalAgentRecordPermission,
  type PersonalAgentRecordPermission,
} from "@openwork/types/den/personal-agents"
import { bootDen, field, summary, text, type Call } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana"), "Acme")
const asDana = den.as(dana, orgId)
const agents = "/v1/personal-agents"
const organizationId = normalizeDenTypeId("organization", orgId)
const oneDay = 24 * 60 * 60_000

async function expectStatus(pending: Promise<Call>, status: number) {
  const result = await pending
  assert.equal(result.status, status, summary(result))
  return result.body
}

await expectStatus(den.setFeature(orgId, "personalAgents", true), 200)

async function createAgent(name = "Morning Brief", caller = asDana) {
  const body = await expectStatus(caller("POST", agents, { name, brief: "Summarize the morning notes." }), 201)
  return personalAgentDetailSchema.parse(body).agent
}

function permissionPath(agentId: string) {
  return `${agents}/${agentId}/record-permissions`
}

function routineGrant(agentId: string): GrantPersonalAgentRecordPermission {
  return { recordKind: "agent_routines", subject: { kind: "agent", id: agentId }, access: "write", asksFirst: false }
}

async function permissions(agentId: string, caller = asDana) {
  const body = await expectStatus(caller("GET", permissionPath(agentId)), 200)
  return personalAgentRecordPermissionListSchema.parse(body).permissions
}

async function grant(agentId: string, overrides: Partial<GrantPersonalAgentRecordPermission> = {}) {
  const body = await expectStatus(asDana("POST", permissionPath(agentId), { ...routineGrant(agentId), ...overrides }), 200)
  return personalAgentRecordPermissionResponseSchema.parse(body).permission
}

async function revoke(agentId: string, permissionId: string) {
  const body = await expectStatus(asDana("DELETE", `${permissionPath(agentId)}/${permissionId}`), 200)
  return personalAgentRecordPermissionResponseSchema.parse(body).permission
}

async function reset(agentId: string) {
  const body = await expectStatus(asDana("POST", `${permissionPath(agentId)}/reset`), 200)
  return personalAgentRecordPermissionListSchema.parse(body).permissions
}

async function rows(agentId: string, currentOrganizationId = organizationId) {
  return db.$primary.select().from(RecordPermissionTable).where(and(
    eq(RecordPermissionTable.organizationId, currentOrganizationId),
    eq(RecordPermissionTable.recordId, agentId),
  )).orderBy(asc(RecordPermissionTable.id))
}

function assertRemoved(row: (typeof RecordPermissionTable.$inferSelect) | undefined) {
  assert.ok(row?.removedAt instanceof Date, "permission should have a removal timestamp")
  assert.equal(row.removedByOrgMembershipId, dana.memberId)
}

function assertStarters(actual: PersonalAgentRecordPermission[], agent: { id: string; name: string }) {
  const template = [
    ["agent", "read", false],
    ["agent", "write", false],
    ["agent_brief", "read", false],
    ["agent_brief", "write", true],
    ["agent_routines", "read", false],
    ["agent_routines", "write", true],
    ["agent_memory", "read", false],
    ["agent_memory", "write", false],
    ["agent_history", "read", false],
  ] as const
  assert.deepEqual(actual.map(({ id: _id, createdAt: _createdAt, ...permission }) => permission),
    template.map(([recordKind, access, asksFirst]) => ({
      agentId: agent.id,
      recordKind,
      subject: { kind: "agent", id: agent.id, name: agent.name },
      access,
      asksFirst,
      once: false,
      expiresAt: null,
      source: "starter",
      createdBy: { memberId: dana.memberId, name: "Dana" },
    })))
}

function permissionRoutes(agentId: string, permissionId: string) {
  const path = permissionPath(agentId)
  return [
    ["GET", path, undefined],
    ["POST", path, routineGrant(agentId)],
    ["DELETE", `${path}/${permissionId}`, undefined],
    ["POST", `${path}/reset`, undefined],
  ] as const
}

async function expectError(pending: Promise<Call>, status: number, error: string, label: string) {
  const result = await pending
  assert.deepEqual([result.status, field(result.body, "error")], [status, error], `${label}: ${summary(result)}`)
  return result.body
}

test("a new agent and its copy each get their own starter permissions in order", async () => {
  const agent = await createAgent()
  const original = await permissions(agent.id)
  assertStarters(original, { id: agent.id, name: "Morning Brief" })
  assert.deepEqual((await rows(agent.id)).map((row) => row.id).sort(), original.map((row) => row.id).sort())

  await grant(agent.id)
  const copy = personalAgentDetailSchema.parse(await expectStatus(asDana("POST", `${agents}/${agent.id}/duplicate`), 201)).agent
  assert.notEqual(copy.id, agent.id)
  assert.notEqual(copy.name, agent.name)
  const copied = await permissions(copy.id)
  assertStarters(copied, copy)
  assert.deepEqual((await rows(copy.id)).map((row) => row.id).sort(), copied.map((row) => row.id).sort())
})

test("an owner replaces a routine permission without deleting its history", async () => {
  const agent = await createAgent()
  const before = await permissions(agent.id)
  const previous = before.find((row) => row.recordKind === "agent_routines" && row.access === "write")
  assert.ok(previous)
  assert.equal(previous.asksFirst, true)

  const granted = await grant(agent.id)
  assert.notEqual(granted.id, previous.id)
  assert.deepEqual(granted, { ...previous, id: granted.id, createdAt: granted.createdAt, source: "person", asksFirst: false })
  assert.deepEqual(await permissions(agent.id), before.map((row) => row.id === previous.id ? granted : row))

  const history = await rows(agent.id)
  assert.equal(history.length, 10)
  assertRemoved(history.find((row) => row.id === previous.id))
  const replacement = history.find((row) => row.id === granted.id)
  assert.ok(replacement)
  assert.deepEqual([replacement.source, replacement.asksFirst, replacement.removedAt], ["person", false, null])
})

test("one time grants and grants with an end date appear in the list", async () => {
  const agent = await createAgent()
  const expiresAt = new Date(Date.now() + oneDay).toISOString()
  const once = await grant(agent.id, { once: true })
  const dated = await grant(agent.id, { recordKind: "agent_brief", expiresAt })
  const current = await permissions(agent.id)
  const onceRow = current.find((row) => row.id === once.id)
  const datedRow = current.find((row) => row.id === dated.id)
  assert.deepEqual(onceRow, once)
  assert.deepEqual(datedRow, dated)
  assert.deepEqual([onceRow?.once, onceRow?.expiresAt], [true, null])
  assert.deepEqual([datedRow?.once, datedRow?.expiresAt], [false, expiresAt])
})

test("invalid grants leave the active list and its history unchanged", async () => {
  const agent = await createAgent()
  const other = await createAgent("Weekly Brief")
  const priya = await den.newMember(dana, orgId, "Priya Nair")
  const teamId = await den.createTeam(dana, orgId, "Brief team", [priya.memberId])
  const original = await permissions(agent.id)
  const history = await rows(agent.id)
  const expiresAt = new Date(Date.now() + oneDay).toISOString()
  const unsupported = "record_permission_subject_unsupported"
  const invalid = "record_permission_invalid"
  for (const [label, patch, error] of [
    ["member subject", { subject: { kind: "member", id: priya.memberId } }, unsupported],
    ["team subject", { subject: { kind: "team", id: teamId } }, unsupported],
    ["another agent as subject", { subject: { kind: "agent", id: other.id } }, unsupported],
    ["once with an end date", { once: true, expiresAt }, invalid],
    ["past end date", { expiresAt: new Date(Date.now() - oneDay).toISOString() }, invalid],
    ["read with asks first", { access: "read", asksFirst: true }, invalid],
    ["read with once", { access: "read", once: true }, invalid],
    ["unknown record kind", { recordKind: "unknown" }, "invalid_request"],
    ["unknown body key", { extra: true }, "invalid_request"],
    ["unknown subject key", { subject: { kind: "agent", id: agent.id, extra: true } }, "invalid_request"],
    ["write with asks first and once", { access: "write", asksFirst: true, once: true }, invalid],
    ["end date outside MySQL timestamp range", { expiresAt: "2040-01-01T00:00:00.000Z" }, invalid],
  ] as const) {
    const response = await expectError(asDana("POST", permissionPath(agent.id), { ...routineGrant(agent.id), ...patch }), 400, error, label)
    if (error === unsupported) {
      assert.equal(field(response, "message"), "For now a permission on an agent's records can only be given to that agent itself.", label)
    }
    assert.deepEqual(await permissions(agent.id), original, label)
    assert.deepEqual(await rows(agent.id), history, label)
  }
})

test("a 2037 end date is accepted and listed at the exact instant", async () => {
  const agent = await createAgent()
  const expiresAt = "2037-06-01T00:00:00.000Z"
  const dated = await grant(agent.id, { expiresAt })
  assert.equal(dated.expiresAt, expiresAt)
  assert.deepEqual((await permissions(agent.id)).find((row) => row.id === dated.id), dated)
})

test("tools budget sharing permissions and where the agent runs cannot be granted", async () => {
  const agent = await createAgent()
  const before = await permissions(agent.id)
  for (const recordKind of ["agent_tools", "agent_budget", "agent_sharing", "agent_permissions", "agent_execution_target"]) {
    await expectError(asDana("POST", permissionPath(agent.id), { ...routineGrant(agent.id), recordKind }), 400, "invalid_request", recordKind)
  }
  assert.deepEqual(await permissions(agent.id), before)
})

test("managers and collaborators can list but cannot change record permissions", async () => {
  const agent = await createAgent()
  const sam = await den.newMember(dana, orgId, "Sam Okafor")
  const priya = await den.newMember(dana, orgId, "Priya Patel")
  const before = await permissions(agent.id)
  const history = await rows(agent.id)
  const [first] = before
  assert.ok(first)
  for (const [member, role] of [[sam, "manager"], [priya, "collaborator"]] as const) {
    await expectStatus(asDana("PUT", `${agents}/${agent.id}/shares/${member.memberId}`, { role }), 200)
    const caller = den.as(member, orgId)
    assert.deepEqual(await permissions(agent.id, caller), before)
    for (const [method, path, body] of permissionRoutes(agent.id, first.id)) {
      if (method === "GET") continue
      const label = `${role} ${method} ${path}`
      const response = await expectError(caller(method, path, body), 403, "personal_agent_forbidden", label)
      assert.equal(field(response, "message"), "Only the owner can change what this agent may do to its own records.", label)
    }
  }
  assert.deepEqual(await permissions(agent.id), before)
  assert.deepEqual(await rows(agent.id), history)
})

test("members without agent access and signed out callers cannot use the routes", async () => {
  const agent = await createAgent()
  const unshared = den.as(await den.newMember(dana, orgId, "Lee"), orgId)
  const before = await permissions(agent.id)
  const [first] = before
  assert.ok(first)
  for (const [method, path, body] of permissionRoutes(agent.id, first.id)) {
    await expectError(unshared(method, path, body), 404, "personal_agent_not_found", `${method} ${path}`)
    await expectStatus(den.request(null, method, path, { orgId, body }), 401)
  }
  assert.deepEqual(await permissions(agent.id), before)
})

test("an owner cannot access another organization's record permissions", async () => {
  const { orgId: globexOrgId, owner: noor } = await den.createOrg(await den.signUp("Noor"), "Globex")
  await expectStatus(den.setFeature(globexOrgId, "personalAgents", true), 200)
  const asNoor = den.as(noor, globexOrgId)
  const globexOrganizationId = normalizeDenTypeId("organization", globexOrgId)
  const agent = await createAgent()
  const other = await createAgent("Morning Brief", asNoor)
  const ownBefore = await rows(agent.id)
  const otherBefore = await rows(other.id, globexOrganizationId)
  const otherActive = await permissions(other.id, asNoor)
  const [foreign] = otherActive
  assert.ok(foreign)

  for (const [method, path, body] of permissionRoutes(other.id, foreign.id)) {
    await expectError(asDana(method, path, body), 404, "personal_agent_not_found", `${method} ${path}`)
  }
  await expectError(asDana("DELETE", `${permissionPath(agent.id)}/${foreign.id}`), 404, "record_permission_not_found", "another organization's permission")
  assert.deepEqual(await rows(agent.id), ownBefore)
  assert.deepEqual(await rows(other.id, globexOrganizationId), otherBefore)
  assert.deepEqual(await permissions(other.id, asNoor), otherActive)
})

test("an owner can revoke an active row on this agent only", async () => {
  const agent = await createAgent()
  const other = await createAgent("Weekly Brief")
  const before = await permissions(agent.id)
  const otherBefore = await rows(other.id)
  const [first] = before
  const [foreign] = otherBefore
  assert.ok(first)
  assert.ok(foreign)

  assert.deepEqual(await revoke(agent.id, first.id), first)
  assert.deepEqual(await permissions(agent.id), before.slice(1))
  const history = await rows(agent.id)
  assert.equal(history.length, 9)
  assertRemoved(history.find((row) => row.id === first.id))
  for (const id of [first.id, createDenTypeId("recordPermission"), foreign.id]) {
    const response = await expectError(asDana("DELETE", `${permissionPath(agent.id)}/${id}`), 404, "record_permission_not_found", id)
    assert.equal(field(response, "message"), "That permission is not on this agent, or was already removed.", id)
  }
  assert.deepEqual(await rows(agent.id), history)
  assert.deepEqual(await rows(other.id), otherBefore)
})

test("used one time permissions and expired permissions cannot be listed or revoked", async () => {
  const agent = await createAgent()
  const once = await grant(agent.id, { once: true })
  const dated = await grant(agent.id, { recordKind: "agent_brief", expiresAt: new Date(Date.now() + oneDay).toISOString() })
  const before = await permissions(agent.id)
  assert.ok(before.some((row) => row.id === once.id))
  assert.ok(before.some((row) => row.id === dated.id))

  await db.update(RecordPermissionTable).set({ usedAt: new Date() })
    .where(eq(RecordPermissionTable.id, normalizeDenTypeId("recordPermission", once.id)))
  await db.update(RecordPermissionTable).set({ expiresAt: new Date(Date.now() - oneDay) })
    .where(eq(RecordPermissionTable.id, normalizeDenTypeId("recordPermission", dated.id)))
  const active = before.filter((row) => row.id !== once.id && row.id !== dated.id)
  assert.deepEqual(await permissions(agent.id), active)
  const history = await rows(agent.id)
  for (const [label, id] of [["used once", once.id], ["expired", dated.id]] as const) {
    await expectError(asDana("DELETE", `${permissionPath(agent.id)}/${id}`), 404, "record_permission_not_found", label)
    assert.deepEqual(await permissions(agent.id), active, label)
    assert.deepEqual(await rows(agent.id), history, label)
  }
})

test("reset restores the nine starter permissions and keeps all earlier rows", async () => {
  const agent = await createAgent()
  const replaced = await grant(agent.id)
  await grant(agent.id, { recordKind: "agent_brief", once: true })
  await revoke(agent.id, replaced.id)
  const before = await rows(agent.id)
  assert.equal(before.length, 11)

  const restored = await reset(agent.id)
  assertStarters(restored, agent)
  assert.deepEqual(await permissions(agent.id), restored)
  const history = await rows(agent.id)
  assert.equal(history.length, 20)
  for (const previous of before) {
    const current = history.find((row) => row.id === previous.id)
    assertRemoved(current)
    if (previous.removedAt) assert.deepEqual(current, previous)
  }
  assert.deepEqual(history.filter((row) => row.removedAt === null).map((row) => row.id).sort(), restored.map((row) => row.id).sort())
})

test("grant revoke and reset record events with the owner and change details", async () => {
  const agent = await createAgent()
  const expiresAt = new Date(Date.now() + oneDay).toISOString()
  const granted = await grant(agent.id, { asksFirst: true, expiresAt })
  await revoke(agent.id, granted.id)
  await reset(agent.id)

  const events = await db.$primary.select().from(PersonalAgentEventTable).where(and(
    eq(PersonalAgentEventTable.organization_id, organizationId),
    eq(PersonalAgentEventTable.agent_id, normalizeDenTypeId("personalAgent", agent.id)),
  )).orderBy(asc(PersonalAgentEventTable.action))
  assert.deepEqual(events.filter((event) => event.action.startsWith("permission.")).map((event) => ({
    action: event.action, actor: event.actor_member_id, detail: event.detail,
  })), [
    { action: "permission.granted", actor: dana.memberId, detail: { record: "agent_routines", access: "write", who: "agent", asksFirst: true, once: false, until: expiresAt } },
    { action: "permission.reset", actor: dana.memberId, detail: { removed: 8, starter: 9 } },
    { action: "permission.revoked", actor: dana.memberId, detail: { record: "agent_routines", access: "write", who: "agent" } },
  ])
})

test("archiving an agent keeps its rows but prevents new grants", async () => {
  const agent = await createAgent()
  const before = await rows(agent.id)
  assert.equal(before.length, 9)
  await expectStatus(asDana("DELETE", `${agents}/${agent.id}`), 200)
  await expectError(asDana("POST", permissionPath(agent.id), routineGrant(agent.id)), 404, "personal_agent_not_found", "archived agent")
  assert.deepEqual(await rows(agent.id), before)
})

test("the owner needs a recent sign in to grant revoke or reset permissions", async () => {
  const agent = await createAgent()
  const before = await permissions(agent.id)
  const history = await rows(agent.id)
  const [first] = before
  assert.ok(first)
  const ownerSessions = eq(AuthSessionTable.userId, normalizeDenTypeId("user", dana.userId))
  await db.update(AuthSessionTable).set({ createdAt: new Date(Date.now() - 3 * 60 * 60_000) }).where(ownerSessions)
  try {
    for (const [method, path, body] of permissionRoutes(agent.id, first.id)) {
      if (method === "GET") continue
      const label = `stale owner session: ${method} ${path}`
      const refused = await expectError(asDana(method, path, body), 403, "reauth", label)
      assert.deepEqual(refused, {
        error: "reauth",
        reason: "fresh_auth_required",
        message: "For security, confirm it's you before changing workspace settings.",
      }, label)
      assert.deepEqual(await permissions(agent.id), before, label)
      assert.deepEqual(await rows(agent.id), history, label)
    }

    const signedIn = await den.signIn(dana.email)
    assert.equal(signedIn.status, 200, summary(signedIn))
    const token = text(field(signedIn.body, "token"), "fresh session token")
    assert.notEqual(token, dana.token)
    const cookie = signedIn.headers.get("set-cookie")?.split(";")[0]?.trim() ?? ""
    const fresh = den.as({ ...dana, token, cookie }, orgId)
    for (const [method, path, body] of permissionRoutes(agent.id, first.id)) {
      if (method === "GET") continue
      await expectStatus(fresh(method, path, body), 200)
    }
    assertStarters(await permissions(agent.id, fresh), agent)
  } finally {
    await db.update(AuthSessionTable).set({ createdAt: new Date() }).where(ownerSessions)
  }
})

test("when personal agents are off all four record permission routes are hidden", async () => {
  const agent = await createAgent()
  const [first] = await permissions(agent.id)
  assert.ok(first)
  await expectStatus(den.setFeature(orgId, "personalAgents", false), 200)
  try {
    for (const [method, path, body] of permissionRoutes(agent.id, first.id)) {
      const response = await expectError(asDana(method, path, body), 404, "feature_disabled", `${method} ${path}`)
      assert.deepEqual(response, { error: "feature_disabled", feature: "personalAgents" })
    }
  } finally {
    await expectStatus(den.setFeature(orgId, "personalAgents", true), 200)
  }
})
