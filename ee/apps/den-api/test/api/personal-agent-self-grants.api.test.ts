import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { AUTOMATION_CLOUD_DEFAULT_MODEL, automationDetailSchema, automationRunReceiptSchema } from "@openwork/types/automations"
import { personalAgentDetailSchema, personalAgentRequestListSchema, personalAgentRunResponseSchema, type UpdatePersonalAgentRoutine } from "@openwork/types/den/personal-agents"
import { ALL_SELF_GRANTS, SAFE_SELF_GRANTS, selfGrantExperiment } from "../../src/personal-agents/self-grants.js"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"
import { bootDen, field, startFakeHttpServer, summary, text, type McpToolResult } from "./harness.js"

const originalGrants = selfGrantExperiment.grants
const restoreCatalog = stubPublicModelCatalog()
let holdRun = true
let turn: { messageId: string; token: string; model: string } | undefined
const runner = await startFakeHttpServer((request, raw, response) => {
  const url = new URL(request.url ?? "/", "http://runner")
  response.setHeader("content-type", "application/json")
  if (request.method === "POST" && url.pathname === "/v1/sessions") {
    response.writeHead(201).end(JSON.stringify({ id: "self-grants-fixture-session" })); return
  }
  if (request.method === "POST" && url.pathname.endsWith("/turns")) {
    const body: unknown = JSON.parse(raw)
    turn = { messageId: text(field(body, "messageId"), "message id"), token: text(field(body, "credentials", "mcpToken"), "run token"), model: text(field(body, "model"), "model") }
    response.writeHead(202).end(JSON.stringify({ state: "queued" })); return
  }
  response.end(JSON.stringify({
    turns: turn ? [{ messageId: turn.messageId, status: holdRun ? "running" : "completed", model: turn.model, error: null, usage: { inputTokens: 120, cachedInputTokens: 0, outputTokens: 30 } }] : [],
    messages: [], finalAssistantText: "Checked the routine.", status: holdRun ? "running" : "idle",
  }))
})
const den = await bootDen({ env: {
  ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud", DEN_HEADLESS_RUNNER_URL: runner.url,
  DEN_HEADLESS_RUNNER_TOKEN: "fixture-runner-token-at-least-thirty-two-characters", DEN_HEADLESS_RUNNER_POLL_INTERVAL_MS: "25",
} })
let runId: string | undefined
after(async () => {
  selfGrantExperiment.grants = originalGrants
  holdRun = false
  try {
    if (runId) await waitForRun(runId, "succeeded")
  } finally {
    await runner.close()
    await den.close()
    restoreCatalog()
  }
})

async function expectStatus<T extends { status: number; body: unknown }>(pending: Promise<T>, status: number) {
  const result = await pending
  assert.equal(result.status, status, JSON.stringify(result.body))
  return result.body
}

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana"), "Self grants fixture")
await expectStatus(den.setFeature(orgId, "personalAgents", true), 200)
await grantGatewayModels(den, dana, orgId, [dana])
const asDana = den.as(dana, orgId)
const agentsPath = "/v1/personal-agents"
const brief = "Check the routine."
const schedule = { kind: "daily", hour: 8, minute: 0, timezone: "UTC" } as const
const openWorkOn = { connections: { openwork: "allow" } }
const routineTool = "updatePersonalAgentRoutine"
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
await expectStatus(asDana("PATCH", a.path, { toolPolicy: openWorkOn }), 200)
const standalone = automationDetailSchema.parse(await expectStatus(asDana("POST", "/v1/cloud-automations", {
  name: "Standalone Automation", schedule,
  action: { kind: "agent", instructions: "Prepare the report.", model: AUTOMATION_CLOUD_DEFAULT_MODEL },
}), 201))

async function waitForRun(id: string, status: "running" | "succeeded") {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const read = await asDana("GET", `${a.path}/runs/${id}`)
    assert.equal(read.status, 200, summary(read))
    const { run } = automationRunReceiptSchema.parse(read.body)
    if (run.status === status && turn) return
    assert.equal(run.finishedAt, null, JSON.stringify(run.error))
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`Run did not reach ${status}`)
}

before(async () => {
  const { run } = personalAgentRunResponseSchema.parse(await expectStatus(asDana("POST", `${a.path}/run`, { routineId: a.routine.id }), 202))
  runId = run.id
  await waitForRun(run.id, "running")
})

function execute(name: string, path: Record<string, string>, body: object) {
  assert.ok(turn, "runner must have captured a run token")
  return den.callMcpTool(turn.token, "execute_capability", { name, path, body })
}

const updateRoutine = (id: string, routineId: string, body: UpdatePersonalAgentRoutine) => execute(routineTool, { id, routineId }, body)
const updateOwnRoutine = (body: UpdatePersonalAgentRoutine) => updateRoutine(a.id, a.routine.id, body)
const readAutomation = async (id: string) => automationDetailSchema.parse(await expectStatus(asDana("GET", `/v1/automations/${id}`), 200))
const readOwnRoutine = () => readAutomation(a.routine.id)
const readAgent = async () => personalAgentDetailSchema.parse(await expectStatus(asDana("GET", a.path), 200))
const pendingTools = async () => personalAgentRequestListSchema.parse(await expectStatus(asDana("GET", `${a.path}/requests`), 200)).items
  .filter(({ status, kind }) => status === "pending" && kind === "tool")
const pendingIds = async () => (await pendingTools()).map(({ id }) => id).sort()
const updatedName = "Updated routine"

function assertRefusal(result: McpToolResult, error: "needs_approval" | "policy_blocked", message?: RegExp) {
  assert.equal(result.isError, true, result.raw)
  assert.equal(field(result.body, "error"), error, result.raw)
  if (message) assert.match(text(field(result.body, "message"), "refusal message"), message)
}

test("off: renaming its own routine still asks", async () => {
  selfGrantExperiment.grants = () => []
  assertRefusal(await updateOwnRoutine({ name: updatedName }), "needs_approval")
  assert.equal((await readOwnRoutine()).automation.name, a.routine.name)
  const requests = await pendingTools()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].toolName, routineTool)
  assert.equal(requests[0].runId, runId)
})

test("safe grants: renaming its own routine needs no approval", async () => {
  selfGrantExperiment.grants = () => SAFE_SELF_GRANTS
  const pending = await pendingIds()
  const updated = await updateOwnRoutine({ name: updatedName })
  assert.equal(updated.isError, false, updated.raw)
  assert.equal((await readOwnRoutine()).automation.name, updatedName)
  assert.deepEqual(await pendingIds(), pending)
})

test("safe grants: pausing its own routine succeeds, but resuming, rewriting, and rescheduling still ask", async () => {
  selfGrantExperiment.grants = () => SAFE_SELF_GRANTS
  const pending = await pendingIds()
  assert.equal((await readOwnRoutine()).automation.state, "active")
  const paused = await updateOwnRoutine({ active: false })
  assert.equal(paused.isError, false, paused.raw)
  const pausedRoutine = await readOwnRoutine()
  assert.equal(pausedRoutine.automation.state, "inactive")
  assert.deepEqual(await pendingIds(), pending)
  for (const body of [
    { active: true },
    { instructions: "Rewrite the routine." },
    { schedule: { ...schedule, hour: 10 } },
    { name: "Unapproved name", instructions: "Rewrite while renaming." },
  ]) {
    assertRefusal(await updateOwnRoutine(body), "needs_approval")
    assert.deepEqual(await readOwnRoutine(), pausedRoutine)
  }
})

test("all grants: rewriting its own routine needs no approval", async () => {
  selfGrantExperiment.grants = () => ALL_SELF_GRANTS
  const pending = await pendingIds()
  const instructions = "Read the latest report."
  const rewritten = await updateOwnRoutine({ instructions })
  assert.equal(rewritten.isError, false, rewritten.raw)
  assert.equal((await readOwnRoutine()).revision.instructions, instructions)
  assert.deepEqual(await pendingIds(), pending)
})

test("safe grants: another agent's routine is refused", async () => {
  selfGrantExperiment.grants = () => SAFE_SELF_GRANTS
  const pending = await pendingIds()
  assertRefusal(await updateRoutine(a.id, b.routine.id, { name: "Wrong routine" }), "policy_blocked", /That routine does not belong to this agent\./)
  assertRefusal(await updateRoutine(b.id, b.routine.id, { name: "Wrong agent" }), "policy_blocked", /only change itself/)
  assert.equal((await readAutomation(b.routine.id)).automation.name, b.routine.name)
  assert.deepEqual(await pendingIds(), pending)
})

test("safe grants: the owner's standalone Automation is refused", async () => {
  selfGrantExperiment.grants = () => SAFE_SELF_GRANTS
  const pending = await pendingIds()
  const id = standalone.automation.id
  assertRefusal(await updateRoutine(a.id, id, { name: "Not a routine" }), "policy_blocked", /That routine does not belong to this agent\./)
  assertRefusal(await execute("updateAutomation", { id }, { name: "Not permitted" }), "policy_blocked", /cannot change Automations/)
  assert.deepEqual(await readAutomation(id), standalone)
  assert.deepEqual(await pendingIds(), pending)
})

test("safe grants: an archived routine of its own is refused", async () => {
  selfGrantExperiment.grants = () => SAFE_SELF_GRANTS
  const { id } = await createRoutine(a.path, "To archive")
  await expectStatus(asDana("DELETE", `/v1/automations/${id}`), 200)
  const archived = await readAutomation(id)
  assert.equal(archived.automation.state, "archived")
  const pending = await pendingIds()
  assertRefusal(await updateRoutine(a.id, id, { name: "Archived rename" }), "policy_blocked", /That routine does not belong to this agent\./)
  assert.deepEqual(await readAutomation(id), archived)
  assert.deepEqual(await pendingIds(), pending)
})

test("safe grants: an organization Block still wins, then an explicit agent Ask still asks", async () => {
  selfGrantExperiment.grants = () => SAFE_SELF_GRANTS
  const routineRequests = async () => (await pendingTools()).filter(({ toolName }) => toolName === routineTool)
  for (const { id } of await routineRequests()) {
    await expectStatus(asDana("POST", `${a.path}/requests/${id}/decision`, { decision: "deny" }), 200)
  }
  assert.deepEqual(await routineRequests(), [])
  const previous = await readOwnRoutine()
  const pending = await pendingIds()
  await expectStatus(asDana("PUT", orgPolicyPath, { toolPolicy: { tools: { openwork: { [routineTool]: "block" } } } }), 200)
  try {
    assertRefusal(await updateOwnRoutine({ name: "Blocked update" }), "policy_blocked")
    assert.deepEqual(await readOwnRoutine(), previous)
    assert.deepEqual(await pendingIds(), pending)
  } finally {
    await expectStatus(asDana("PUT", orgPolicyPath, { toolPolicy: { tools: {} } }), 200)
  }
  await expectStatus(asDana("PATCH", a.path, { toolPolicy: { ...openWorkOn, tools: { openwork: { [routineTool]: "ask" } } } }), 200)
  const beforeAsk = await readOwnRoutine()
  assertRefusal(await updateOwnRoutine({ name: "Ask first" }), "needs_approval")
  assert.deepEqual(await readOwnRoutine(), beforeAsk)
  assert.equal((await routineRequests()).length, 1)
})

test("safe grants: renaming itself needs no approval, but changing its brief still asks", async () => {
  selfGrantExperiment.grants = () => SAFE_SELF_GRANTS
  const pending = await pendingIds()
  const name = "Renamed Agent A"
  const renamed = await execute("updatePersonalAgent", { id: a.id }, { name })
  assert.equal(renamed.isError, false, renamed.raw)
  assert.equal((await readAgent()).agent.name, name)
  assert.deepEqual(await pendingIds(), pending)
  assertRefusal(await execute("updatePersonalAgent", { id: a.id }, { brief: "Change my instructions." }), "needs_approval")
  assert.equal((await readAgent()).revision.brief, brief)
})
