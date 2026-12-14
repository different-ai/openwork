import assert from "node:assert/strict"
import { after, before, beforeEach, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { PersonalAgentEventTable, RecordPermissionTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import {
  AUTOMATION_CLOUD_DEFAULT_MODEL,
  automationDetailSchema,
  automationRunReceiptSchema,
  type AutomationDetail,
} from "@openwork/types/automations"
import {
  personalAgentDetailSchema,
  personalAgentMemorySchema,
  personalAgentRequestListSchema,
  personalAgentRoutineListSchema,
  personalAgentRunResponseSchema,
  type UpdatePersonalAgentRoutine,
} from "@openwork/types/den/personal-agents"
import { recordPermissionListSchema, recordPermissionResponseSchema } from "@openwork/types/den/record-permissions"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"
import { bootDen, field, startFakeHttpServer, summary, text, type McpToolResult } from "./harness.js"

const restoreCatalog = stubPublicModelCatalog()
const turns = new Map<string, { messageId: string; token: string; model: string }>()
let sessionCount = 0
let holdRuns = true
const runner = await startFakeHttpServer((request, raw, response) => {
  const url = new URL(request.url ?? "/", "http://runner")
  response.setHeader("content-type", "application/json")
  if (request.method === "POST" && url.pathname === "/v1/sessions") {
    response.writeHead(201).end(JSON.stringify({ id: `record-permissions-session-${++sessionCount}` }))
    return
  }
  const sessionId = decodeURIComponent(url.pathname.split("/")[3] ?? "")
  if (request.method === "POST" && url.pathname.endsWith("/turns")) {
    const body: unknown = JSON.parse(raw)
    turns.set(sessionId, {
      messageId: text(field(body, "messageId"), "message id"),
      token: text(field(body, "credentials", "mcpToken"), "run token"),
      model: text(field(body, "model"), "model"),
    })
    response.writeHead(202).end(JSON.stringify({ state: "queued" }))
    return
  }
  const turn = turns.get(sessionId)
  response.end(JSON.stringify({
    turns: turn ? [{ messageId: turn.messageId, status: holdRuns ? "running" : "completed", model: turn.model, error: null, usage: { inputTokens: 120, cachedInputTokens: 0, outputTokens: 30 } }] : [],
    messages: [], finalAssistantText: "Checked the routine.", status: holdRuns ? "running" : "idle",
  }))
})
const den = await bootDen({ env: {
  ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud", DEN_HEADLESS_RUNNER_URL: runner.url,
  DEN_HEADLESS_RUNNER_TOKEN: "fixture-runner-token-at-least-thirty-two-characters", DEN_HEADLESS_RUNNER_POLL_INTERVAL_MS: "25",
} })
const runPaths: string[] = []
after(async () => {
  holdRuns = false
  try {
    await Promise.all(runPaths.map((path) => waitForRun(path, "succeeded")))
  } finally {
    await runner.close()
    await den.close()
    restoreCatalog()
  }
})

async function expectStatus(pending: ReturnType<typeof asDana>, status: number) {
  const response = await pending
  assert.equal(response.status, status, summary(response))
  return response.body
}

const { db } = await import("../../src/db.js")
const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana"), "Record permissions fixture")
const organizationId = normalizeDenTypeId("organization", orgId)
const asDana = den.as(dana, orgId)
await expectStatus(den.setFeature(orgId, "personalAgents", true), 200)
await grantGatewayModels(den, dana, orgId, [dana])
const agentsPath = "/v1/personal-agents"
const brief = "Check the routine."
const schedule = { kind: "daily", hour: 8, minute: 0, timezone: "UTC" } as const
const openWorkOn = { connections: { openwork: "allow" } }
const routineTool = "updatePersonalAgentRoutine"
const agentTool = "updatePersonalAgent"
const memoryTool = "rememberForPersonalAgent"
const orgPolicyPath = "/v1/org/personal-agent-policy"

async function createRoutine(agentPath: string, name: string) {
  return automationDetailSchema.parse(await expectStatus(asDana("POST", `${agentPath}/routines`, {
    name, instructions: brief, schedule,
  }), 201)).automation
}

async function createAgent(name: string, routineName: string) {
  const { agent } = personalAgentDetailSchema.parse(await expectStatus(asDana("POST", agentsPath, { name, brief }), 201))
  const path = `${agentsPath}/${agent.id}`
  return { id: agent.id, path, routine: await createRoutine(path, routineName) }
}

const a = await createAgent("Agent A", "A's routine")
const b = await createAgent("Agent B", "B's routine")
const permissionsPath = "/v1/record-permissions"
const ownRecord = { kind: "agent", id: a.id } as const
const routineGrant = { record: { ...ownRecord, part: "routines" }, who: ownRecord, access: "write" } as const
await expectStatus(asDana("PATCH", a.path, { toolPolicy: openWorkOn }), 200)

async function waitForRun(path: string, status: "running" | "succeeded") {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const { run } = automationRunReceiptSchema.parse(await expectStatus(asDana("GET", path), 200))
    if (run.status === status) return
    assert.equal(run.finishedAt, null, JSON.stringify(run.error))
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`Run did not reach ${status}`)
}

async function startRun(agent: Awaited<ReturnType<typeof createAgent>>) {
  const previousSessions = new Set(turns.keys())
  const { run } = personalAgentRunResponseSchema.parse(await expectStatus(asDana("POST", `${agent.path}/run`, { routineId: agent.routine.id }), 202))
  const path = `${agent.path}/runs/${run.id}`
  runPaths.push(path)
  await waitForRun(path, "running")
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const nextTurns = [...turns].filter(([sessionId]) => !previousSessions.has(sessionId))
    if (nextTurns.length > 0) {
      assert.equal(nextTurns.length, 1)
      const [entry] = nextTurns
      assert.ok(entry)
      return { id: run.id, token: entry[1].token }
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error("Runner did not receive a token for the run")
}

let run: Awaited<ReturnType<typeof startRun>> | undefined
before(async () => { run = await startRun(a) })
beforeEach(async () => { await denyPending() })

function execute(name: string, path?: Record<string, string>, body?: object, query?: Record<string, string>) {
  assert.ok(run, "runner must have captured the agent's run token")
  return den.callMcpTool(run.token, "execute_capability", { name, path, body, query })
}

async function listRunPermissions(query: { record: string } | { for: string }) {
  const listed = await execute("listRecordPermissions", undefined, undefined, query)
  assertAllowed(listed)
  return recordPermissionListSchema.parse(listed.body).permissions
}

const updateRoutine = (id: string, routineId: string, body: UpdatePersonalAgentRoutine) => execute(routineTool, { id, routineId }, body)
const updateOwnRoutine = (body: UpdatePersonalAgentRoutine) => updateRoutine(a.id, a.routine.id, body)
const readAutomation = async (id: string) => automationDetailSchema.parse(await expectStatus(asDana("GET", `/v1/automations/${id}`), 200))
const readOwnRoutine = () => readAutomation(a.routine.id)
const readAgent = async (path = a.path) => personalAgentDetailSchema.parse(await expectStatus(asDana("GET", path), 200))
const readMemory = async () => personalAgentMemorySchema.parse(await expectStatus(asDana("GET", `${a.path}/memory`), 200))
const readRoutines = async () => personalAgentRoutineListSchema.parse(await expectStatus(asDana("GET", `${a.path}/routines`), 200)).items
const readPermissions = async (id = a.id) => recordPermissionListSchema.parse(await expectStatus(asDana("GET", `${permissionsPath}?record=agent:${id}`), 200)).permissions
const pendingRequests = async (path = a.path) => personalAgentRequestListSchema.parse(await expectStatus(asDana("GET", `${path}/requests`), 200)).items
  .filter(({ status }) => status === "pending")
const pendingIds = async (path = a.path) => (await pendingRequests(path)).map(({ id }) => id).sort()

// Compare parsed details without the three timestamps a live run renews independently of edits.
function routineSnapshot({ latestRun, ...detail }: AutomationDetail) {
  if (latestRun === null) return { ...detail, latestRun }
  const { heartbeatAt: _heartbeatAt, leaseExpiresAt: _leaseExpiresAt, updatedAt: _updatedAt, ...run } = latestRun
  return { ...detail, latestRun: run }
}

async function denyPending() {
  for (const { id } of await pendingRequests()) {
    await expectStatus(asDana("POST", `${a.path}/requests/${id}/decision`, { decision: "deny" }), 200)
  }
  assert.deepEqual(await pendingIds(), [])
}

async function resetPermissions() {
  await expectStatus(asDana("POST", `${permissionsPath}/reset`, { record: ownRecord }), 200)
}

async function grantRoutineWrite(options: { once?: boolean } = {}) {
  const { permission } = recordPermissionResponseSchema.parse(await expectStatus(asDana("POST", permissionsPath, {
    ...routineGrant, ...options,
  }), 200))
  assert.equal(permission.asksFirst, false)
  return permission
}

function permissionRowsFor(agentId: string) {
  return and(eq(RecordPermissionTable.organizationId, organizationId), eq(RecordPermissionTable.recordId, agentId))
}

function assertAllowed(result: McpToolResult) {
  assert.equal(result.isError, false, result.raw)
}

function assertError(result: McpToolResult, error: string, message?: RegExp) {
  assert.equal(result.isError, true, result.raw)
  assert.equal(field(result.body, "error"), error, result.raw)
  if (error === "policy_blocked") {
    const refusal = text(field(result.body, "message"), "refusal message")
    assert.ok(refusal.length > 0)
    if (message) assert.match(refusal, message)
  }
}

async function assertAsks(toolName: string, call: () => Promise<McpToolResult>) {
  const previous = await pendingIds()
  assertError(await call(), "needs_approval")
  const pending = await pendingRequests()
  assert.deepEqual(pending.filter(({ id }) => previous.includes(id)).map(({ id }) => id).sort(), previous)
  const added = pending.filter(({ id }) => !previous.includes(id))
  assert.equal(added.length, 1)
  const [request] = added
  assert.equal(request?.kind, "tool")
  assert.equal(request.toolName, toolName)
  assert.equal(request.runId, run?.id)
}

async function assertRoutineCreationAsks() {
  const previous = await readRoutines()
  const tool = "createPersonalAgentRoutine"
  await assertAsks(tool, () => execute(tool, { id: a.id }, { name: "Another routine", instructions: brief, schedule }))
  assert.deepEqual((await readRoutines()).map(routineSnapshot), previous.map(routineSnapshot))
}

const wrongRoutine = /That routine does not belong to this agent\./

test("routine snapshots ignore lease renewal but retain routine and run changes", async () => {
  const detail = await readOwnRoutine()
  assert.ok(detail.latestRun)
  assert.equal(detail.latestRun.status, "running")
  const now = 1_800_000_000_000
  const latestRun = { ...detail.latestRun, heartbeatAt: now, leaseExpiresAt: now + 60_000, updatedAt: now }
  const original = { ...detail, latestRun }
  const renewed = { ...detail, latestRun: {
    ...latestRun,
    heartbeatAt: latestRun.heartbeatAt + 10_000,
    leaseExpiresAt: latestRun.leaseExpiresAt + 10_000,
    updatedAt: latestRun.updatedAt + 10_000,
  } }
  const snapshot = routineSnapshot(original)
  assert.notDeepEqual(renewed, original)
  assert.deepEqual(routineSnapshot(renewed), snapshot)

  assert.notDeepEqual(routineSnapshot({ ...original, automation: { ...original.automation, name: "Unexpected rename" } }), snapshot)
  assert.notDeepEqual(routineSnapshot({ ...original, revision: { ...original.revision, instructions: "Unexpected edit" } }), snapshot)
  assert.notDeepEqual(routineSnapshot({ ...original, latestRun: { ...latestRun, id: "another-run" } }), snapshot)
  assert.notDeepEqual(routineSnapshot({ ...original, latestRun: { ...latestRun, status: "succeeded" } }), snapshot)

  const unrun = await readAutomation(b.routine.id)
  assert.equal(unrun.latestRun, null)
  assert.deepEqual(routineSnapshot(unrun), unrun)
  const list = [original, unrun].map(routineSnapshot)
  assert.deepEqual([renewed, unrun].map(routineSnapshot), list)
  assert.notDeepEqual([renewed].map(routineSnapshot), list)
  assert.notDeepEqual([unrun, renewed].map(routineSnapshot), list)
})

test("a new agent gets four starter write permissions in record order", async () => {
  const permissions = await readPermissions()
  assert.equal(permissions.length, 4)
  for (const permission of permissions) {
    assert.equal(permission.source, "starter")
    assert.equal(permission.record.kind, "agent")
    assert.equal(permission.record.id, a.id)
    assert.equal(permission.record.name, "Agent A")
    assert.deepEqual(permission.who, { kind: "agent", id: a.id, name: "Agent A" })
  }
  assert.deepEqual(permissions.map(({ record, access, asksFirst }) => [record.part, access, asksFirst]), [
    [null, "write", false],
    ["brief", "write", true],
    ["routines", "write", true],
    ["memory", "write", false],
  ])
})

test("starter permissions allow a rename but ask before changing the brief or a routine", async () => {
  const initial = await readAgent()
  assert.equal(initial.agent.name, "Agent A")
  assert.equal(initial.revision.brief, brief)
  const pending = await pendingIds()
  const name = "Renamed Agent A"
  assertAllowed(await execute(agentTool, { id: a.id }, { name }))
  assert.equal((await readAgent()).agent.name, name)
  assert.deepEqual(await pendingIds(), pending)

  await assertAsks(agentTool, () => execute(agentTool, { id: a.id }, { brief: "Change my instructions." }))
  assert.equal((await readAgent()).revision.brief, initial.revision.brief)
  const routine = await readOwnRoutine()
  assert.equal(routine.automation.name, a.routine.name)
  await assertAsks(routineTool, () => updateOwnRoutine({ name: "Rename the routine" }))
  assert.deepEqual(routineSnapshot(await readOwnRoutine()), routineSnapshot(routine))
})

test("a rename allowed by a record permission records its use", async () => {
  const uses = () => db.$primary.select().from(PersonalAgentEventTable).where(and(
    eq(PersonalAgentEventTable.organization_id, organizationId),
    eq(PersonalAgentEventTable.agent_id, normalizeDenTypeId("personalAgent", a.id)),
    eq(PersonalAgentEventTable.action, "permission.used"),
  ))
  const previous = new Set((await uses()).map(({ id }) => id))
  const permission = (await readPermissions()).find(({ record, access, who, asksFirst }) =>
    record.kind === "agent" && record.part === null && access === "write" && who.kind === "agent" && who.id === a.id && !asksFirst,
  )
  assert.ok(permission)
  const name = "Daily report agent"
  assert.notEqual((await readAgent()).agent.name, name)
  assertAllowed(await execute(agentTool, { id: a.id }, { name }))
  assert.equal((await readAgent()).agent.name, name)
  const added = (await uses()).filter(({ id }) => !previous.has(id))
  const [event] = added
  assert.equal(added.length, 1)
  assert.ok(event)
  assert.equal(event.action, "permission.used")
  assert.equal(event.actor_member_id, normalizeDenTypeId("member", dana.memberId))
  assert.equal(event.detail.operation, agentTool)
  assert.equal(event.detail.records, "agent")
  assert.ok(text(event.detail.permissions, "event permission IDs").split(",").includes(permission.id))
})

test("starter permissions allow a memory note but still ask before creating a routine", async () => {
  const note = "The report is due on Fridays."
  const memory = await readMemory()
  assert.equal(memory.notes.includes(note), false)
  const pending = await pendingIds()
  assertAllowed(await execute(memoryTool, { id: a.id }, { note }))
  const saved = await readMemory()
  assert.ok(saved.notes.includes(note), saved.notes)
  assert.equal(saved.version, memory.version + 1)
  assert.deepEqual(await pendingIds(), pending)
  await assertRoutineCreationAsks()
})

test("a routine write permission allows editing but still asks before creating a routine", async () => {
  await resetPermissions()
  await grantRoutineWrite()
  const pending = await pendingIds()
  const initial = await readOwnRoutine()
  const name = "Updated routine"
  assert.notEqual(initial.automation.name, name)
  assertAllowed(await updateOwnRoutine({ name }))
  assert.equal((await readOwnRoutine()).automation.name, name)

  assert.equal(initial.automation.state, "active")
  assertAllowed(await updateOwnRoutine({ active: false }))
  assert.equal((await readOwnRoutine()).automation.state, "inactive")
  assertAllowed(await updateOwnRoutine({ active: true }))
  assert.equal((await readOwnRoutine()).automation.state, "active")

  const changedSchedule = { ...schedule, hour: 10 }
  assert.deepEqual(initial.revision.schedule, schedule)
  assertAllowed(await updateOwnRoutine({ schedule: changedSchedule }))
  assert.deepEqual((await readOwnRoutine()).revision.schedule, changedSchedule)

  const instructions = "Read the latest report."
  assert.equal(initial.revision.instructions, brief)
  assertAllowed(await updateOwnRoutine({ instructions }))
  assert.equal((await readOwnRoutine()).revision.instructions, instructions)
  assert.deepEqual(await pendingIds(), pending)
  await assertRoutineCreationAsks()
})

test("a routine write permission does not let the agent edit another agent's routine", async () => {
  await resetPermissions()
  await grantRoutineWrite()
  const other = await readAutomation(b.routine.id)
  const own = await readOwnRoutine()
  const pending = await pendingIds()
  assertError(await updateRoutine(a.id, b.routine.id, { name: "Wrong routine" }), "policy_blocked", wrongRoutine)
  assertError(await updateRoutine(b.id, b.routine.id, { name: "Wrong agent" }), "policy_blocked", /only change itself/)
  assert.deepEqual(await readAutomation(b.routine.id), other)
  assert.deepEqual(routineSnapshot(await readOwnRoutine()), routineSnapshot(own))
  assert.deepEqual(await pendingIds(), pending)
})

test("a routine write permission does not let the agent edit an archived routine", async () => {
  await resetPermissions()
  await grantRoutineWrite()
  const { id } = await createRoutine(a.path, "To archive")
  await expectStatus(asDana("DELETE", `/v1/automations/${id}`), 200)
  const archived = await readAutomation(id)
  assert.equal(archived.automation.state, "archived")
  const pending = await pendingIds()
  assertError(await updateRoutine(a.id, id, { name: "Archived rename" }), "policy_blocked", wrongRoutine)
  assert.deepEqual(await readAutomation(id), archived)
  assert.deepEqual(await pendingIds(), pending)
})

test("a routine write permission does not let the agent edit a standalone Automation", async () => {
  await resetPermissions()
  await grantRoutineWrite()
  const standalone = automationDetailSchema.parse(await expectStatus(asDana("POST", "/v1/cloud-automations", {
    name: "Standalone Automation", schedule,
    action: { kind: "agent", instructions: "Prepare the report.", model: AUTOMATION_CLOUD_DEFAULT_MODEL },
  }), 201))
  const id = standalone.automation.id
  const pending = await pendingIds()
  assertError(await updateRoutine(a.id, id, { name: "Not a routine" }), "policy_blocked", wrongRoutine)
  assertError(await execute("updateAutomation", { id }, { name: "Not permitted" }), "policy_blocked", /cannot change Automations/)
  assert.deepEqual(await readAutomation(id), standalone)
  assert.deepEqual(await pendingIds(), pending)
})

test("an organization Block and an explicit agent Ask both win over a routine write permission", async () => {
  await resetPermissions()
  await grantRoutineWrite()
  const pending = await pendingIds()
  const name = "Routine before tool rules"
  assert.notEqual((await readOwnRoutine()).automation.name, name)
  assertAllowed(await updateOwnRoutine({ name }))
  const previous = await readOwnRoutine()
  assert.equal(previous.automation.name, name)
  assert.deepEqual(await pendingIds(), pending)

  await expectStatus(asDana("PUT", orgPolicyPath, { toolPolicy: { tools: { openwork: { [routineTool]: "block" } } } }), 200)
  try {
    assertError(await updateOwnRoutine({ name: "Blocked update" }), "policy_blocked", /is turned off for this agent/)
    assert.deepEqual(routineSnapshot(await readOwnRoutine()), routineSnapshot(previous))
    assert.deepEqual(await pendingIds(), pending)
  } finally {
    await expectStatus(asDana("PUT", orgPolicyPath, { toolPolicy: { tools: {} } }), 200)
  }
  const edit = { name: "Routine after Ask is removed" }
  await expectStatus(asDana("PATCH", a.path, { toolPolicy: { ...openWorkOn, tools: { openwork: { [routineTool]: "ask" } } } }), 200)
  try {
    await assertAsks(routineTool, () => updateOwnRoutine(edit))
    assert.deepEqual(routineSnapshot(await readOwnRoutine()), routineSnapshot(previous))
  } finally {
    await expectStatus(asDana("PATCH", a.path, { toolPolicy: openWorkOn }), 200)
  }
  const pendingAfterAsk = await pendingIds()
  assertAllowed(await updateOwnRoutine(edit))
  assert.equal((await readOwnRoutine()).automation.name, edit.name)
  assert.deepEqual(await pendingIds(), pendingAfterAsk)
})

test("revoking the routine write permission makes routine edits ask again", async () => {
  await resetPermissions()
  const { id } = await grantRoutineWrite()
  assert.ok((await readPermissions()).some((permission) => permission.id === id))
  const pending = await pendingIds()
  const name = "Routine before revocation"
  assert.notEqual((await readOwnRoutine()).automation.name, name)
  assertAllowed(await updateOwnRoutine({ name }))
  const previous = await readOwnRoutine()
  assert.equal(previous.automation.name, name)
  assert.deepEqual(await pendingIds(), pending)

  await expectStatus(asDana("DELETE", `${permissionsPath}/${id}`), 200)
  assert.equal((await readPermissions()).some((permission) => permission.id === id), false)
  await assertAsks(routineTool, () => updateOwnRoutine({ name: "Routine after revocation" }))
  assert.deepEqual(routineSnapshot(await readOwnRoutine()), routineSnapshot(previous))
})

test("an asks-first record overrides explicit tool Allow, but revoking it restores tool Allow until regranted", async () => {
  await resetPermissions()
  const starter = (await readPermissions()).find(({ record }) => record.part === "routines")
  assert.ok(starter?.asksFirst)
  const tools = { openwork: { [routineTool]: "allow", [agentTool]: "allow" } }
  await expectStatus(asDana("PATCH", a.path, { toolPolicy: { ...openWorkOn, tools } }), 200)
  try {
    const agent = await readAgent()
    await assertAsks(agentTool, () => execute(agentTool, { id: a.id }, { name: "Combined edit", brief: "Summarize the latest report." }))
    const unchanged = await readAgent()
    assert.equal(unchanged.agent.name, agent.agent.name)
    assert.equal(unchanged.revision.brief, agent.revision.brief)

    const routine = await readOwnRoutine()
    const edit = { name: "Routine allowed by tool policy" }
    assert.notEqual(routine.automation.name, edit.name)
    await assertAsks(routineTool, () => updateOwnRoutine(edit))
    assert.deepEqual(routineSnapshot(await readOwnRoutine()), routineSnapshot(routine))
    for (const request of await pendingRequests()) {
      assert.deepEqual(request.canDecide, ["deny", "allow_once"])
    }
    await denyPending()

    await expectStatus(asDana("DELETE", `${permissionsPath}/${starter.id}`), 200)
    assert.equal((await readPermissions()).some(({ record }) => record.part === "routines"), false)
    assertAllowed(await updateOwnRoutine(edit))
    const saved = await readOwnRoutine()
    assert.equal(saved.automation.name, edit.name)
    assert.deepEqual(await pendingIds(), [])

    const { permission } = recordPermissionResponseSchema.parse(await expectStatus(asDana("POST", permissionsPath, {
      ...routineGrant, asksFirst: true,
    }), 200))
    assert.equal(permission.asksFirst, true)
    await assertAsks(routineTool, () => updateOwnRoutine({ name: "Routine after regrant" }))
    assert.deepEqual(routineSnapshot(await readOwnRoutine()), routineSnapshot(saved))
  } finally {
    await expectStatus(asDana("PATCH", a.path, { toolPolicy: openWorkOn }), 200)
  }
})

test("a one-time routine write permission allows just the first edit", async () => {
  await resetPermissions()
  const permission = await grantRoutineWrite({ once: true })
  assert.equal(permission.once, true)
  const name = "Routine with one-time permission"
  assert.notEqual((await readOwnRoutine()).automation.name, name)
  const pending = await pendingIds()
  assertAllowed(await updateOwnRoutine({ name }))
  const saved = await readOwnRoutine()
  assert.equal(saved.automation.name, name)
  assert.deepEqual(await pendingIds(), pending)
  assert.equal((await readPermissions()).some(({ id }) => id === permission.id), false)

  await assertAsks(routineTool, () => updateOwnRoutine({ name: "Second edit" }))
  assert.deepEqual(routineSnapshot(await readOwnRoutine()), routineSnapshot(saved))
})

test("an expired routine write permission does not skip approval", async () => {
  await resetPermissions()
  const permission = await grantRoutineWrite()
  const where = and(permissionRowsFor(a.id), eq(RecordPermissionTable.id, normalizeDenTypeId("recordPermission", permission.id)))
  const expiresAt = new Date(Date.now() - 60_000)
  await db.update(RecordPermissionTable).set({ expiresAt }).where(where)
  const [expired] = await db.$primary.select().from(RecordPermissionTable).where(where)
  assert.deepEqual(expired?.expiresAt, expiresAt)
  assert.equal((await readPermissions()).some(({ id }) => id === permission.id), false)
  const previous = await readOwnRoutine()
  await assertAsks(routineTool, () => updateOwnRoutine({ name: "Edit after expiry" }))
  assert.deepEqual(routineSnapshot(await readOwnRoutine()), routineSnapshot(previous))
})

test("a run can list its record permissions but cannot change them", async () => {
  await resetPermissions()
  const permission = await grantRoutineWrite()
  const previous = await readPermissions()
  const pending = await pendingIds()
  for (const [name, path, body] of [
    ["grantRecordPermission", undefined, { ...routineGrant, asksFirst: true }],
    ["revokeRecordPermission", { permissionId: permission.id }, undefined],
    ["resetRecordPermissions", undefined, { record: ownRecord }],
    ["grantPersonalAgentRecordPermission", { id: a.id }, { recordKind: "agent_routines", subject: ownRecord, access: "write", asksFirst: true }],
    ["revokePersonalAgentRecordPermission", { id: a.id, permissionId: permission.id }, undefined],
    ["resetPersonalAgentRecordPermissions", { id: a.id }, undefined],
  ] as const) {
    assertError(await execute(name, path, body), "unknown_capability")
    assert.deepEqual(await readPermissions(), previous)
  }
  const reference = `agent:${a.id}`
  assert.deepEqual(await listRunPermissions({ record: reference }), previous)
  const routinePermissions = previous.filter(({ record }) => record.part === "routines")
  assert.deepEqual(routinePermissions.map(({ id }) => id), [permission.id])
  assert.deepEqual(await listRunPermissions({ record: `${reference}/routines` }), routinePermissions)
  assert.deepEqual(await listRunPermissions({ for: reference }), previous)
  assert.deepEqual(await pendingIds(), pending)
})

test("a run can list another agent's permissions through the owner but cannot change that agent", async () => {
  const previous = await readAgent(b.path)
  const permissions = await readPermissions(b.id)
  assert.equal(permissions.length, 4)
  const pending = await pendingIds()
  const otherPending = await pendingIds(b.path)
  assert.deepEqual(await listRunPermissions({ record: `agent:${b.id}` }), permissions)
  assertError(await execute(agentTool, { id: b.id }, { name: "Wrong agent" }), "policy_blocked", /only change itself/)
  assert.deepEqual(await readAgent(b.path), previous)
  assert.deepEqual(await readPermissions(b.id), permissions)
  assert.deepEqual(await pendingIds(), pending)
  assert.deepEqual(await pendingIds(b.path), otherPending)
})

test("a connector that was never turned on still prevents an allowed rename", async () => {
  const d = await createAgent("Agent D", "D's routine")
  const permissions = await readPermissions(d.id)
  assert.equal(permissions.length, 4)
  assert.ok(permissions.some(({ record, access, source, asksFirst }) => record.kind === "agent" && record.part === null && access === "write" && source === "starter" && !asksFirst))
  const off = await startRun(d)
  const previous = await readAgent(d.path)
  assert.equal(previous.agent.name, "Agent D")
  const pending = await pendingIds(d.path)
  const name = "Connector rename"
  const rename = () => den.callMcpTool(off.token, "execute_capability", { name: agentTool, path: { id: d.id }, body: { name } })
  assertError(await rename(), "policy_blocked", /is off for this agent/)
  assert.equal((await readAgent(d.path)).agent.name, previous.agent.name)
  assert.deepEqual(await pendingIds(d.path), pending)

  await expectStatus(asDana("PATCH", d.path, { toolPolicy: openWorkOn }), 200)
  assertAllowed(await rename())
  assert.equal((await readAgent(d.path)).agent.name, name)
  assert.deepEqual(await pendingIds(d.path), pending)
})

test("an agent with no rows, as one created before this feature, keeps the old approval behavior and gains nothing", async () => {
  await resetPermissions()
  const where = permissionRowsFor(a.id)
  await db.delete(RecordPermissionTable).where(where)
  const readRows = () => db.$primary.select().from(RecordPermissionTable).where(where)
  assert.deepEqual(await readRows(), [])
  assert.deepEqual(await readPermissions(), [])

  const previous = await readAgent()
  const routine = await readOwnRoutine()
  const other = await readAutomation(b.routine.id)
  const memory = await readMemory()
  await assertAsks(agentTool, () => execute(agentTool, { id: a.id }, { name: "Legacy rename" }))
  assert.equal((await readAgent()).agent.name, previous.agent.name)
  await assertAsks(routineTool, () => updateOwnRoutine({ name: "Legacy routine edit" }))
  assert.deepEqual(routineSnapshot(await readOwnRoutine()), routineSnapshot(routine))
  await assertAsks(memoryTool, () => execute(memoryTool, { id: a.id }, { note: "Legacy note." }))
  assert.deepEqual(await readMemory(), memory)
  await denyPending()
  await assertAsks(routineTool, () => updateRoutine(a.id, b.routine.id, { name: "Legacy mismatched routine" }))
  assert.deepEqual(await readAutomation(b.routine.id), other)
  assert.deepEqual(routineSnapshot(await readOwnRoutine()), routineSnapshot(routine))

  const tools = { openwork: { [routineTool]: "allow" } }
  await expectStatus(asDana("PATCH", a.path, { toolPolicy: { ...openWorkOn, tools } }), 200)
  try {
    const pending = await pendingIds()
    const name = "Legacy edit with explicit tool Allow"
    assertAllowed(await updateOwnRoutine({ name }))
    assert.equal((await readOwnRoutine()).automation.name, name)
    assert.deepEqual(await pendingIds(), pending)
  } finally {
    await expectStatus(asDana("PATCH", a.path, { toolPolicy: openWorkOn }), 200)
  }
  assert.deepEqual(await readRows(), [])
  assert.deepEqual(await readPermissions(), [])
})
