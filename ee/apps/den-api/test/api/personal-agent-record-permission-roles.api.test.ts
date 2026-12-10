import assert from "node:assert/strict"
import { after, test } from "node:test"
import { setTimeout } from "node:timers/promises"
import { automationDetailSchema, automationRunReceiptSchema } from "@openwork/types/automations"
import {
  personalAgentDetailSchema,
  personalAgentPendingChangeSchema,
  personalAgentRecordPermissionListSchema,
  personalAgentRecordPermissionResponseSchema,
  personalAgentRequestListSchema,
  personalAgentRunResponseSchema,
} from "@openwork/types/den/personal-agents"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"
import { bootDen, field, startFakeHttpServer, summary, text, type Call, type McpToolResult } from "./harness.js"

const restoreCatalog = stubPublicModelCatalog()
const turns = new Map<string, { messageId: string; token: string; model: string }>()
const released = new Set<string>()
let sessionCount = 0
const sessionIdFor = (index: number) => `record-permission-roles-${index}`
const runner = await startFakeHttpServer((request, raw, response) => {
  const url = new URL(request.url ?? "/", "http://runner")
  response.setHeader("content-type", "application/json")
  if (request.method === "POST" && url.pathname === "/v1/sessions") {
    response.writeHead(201).end(JSON.stringify({ id: sessionIdFor(++sessionCount) }))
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
  const done = released.has(sessionId)
  response.end(JSON.stringify({
    turns: turn ? [{ messageId: turn.messageId, model: turn.model, status: done ? "completed" : "running", error: null, usage: { inputTokens: 120, cachedInputTokens: 0, outputTokens: 30 } }] : [],
    messages: [], finalAssistantText: "Checked the routine.", status: done ? "idle" : "running",
  }))
})
const den = await bootDen({ env: {
  ...gatewayFixtureEnv,
  DEN_DEPLOYMENT: "cloud",
  DEN_HEADLESS_RUNNER_URL: runner.url,
  DEN_HEADLESS_RUNNER_TOKEN: "fixture-runner-token-at-least-thirty-two-characters",
  DEN_HEADLESS_RUNNER_POLL_INTERVAL_MS: "25",
} })
after(async () => {
  await runner.close()
  await den.close()
  restoreCatalog()
})

async function expectStatus(response: Promise<Call>, status: number, step = "API call") {
  const result = await response
  assert.equal(result.status, status, `${step}: ${summary(result)}`)
  return result.body
}

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana"), "Record permissions fixture")
const priya = await den.newMember(dana, orgId, "Priya")
const sam = await den.newMember(dana, orgId, "Sam")
const asDana = den.as(dana, orgId)
const callers = { owner: asDana, collaborator: den.as(priya, orgId), manager: den.as(sam, orgId) }
await expectStatus(den.setFeature(orgId, "personalAgents", true), 200)
await grantGatewayModels(den, dana, orgId, [dana, priya, sam])
const brief = "Check the routine."
const { agent } = personalAgentDetailSchema.parse(await expectStatus(asDana("POST", "/v1/personal-agents", { name: "Morning Brief", brief }), 201))
const agentPath = `/v1/personal-agents/${agent.id}`
const permissionPath = `${agentPath}/record-permissions`
const { automation: routine } = automationDetailSchema.parse(await expectStatus(asDana("POST", `${agentPath}/routines`, {
  name: "Morning check", instructions: brief, schedule: { kind: "daily", hour: 8, minute: 0, timezone: "UTC" },
}), 201))
await expectStatus(asDana("PATCH", agentPath, { toolPolicy: { connections: { openwork: "allow" } } }), 200)
await expectStatus(asDana("PUT", `${agentPath}/shares/${priya.memberId}`, { role: "collaborator" }), 200)
await expectStatus(asDana("PUT", `${agentPath}/shares/${sam.memberId}`, { role: "manager" }), 200)

async function withRun<T>(role: keyof typeof callers, call: (token: string) => Promise<T>): Promise<T> {
  const as = callers[role]
  const sessionId = sessionIdFor(sessionCount + 1)
  const { run } = personalAgentRunResponseSchema.parse(await expectStatus(as("POST", `${agentPath}/run`, {}), 202, `Start ${role} run`))
  const receiptPath = `${agentPath}/runs/${run.id}`
  async function waitForRun(status: "running" | "succeeded") {
    let lastRun = run
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const receipt = automationRunReceiptSchema.parse(await expectStatus(as("GET", receiptPath), 200, `Read ${role} run`))
      lastRun = receipt.run
      const turn = turns.get(sessionId)
      if (lastRun.status === status && turn) return turn
      assert.equal(lastRun.finishedAt, null, `${role} run finished as ${lastRun.status}: ${JSON.stringify(lastRun.error)}`)
      await setTimeout(25)
    }
    throw new Error(`${role} run did not reach ${status} with a captured turn: ${lastRun.status} ${JSON.stringify(lastRun.error)}`)
  }
  const turn = await waitForRun("running")
  try {
    return await call(turn.token)
  } finally {
    released.add(sessionId)
    await waitForRun("succeeded")
  }
}

function execute(token: string, name: string, path: Record<string, string>, body: object) {
  return den.callMcpTool(token, "execute_capability", { name, path, body })
}

const renameAgent = (token: string, name: string) => execute(token, "updatePersonalAgent", { id: agent.id }, { name })
const renameRoutine = (token: string, name: string) => execute(token, "updatePersonalAgentRoutine", { id: agent.id, routineId: routine.id }, { name })
const readAgent = async () => personalAgentDetailSchema.parse(await expectStatus(asDana("GET", agentPath), 200)).agent
const readRoutine = async () => automationDetailSchema.parse(await expectStatus(asDana("GET", `/v1/automations/${routine.id}`), 200)).automation
const listPermissions = async () => personalAgentRecordPermissionListSchema.parse(await expectStatus(asDana("GET", permissionPath), 200)).permissions
const listRequests = async () => personalAgentRequestListSchema.parse(await expectStatus(asDana("GET", `${agentPath}/requests`), 200)).items
const pendingTools = async () => (await listRequests()).filter(({ status, kind }) => status === "pending" && kind === "tool").map(({ id }) => id).sort()
const routineGrant = { recordKind: "agent_routines", subject: { kind: "agent", id: agent.id }, access: "write" } as const

async function grantRoutineWrite() {
  const { permission } = personalAgentRecordPermissionResponseSchema.parse(await expectStatus(asDana("POST", permissionPath, routineGrant), 200))
  assert.equal(permission.recordKind, "agent_routines")
  assert.equal(permission.access, "write")
  assert.equal(permission.asksFirst, false)
  assert.equal(permission.source, "person")
}

function assertForbidden(result: McpToolResult, message: string) {
  assert.equal(result.status, 200, result.raw)
  assert.equal(result.rpcError, null, result.raw)
  assert.equal(result.isError, true, result.raw)
  assert.deepEqual(result.body, { error: "personal_agent_forbidden", message }, result.raw)
}

test("The owner's run renames the agent without asking", () => withRun("owner", async (token) => {
  const permissions = await listPermissions()
  assert.equal(permissions.length, 9)
  const write = permissions.find(({ recordKind, access }) => recordKind === "agent" && access === "write")
  assert.equal(write?.source, "starter")
  assert.equal(write?.asksFirst, false)
  const pending = await pendingTools()
  const name = "Morning Brief by Dana"
  const result = await renameAgent(token, name)
  assert.equal(result.isError, false, result.raw)
  assert.equal((await readAgent()).name, name)
  assert.deepEqual(await pendingTools(), pending)
}))

test("A collaborator's run cannot rename the agent", () => withRun("collaborator", async (token) => {
  const pending = await pendingTools()
  const { name } = await readAgent()
  const result = await renameAgent(token, "Morning Brief by Priya")
  assertForbidden(result, "Only the owner or a manager can change this agent.")
  assert.equal((await readAgent()).name, name)
  assert.deepEqual(await pendingTools(), pending)
}))

test("A manager's run asks the owner to rename the routine", async () => {
  await grantRoutineWrite()
  await withRun("manager", async (token) => {
    const pending = await pendingTools()
    const name = "Morning check by Sam"
    const result = await renameRoutine(token, name)
    assert.equal(result.status, 200, result.raw)
    assert.equal(result.isError, false, result.raw)
    const { request } = personalAgentPendingChangeSchema.parse(result.body)
    assert.equal(request.kind, "change")
    assert.equal(request.status, "pending")
    assert.deepEqual(request.requestedBy, { memberId: sam.memberId, name: "Sam" })
    assert.deepEqual(request.change, { routineId: routine.id, name })
    assert.equal((await readRoutine()).name, routine.name)
    const changes = (await listRequests()).filter(({ kind, status }) => kind === "change" && status === "pending")
    assert.deepEqual(changes.map(({ id }) => id), [request.id])
    assert.deepEqual(changes[0]?.requestedBy, { memberId: sam.memberId, name: "Sam" })
    assert.ok(changes[0]?.canDecide.includes("approve"))
    assert.deepEqual(await pendingTools(), pending)
  })
})

test("A manager's run renames the agent without asking", () => withRun("manager", async (token) => {
  const requests = await listRequests()
  const name = "Morning Brief by Sam"
  const result = await renameAgent(token, name)
  assert.equal(result.isError, false, result.raw)
  assert.equal((await readAgent()).name, name)
  assert.deepEqual(await listRequests(), requests)
}))

test("A collaborator's run cannot rename the routine", async () => {
  await grantRoutineWrite()
  await withRun("collaborator", async (token) => {
    const requests = await listRequests()
    const { name } = await readRoutine()
    const result = await renameRoutine(token, "Morning check by Priya")
    assertForbidden(result, "Only the owner or a manager can change this routine.")
    assert.equal((await readRoutine()).name, name)
    assert.deepEqual(await listRequests(), requests)
  })
})

test("No run can grant a record permission", async () => {
  const permissions = await listPermissions()
  const briefWrite = permissions.find(({ recordKind, access }) => recordKind === "agent_brief" && access === "write")
  assert.equal(briefWrite?.asksFirst, true)
  for (const role of ["owner", "manager", "collaborator"] as const) {
    await withRun(role, async (token) => {
      const result = await execute(token, "grantPersonalAgentRecordPermission", { id: agent.id }, {
        recordKind: "agent_brief", subject: { kind: "agent", id: agent.id }, access: "write",
      })
      assert.equal(result.isError, true, `${role}: ${result.raw}`)
      assert.equal(field(result.body, "error"), "unknown_capability", `${role}: ${result.raw}`)
      assert.deepEqual(await listPermissions(), permissions, role)
    })
  }
})
