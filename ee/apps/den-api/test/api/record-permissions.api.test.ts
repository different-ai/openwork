import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, asc, count, eq } from "@openwork-ee/den-db/drizzle"
import { AuthSessionTable, PersonalAgentEventTable, RecordPermissionTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { personalAgentDetailSchema } from "@openwork/types/den/personal-agents"
import {
  recordPermissionListSchema,
  recordPermissionResponseSchema,
  type GrantRecordPermission,
  type RecordPermission,
} from "@openwork/types/den/record-permissions"
import { bootDen, field, summary, text, type Call } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana"), "Acme")
const asDana = den.as(dana, orgId)
const agents = "/v1/personal-agents"
const base = "/v1/record-permissions"
const organizationId = normalizeDenTypeId("organization", orgId)
const oneDay = 24 * 60 * 60_000

const recordMissing = [404, "record_not_found", "That record does not exist, or you cannot see it."] as const
const permissionMissing = [404, "record_permission_not_found", "That permission does not exist, or was already removed."] as const
const ownerOnly = [403, "record_permission_forbidden", "Only the owner can change what this agent may do to its own records."] as const
const unsupportedRecord = [400, "record_permission_record_unsupported", "Not supported yet. Permissions on this kind of record are not stored or enforced yet."] as const
const unsupportedGrantWho = [400, "record_permission_who_unsupported", "Not supported yet. For now a permission on an agent's records can only be given to that agent itself."] as const
const unsupportedListWho = [400, "record_permission_who_unsupported", "Not supported yet. Permissions for people and teams are not stored or enforced yet."] as const
const invalidGrant = [400, "record_permission_invalid", "Choose once or an end date in the future, not both. A read permission cannot ask first or be once."] as const

async function expectStatus(pending: Promise<Call>, status: number) {
  const result = await pending
  assert.equal(result.status, status, summary(result))
  return result.body
}

await expectStatus(den.setFeature(orgId, "personalAgents", true), 200)
const priya = await den.newMember(dana, orgId, "Priya")
const sam = await den.newMember(dana, orgId, "Sam")
const teamId = await den.createTeam(dana, orgId, "Brief team", [priya.memberId])

async function createAgent(caller = asDana) {
  const body = await expectStatus(caller("POST", agents, { name: "Morning Brief", brief: "Summarize the morning notes." }), 201)
  return personalAgentDetailSchema.parse(body).agent
}

function agentRecord(agentId: string) {
  return { kind: "agent", id: agentId } as const
}

function routineGrant(agentId: string): GrantRecordPermission {
  return { record: { ...agentRecord(agentId), part: "routines" }, who: agentRecord(agentId), access: "write", asksFirst: false }
}

function listPath(query: { record?: string; for?: string }) {
  return `${base}?${new URLSearchParams(query)}`
}

async function permissions(agentId: string, caller = asDana) {
  const body = await expectStatus(caller("GET", listPath({ record: `agent:${agentId}` })), 200)
  return recordPermissionListSchema.parse(body).permissions
}

async function grant(agentId: string, overrides: Partial<GrantRecordPermission> = {}) {
  const body = await expectStatus(asDana("POST", base, { ...routineGrant(agentId), ...overrides }), 200)
  return recordPermissionResponseSchema.parse(body).permission
}

async function revoke(permissionId: string) {
  const body = await expectStatus(asDana("DELETE", `${base}/${permissionId}`), 200)
  return recordPermissionResponseSchema.parse(body).permission
}

async function reset(agentId: string) {
  const body = await expectStatus(asDana("POST", `${base}/reset`, { record: agentRecord(agentId) }), 200)
  return recordPermissionListSchema.parse(body).permissions
}

async function rows(agentId: string, currentOrganizationId = organizationId) {
  return db.$primary.select().from(RecordPermissionTable).where(and(
    eq(RecordPermissionTable.organizationId, currentOrganizationId),
    eq(RecordPermissionTable.recordId, agentId),
  )).orderBy(asc(RecordPermissionTable.id))
}

type OrganizationId = typeof organizationId

async function organizationRowCount(id: OrganizationId) {
  const [row] = await db.$primary.select({ total: count() }).from(RecordPermissionTable)
    .where(eq(RecordPermissionTable.organizationId, id))
  assert.ok(row)
  return row.total
}

async function withoutNewPermissions(request: () => Promise<Call>, label: string, orgs: readonly OrganizationId[] = [organizationId]) {
  const before = await Promise.all(orgs.map(organizationRowCount))
  const response = await request()
  assert.deepEqual(await Promise.all(orgs.map(organizationRowCount)), before, `${label}: organization row count changed`)
  return response
}

async function expectRefusal(
  request: () => Promise<Call>,
  [status, error, message]: readonly [number, string, string?],
  label: string,
  orgs?: readonly OrganizationId[],
) {
  const result = await withoutNewPermissions(request, label, orgs)
  assert.deepEqual([result.status, field(result.body, "error"), field(result.body, "message")], [status, error, message], `${label}: ${summary(result)}`)
  return result.body
}

function assertRemoved(row: (typeof RecordPermissionTable.$inferSelect) | undefined) {
  assert.ok(row?.removedAt instanceof Date, "permission should have a removal timestamp")
  assert.equal(row.removedByOrgMembershipId, dana.memberId)
}

function assertStarters(actual: RecordPermission[], agent: { id: string; name: string }) {
  const template = [
    [null, "read", false],
    [null, "write", false],
    ["brief", "read", false],
    ["brief", "write", true],
    ["routines", "read", false],
    ["routines", "write", true],
    ["memory", "read", false],
    ["memory", "write", false],
    ["history", "read", false],
  ] as const
  assert.deepEqual(actual.map(({ id: _id, createdAt: _createdAt, ...permission }) => permission),
    template.map(([part, access, asksFirst]) => ({
      record: { kind: "agent", id: agent.id, part, name: agent.name },
      who: { kind: "agent", id: agent.id, name: agent.name },
      access,
      asksFirst,
      once: false,
      expiresAt: null,
      source: "starter",
      createdBy: { memberId: dana.memberId, name: "Dana" },
    })))
}

function writeRoutes(agentId: string, permissionId: string) {
  return [
    ["POST", base, routineGrant(agentId)],
    ["DELETE", `${base}/${permissionId}`, undefined],
    ["POST", `${base}/reset`, { record: agentRecord(agentId) }],
  ] as const
}

function permissionRoutes(agentId: string, permissionId: string) {
  return [["GET", listPath({ record: `agent:${agentId}` }), undefined], ...writeRoutes(agentId, permissionId)] as const
}

function sessionFor(userId: string) {
  return eq(AuthSessionTable.userId, normalizeDenTypeId("user", userId))
}

function agedSessionDate() {
  return new Date(Date.now() - 3 * 60 * 60_000)
}

async function spend(permissionId: string) {
  await db.update(RecordPermissionTable).set({ usedAt: new Date() })
    .where(eq(RecordPermissionTable.id, normalizeDenTypeId("recordPermission", permissionId)))
}

async function expire(permissionId: string) {
  await db.update(RecordPermissionTable).set({ expiresAt: new Date(Date.now() - oneDay) })
    .where(eq(RecordPermissionTable.id, normalizeDenTypeId("recordPermission", permissionId)))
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

test("lists the whole record, just one part, or the permissions held by one agent", async () => {
  const agent = await createAgent()
  await createAgent()
  const whole = await permissions(agent.id)
  assertStarters(whole, agent)
  const routines = await expectStatus(asDana("GET", listPath({ record: `agent:${agent.id}/routines` })), 200)
  const matching = whole.filter((row) => row.record.part === "routines")
  assert.equal(matching.length, 2)
  assert.deepEqual(routines, { permissions: matching })
  assert.deepEqual(await expectStatus(asDana("GET", listPath({ for: `agent:${agent.id}` })), 200), { permissions: whole })
})

test("list refuses unsupported who kinds and invalid or ambiguous references", async () => {
  const agent = await createAgent()
  for (const who of [`member:${priya.memberId}`, `team:${teamId}`]) {
    await expectRefusal(() => asDana("GET", listPath({ for: who })), unsupportedListWho, `for=${who}`)
  }
  for (const path of [base, listPath({ record: `agent:${agent.id}`, for: `agent:${agent.id}` })]) {
    await expectRefusal(() => asDana("GET", path), [400, "invalid_request", "Pass record or for, not both."], path)
  }
  for (const record of ["agent", "agent:", `agent:${agent.id}/a/b`, `Agent:${agent.id}`]) {
    await expectRefusal(() => asDana("GET", listPath({ record })), [400, "invalid_request", "Pass record as agent:<id> or agent:<id>/routines."], `record=${record}`)
  }
  await expectRefusal(() => asDana("GET", listPath({ for: `agent:${agent.id}/routines` })), [400, "invalid_request", "Pass for as agent:<id>."], "for with a part")
})

test("an owner replaces a routine permission without deleting its history", async () => {
  const agent = await createAgent()
  const before = await permissions(agent.id)
  const previous = before.find((row) => row.record.part === "routines" && row.access === "write")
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

test("write access on an agent's history is refused and nothing is stored", async () => {
  const agent = await createAgent()
  const who = agentRecord(agent.id)
  const record = { ...who, part: "history" }
  const path = listPath({ record: `agent:${agent.id}/history` })
  const before = await rows(agent.id)
  const historyRecord = { ...record, name: agent.name }
  const historyWho = { ...who, name: agent.name }
  const message = "Not supported yet. An agent's history can only be read."
  const error = "record_permission_record_unsupported"

  const refused = await expectRefusal(
    () => asDana("POST", base, { record, who, access: "write" }),
    [400, error, message],
    "write on agent history",
  )
  assert.deepEqual(refused, { error, message })
  assert.deepEqual(await rows(agent.id), before)
  const listed = recordPermissionListSchema.parse(await expectStatus(asDana("GET", path), 200)).permissions
  const [starter] = listed
  assert.equal(listed.length, 1)
  assert.ok(starter)
  assert.deepEqual([starter.record, starter.who, starter.access, starter.source], [historyRecord, historyWho, "read", "starter"])

  const body = await expectStatus(asDana("POST", base, { record, who, access: "read" }), 200)
  const granted = recordPermissionResponseSchema.parse(body).permission
  assert.notEqual(granted.id, starter.id)
  assert.deepEqual(granted, { ...starter, id: granted.id, createdAt: granted.createdAt, source: "person" })
  assert.deepEqual(await expectStatus(asDana("GET", path), 200), { permissions: [granted] })

  const stored = await rows(agent.id)
  assertRemoved(stored.find((row) => row.id === starter.id))
  const unremoved = stored.filter((row) => row.removedAt === null && row.recordKind === "agent_history"
    && row.subjectKind === who.kind && row.subjectId === who.id && row.access === "read")
  assert.deepEqual(unremoved.map((row) => row.id), [granted.id])
})

test("a new grant replaces a spent one-time grant for the same record who and access", async () => {
  const agent = await createAgent()
  const once = await grant(agent.id, { once: true })
  await spend(once.id)
  const before = await rows(agent.id)
  const spent = before.find((row) => row.id === once.id)
  assert.ok(spent?.usedAt instanceof Date)
  assert.equal(spent.removedAt, null)

  const granted = await grant(agent.id)
  const history = await rows(agent.id)
  const unremoved = history.filter((row) => row.removedAt === null && row.recordKind === "agent_routines"
    && row.subjectKind === "agent" && row.subjectId === agent.id && row.access === "write")
  assert.deepEqual(unremoved.map((row) => row.id), [granted.id])
  assertRemoved(history.find((row) => row.id === once.id))
})

test("one time grants and grants with an end date appear in the list", async () => {
  const agent = await createAgent()
  const expiresAt = new Date(Date.now() + oneDay).toISOString()
  const once = await grant(agent.id, { once: true })
  const dated = await grant(agent.id, { record: { ...agentRecord(agent.id), part: "brief" }, expiresAt })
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
  const other = await createAgent()
  const original = await permissions(agent.id)
  const history = await rows(agent.id)
  const expiresAt = new Date(Date.now() + oneDay).toISOString()
  for (const [label, patch, refusal] of [
    ["member as who", { who: { kind: "member", id: priya.memberId } }, unsupportedGrantWho],
    ["team as who", { who: { kind: "team", id: teamId } }, unsupportedGrantWho],
    ["another agent of the same owner as who", { who: agentRecord(other.id) }, unsupportedGrantWho],
    ["malformed who id", { who: agentRecord("not-an-agent-id") }, unsupportedGrantWho],
    ["once with an end date", { once: true, expiresAt }, invalidGrant],
    ["past end date", { expiresAt: new Date(Date.now() - oneDay).toISOString() }, invalidGrant],
    ["read with asks first", { access: "read", asksFirst: true }, invalidGrant],
    ["read with once", { access: "read", once: true }, invalidGrant],
    ["unknown record kind", { record: { kind: "unknown", id: agent.id } }, unsupportedRecord],
    ["unknown body key", { extra: true }, [400, "invalid_request", 'Unrecognized key: "extra"']],
    ["unknown who key", { who: { ...agentRecord(agent.id), extra: true } }, [400, "invalid_request", 'who: Unrecognized key: "extra"']],
    ["write with asks first and once", { access: "write", asksFirst: true, once: true }, invalidGrant],
    ["end date outside MySQL timestamp range", { expiresAt: "2040-01-01T00:00:00.000Z" }, invalidGrant],
  ] as const) {
    await expectRefusal(() => asDana("POST", base, { ...routineGrant(agent.id), ...patch }), refusal, label)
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

test("unregistered record kinds cannot be granted listed or reset", async () => {
  const agent = await createAgent()
  for (const record of [{ kind: "computer", id: "cmp_123" }, { kind: "secret", id: "sec_123" }]) {
    await expectRefusal(() => asDana("POST", base, { ...routineGrant(agent.id), record }), unsupportedRecord, `grant ${record.kind}`)
    await expectRefusal(() => asDana("POST", `${base}/reset`, { record }), unsupportedRecord, `reset ${record.kind}`)
    await expectRefusal(() => asDana("GET", listPath({ record: `${record.kind}:${record.id}` })), unsupportedRecord, `list ${record.kind}`)
  }
})

test("tools budget sharing permissions and where the agent runs cannot be granted or listed", async () => {
  const agent = await createAgent()
  const before = await permissions(agent.id)
  for (const part of ["tools", "budget", "sharing", "permissions", "execution_target"]) {
    const record = { ...agentRecord(agent.id), part }
    await expectRefusal(() => asDana("POST", base, { ...routineGrant(agent.id), record }), unsupportedRecord, `grant ${part}`)
    await expectRefusal(() => asDana("GET", listPath({ record: `agent:${agent.id}/${part}` })), unsupportedRecord, `list ${part}`)
  }
  assert.deepEqual(await permissions(agent.id), before)
})

test("managers and collaborators can list but cannot change record permissions", async () => {
  const agent = await createAgent()
  const before = await permissions(agent.id)
  const history = await rows(agent.id)
  const [first] = before
  assert.ok(first)
  for (const [member, role] of [[sam, "manager"], [priya, "collaborator"]] as const) {
    await expectStatus(asDana("PUT", `${agents}/${agent.id}/shares/${member.memberId}`, { role }), 200)
    const caller = den.as(member, orgId)
    assert.deepEqual(await permissions(agent.id, caller), before)
    for (const [method, path, body] of writeRoutes(agent.id, first.id)) {
      await expectRefusal(() => caller(method, path, body), ownerOnly, `${role} ${method} ${path}`)
      assert.deepEqual(await rows(agent.id), history)
    }
  }

  const managerSessions = sessionFor(sam.userId)
  await db.update(AuthSessionTable).set({ createdAt: agedSessionDate() }).where(managerSessions)
  try {
    const manager = den.as(sam, orgId)
    await expectRefusal(() => manager("POST", base, routineGrant(agent.id)), ownerOnly, "manager with an aged session")
  } finally {
    await db.update(AuthSessionTable).set({ createdAt: new Date() }).where(managerSessions)
  }
  assert.deepEqual(await permissions(agent.id), before)
  assert.deepEqual(await rows(agent.id), history)
})

test("members without agent access and signed out callers cannot use the routes", async () => {
  const agent = await createAgent()
  const unshared = den.as(sam, orgId)
  const before = await permissions(agent.id)
  const history = await rows(agent.id)
  const [first] = before
  assert.ok(first)
  for (const [method, path, body] of permissionRoutes(agent.id, first.id)) {
    await expectRefusal(() => unshared(method, path, body), method === "DELETE" ? permissionMissing : recordMissing, `${method} ${path}`)
    await expectRefusal(() => den.request(null, method, path, { orgId, body }), [401, "unauthorized"], `signed out ${method} ${path}`)
    assert.deepEqual(await rows(agent.id), history)
  }
  const byWho = await withoutNewPermissions(() => unshared("GET", listPath({ for: `agent:${agent.id}` })), "list by invisible agent")
  assert.equal(byWho.status, 200, summary(byWho))
  assert.deepEqual(byWho.body, { permissions: [] })
  assert.deepEqual(await permissions(agent.id), before)
})

test("an owner cannot access another organization's record permissions", async () => {
  const { orgId: globexOrgId, owner: noor } = await den.createOrg(await den.signUp("Noor"), "Globex")
  await expectStatus(den.setFeature(globexOrgId, "personalAgents", true), 200)
  const asNoor = den.as(noor, globexOrgId)
  const globexOrganizationId = normalizeDenTypeId("organization", globexOrgId)
  const orgs = [organizationId, globexOrganizationId]
  const agent = await createAgent()
  const other = await createAgent(asNoor)
  const ownBefore = await rows(agent.id)
  const otherBefore = await rows(other.id, globexOrganizationId)
  const otherActive = await permissions(other.id, asNoor)
  const [own] = ownBefore
  const [foreign] = otherActive
  assert.ok(own)
  assert.ok(foreign)

  for (const [method, path, body] of permissionRoutes(other.id, foreign.id)) {
    await expectRefusal(() => asDana(method, path, body), method === "DELETE" ? permissionMissing : recordMissing, `foreign ${method} ${path}`, orgs)
    assert.deepEqual(await rows(other.id, globexOrganizationId), otherBefore)
  }
  await expectRefusal(() => asNoor("DELETE", `${base}/${own.id}`), permissionMissing, "foreign owner revokes an Acme permission", orgs)
  assert.deepEqual(await rows(agent.id), ownBefore)
  assert.deepEqual(await rows(other.id, globexOrganizationId), otherBefore)
  assert.deepEqual(await permissions(other.id, asNoor), otherActive)
})

test("an owner can revoke an active row by id without affecting other rows", async () => {
  const agent = await createAgent()
  const other = await createAgent()
  const before = await permissions(agent.id)
  const otherBefore = await rows(other.id)
  const [first] = before
  assert.ok(first)

  assert.deepEqual(await revoke(first.id), first)
  assert.deepEqual(await permissions(agent.id), before.slice(1))
  const history = await rows(agent.id)
  assert.equal(history.length, 9)
  assertRemoved(history.find((row) => row.id === first.id))
  for (const id of [first.id, createDenTypeId("recordPermission"), "not-a-permission-id"]) {
    await expectRefusal(() => asDana("DELETE", `${base}/${id}`), permissionMissing, `revoke ${id}`)
  }
  assert.deepEqual(await rows(agent.id), history)
  assert.deepEqual(await rows(other.id), otherBefore)
})

test("used one time permissions and expired permissions cannot be listed or revoked", async () => {
  const agent = await createAgent()
  const once = await grant(agent.id, { once: true })
  const dated = await grant(agent.id, { record: { ...agentRecord(agent.id), part: "brief" }, expiresAt: new Date(Date.now() + oneDay).toISOString() })
  const before = await permissions(agent.id)
  assert.ok(before.some((row) => row.id === once.id))
  assert.ok(before.some((row) => row.id === dated.id))

  await spend(once.id)
  await expire(dated.id)
  const active = before.filter((row) => row.id !== once.id && row.id !== dated.id)
  assert.deepEqual(await permissions(agent.id), active)
  const history = await rows(agent.id)
  for (const [label, id] of [["used once", once.id], ["expired", dated.id]] as const) {
    await expectRefusal(() => asDana("DELETE", `${base}/${id}`), permissionMissing, label)
    assert.deepEqual(await permissions(agent.id), active, label)
    assert.deepEqual(await rows(agent.id), history, label)
  }
})

test("reset restores nine starter permissions and removes all earlier rows including spent and expired grants", async () => {
  const agent = await createAgent()
  const replaced = await grant(agent.id)
  const once = await grant(agent.id, { record: { ...agentRecord(agent.id), part: "brief" }, once: true })
  const dated = await grant(agent.id, { record: { ...agentRecord(agent.id), part: "memory" }, expiresAt: new Date(Date.now() + oneDay).toISOString() })
  await revoke(replaced.id)
  await spend(once.id)
  await expire(dated.id)
  const before = await rows(agent.id)
  assert.equal(before.length, 12)
  const spent = before.find((row) => row.id === once.id)
  const expired = before.find((row) => row.id === dated.id)
  assert.ok(spent?.usedAt instanceof Date)
  assert.ok(expired?.expiresAt instanceof Date && expired.expiresAt.getTime() < Date.now())
  assert.equal(spent.removedAt, null)
  assert.equal(expired.removedAt, null)

  const restored = await reset(agent.id)
  assertStarters(restored, agent)
  assert.deepEqual(await permissions(agent.id), restored)
  const history = await rows(agent.id)
  assert.equal(history.length, 21)
  for (const previous of before) {
    const current = history.find((row) => row.id === previous.id)
    assertRemoved(current)
    if (previous.removedAt) assert.deepEqual(current, previous)
  }
  const unremoved = history.filter((row) => row.removedAt === null)
  assert.equal(unremoved.length, 9)
  assert.ok(unremoved.every((row) => row.source === "starter"))
  assert.deepEqual(unremoved.map((row) => row.id).sort(), restored.map((row) => row.id).sort())
})

test("reset refuses a record part without changing stored rows", async () => {
  const agent = await createAgent()
  const before = await rows(agent.id)
  await expectRefusal(
    () => asDana("POST", `${base}/reset`, { record: { ...agentRecord(agent.id), part: "routines" } }),
    [400, "invalid_request", 'record: Unrecognized key: "part"'],
    "reset a part",
  )
  assert.deepEqual(await rows(agent.id), before)
})

test("grant revoke and reset record events with the owner and change details", async () => {
  const agent = await createAgent()
  const expiresAt = new Date(Date.now() + oneDay).toISOString()
  const granted = await grant(agent.id, { asksFirst: true, expiresAt })
  await revoke(granted.id)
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
  await expectRefusal(() => asDana("POST", base, routineGrant(agent.id)), recordMissing, "archived agent")
  assert.deepEqual(await rows(agent.id), before)
})

test("the owner needs a recent sign in to grant revoke or reset permissions", async () => {
  const agent = await createAgent()
  const before = await permissions(agent.id)
  const history = await rows(agent.id)
  const [first] = before
  assert.ok(first)
  const ownerSessions = sessionFor(dana.userId)
  await db.update(AuthSessionTable).set({ createdAt: agedSessionDate() }).where(ownerSessions)
  try {
    const message = "For security, confirm it's you before changing workspace settings."
    for (const [method, path, body] of writeRoutes(agent.id, first.id)) {
      const label = `stale owner session: ${method} ${path}`
      const refused = await expectRefusal(() => asDana(method, path, body), [403, "reauth", message], label)
      assert.deepEqual(refused, { error: "reauth", reason: "fresh_auth_required", message }, label)
      assert.deepEqual(await permissions(agent.id), before, label)
      assert.deepEqual(await rows(agent.id), history, label)
    }

    const signedIn = await den.signIn(dana.email)
    assert.equal(signedIn.status, 200, summary(signedIn))
    const token = text(field(signedIn.body, "token"), "fresh session token")
    assert.notEqual(token, dana.token)
    const cookie = signedIn.headers.get("set-cookie")?.split(";")[0]?.trim() ?? ""
    const fresh = den.as({ ...dana, token, cookie }, orgId)
    for (const [method, path, body] of writeRoutes(agent.id, first.id)) {
      await expectStatus(fresh(method, path, body), 200)
    }
    assertStarters(await permissions(agent.id, fresh), agent)
  } finally {
    await db.update(AuthSessionTable).set({ createdAt: new Date() }).where(ownerSessions)
  }
})

test("the old agent-scoped permission routes are gone", async () => {
  const agent = await createAgent()
  const history = await rows(agent.id)
  const [first] = history
  assert.ok(first)
  const old = `${agents}/${agent.id}/record-permissions`
  for (const [method, path, body] of [
    ["GET", old, undefined],
    ["POST", old, { recordKind: "agent_routines", subject: agentRecord(agent.id), access: "write", asksFirst: false }],
    ["DELETE", `${old}/${first.id}`, undefined],
    ["POST", `${old}/reset`, undefined],
  ] as const) {
    await expectRefusal(() => asDana(method, path, body), [404, "not_found"], `${method} ${path}`)
    assert.deepEqual(await rows(agent.id), history)
  }
})

test("when personal agents are off all four record permission routes are hidden", async () => {
  const agent = await createAgent()
  const [first] = await permissions(agent.id)
  assert.ok(first)
  await expectStatus(den.setFeature(orgId, "personalAgents", false), 200)
  try {
    for (const [method, path, body] of permissionRoutes(agent.id, first.id)) {
      const response = await expectRefusal(() => asDana(method, path, body), [404, "feature_disabled"], `${method} ${path}`)
      assert.deepEqual(response, { error: "feature_disabled", feature: "personalAgents" })
    }
  } finally {
    await expectStatus(den.setFeature(orgId, "personalAgents", true), 200)
  }
})
