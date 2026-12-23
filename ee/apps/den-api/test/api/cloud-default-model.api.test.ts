import assert from "node:assert/strict"
import { after, test } from "node:test"
import { setTimeout } from "node:timers/promises"
import { parseGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { AUTOMATION_CLOUD_DEFAULT_MODEL, automationDetailSchema, automationRunSchema } from "@openwork/types/automations"
import { personalAgentDetailSchema } from "@openwork/types/den/personal-agents"
import { bootDen, field, list, startFakeHttpServer, summary, text } from "./harness.js"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"

const restoreCatalog = stubPublicModelCatalog()
let runnerRequests = 0
const turns = new Map<string, { messageId: string; model: string; status: "completed" }>()
const runner = await startFakeHttpServer((request, raw, response) => {
  runnerRequests += 1
  const url = new URL(request.url ?? "/", "http://runner")
  response.setHeader("content-type", "application/json")
  if (request.method === "POST" && url.pathname === "/v1/sessions") {
    response.writeHead(201).end(JSON.stringify({ id: `fixture-session-${runnerRequests}` }))
  } else if (request.method === "POST" && url.pathname.endsWith("/turns")) {
    const body = JSON.parse(raw)
    const messageId = text(field(body, "messageId"), "run message")
    turns.set(messageId, { messageId, model: text(field(body, "model"), "run model"), status: "completed" })
    response.writeHead(202).end(JSON.stringify({ state: "accepted" }))
  } else {
    const turn = turns.get(url.searchParams.get("messageId") ?? "")
    response.end(JSON.stringify({ turns: turn ? [{ ...turn, error: null }] : [], messages: [], finalAssistantText: "Completed.", status: "idle" }))
  }
})
const den = await bootDen({ env: {
  ...gatewayFixtureEnv,
  DEN_DEPLOYMENT: "cloud",
  DEN_HEADLESS_RUNNER_URL: runner.url,
  DEN_HEADLESS_RUNNER_POLL_INTERVAL_MS: "25",
  DEN_HEADLESS_RUNNER_TOKEN: "r".repeat(32),
} })
after(async () => { await runner.close(); await den.close(); restoreCatalog() })

const schedule = { kind: "daily", hour: 8, minute: 0, timezone: "UTC" }
const instructions = "Prepare a report."
const defaultAction = { kind: "agent", instructions, model: AUTOMATION_CLOUD_DEFAULT_MODEL }

async function runAndRead(request: ReturnType<typeof den.as>, path: string) {
  const started = await request("POST", path, {})
  assert.equal(started.status, 202, summary(started))
  const { id } = automationRunSchema.parse(field(started.body, "run"))
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const receipt = await request("GET", `/v1/automation-runs/${id}`)
    assert.equal(receipt.status, 200, summary(receipt))
    const run = automationRunSchema.parse(field(receipt.body, "run"))
    if (run.finishedAt !== null) return run
    await setTimeout(50)
  }
  throw new Error(`Cloud run did not finish (${runnerRequests} runner requests, ${turns.size} submitted turns)`)
}

test("a cloud Automation created without a model runs on the organization's cloud model", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Scheduler"), "Cloud model omitted")
  const request = den.as(owner, orgId)
  const created = await request("POST", "/v1/cloud-automations", { name: "Report", schedule, action: { kind: "agent", instructions } })
  assert.equal(created.status, 201, summary(created))
  const { revision } = automationDetailSchema.parse(created.body)
  assert.equal(revision.executionTarget, "cloud")
  assert.equal(revision.model.providerId, AUTOMATION_CLOUD_DEFAULT_MODEL.providerId)
  assert.equal(revision.model.modelId, AUTOMATION_CLOUD_DEFAULT_MODEL.modelId)
})

test("a cloud Automation and agent routine report a removed default without switching to an assigned alternative", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Owner"), "Cloud model fixture")
  const request = den.as(owner, orgId)
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const alternative = "gpt-6-luna"
  const configured = "gpt-fixture-other"
  const aliases = await grantGatewayModels(den, owner, orgId, [owner], [alternative, configured])
  const saved = await request("PUT", "/v1/org/workbot-settings", { model: aliases[configured] })
  assert.equal(saved.status, 200, summary(saved))
  assert.equal(field(saved.body, "model"), aliases[configured])
  const providers = await request("GET", "/v1/inference-providers?scope=usable")
  const provider = list(field(providers.body, "inferenceProviders")).find((entry) => list(entry.models).some((model) => model.id === aliases[configured]))
  const selection = parseGatewayModelAlias(aliases[configured])
  assert.ok(selection)
  const changed = await request("PATCH", `/v1/inference-providers/${text(provider?.id, "fixture provider")}/model-groups/${selection.modelGroupId}`, { modelIds: [alternative] })
  assert.equal(changed.status, 200, summary(changed))
  const remaining = list(field((await request("GET", "/v1/inference-providers?scope=usable")).body, "inferenceProviders")).flatMap((entry) => list(entry.models).map((model) => model.id))
  assert.deepEqual(remaining, [aliases[alternative]], "the Gateway default is still available, but the saved choice is not")

  const automation = await request("POST", "/v1/cloud-automations", { name: "Report", schedule, action: defaultAction })
  assert.equal(automation.status, 201, summary(automation))
  const automationPath = `/v1/automations/${automationDetailSchema.parse(automation.body).automation.id}`
  const agent = await request("POST", "/v1/personal-agents", { name: "Report helper", brief: "Help prepare reports." })
  assert.equal(agent.status, 201, summary(agent))
  const agentPath = `/v1/personal-agents/${personalAgentDetailSchema.parse(agent.body).agent.id}`
  const routine = await request("POST", `${agentPath}/routines`, { name: "Report routine", instructions, schedule })
  assert.equal(routine.status, 201, summary(routine))
  const initialRequests = runnerRequests

  for (const path of [automationPath, agentPath]) {
    const run = await runAndRead(request, `${path}/run`)
    assert.equal(run.status, "failed")
    assert.equal(run.error?.code, "model_access_lost")
    assert.equal(run.error.retryable, false)
    assert.match(run.error.message, /organization’s saved cloud model is unavailable/)
    assert.match(run.error.message, /ask an organization admin/i)
    assert.equal(run.error.message.includes(aliases[configured]), false)
    assert.equal(run.resultSummary, run.error.message)
  }
  assert.equal(runnerRequests, initialRequests, "the unavailable default is diagnosed before any runner request")
  assert.equal(field((await request("GET", "/v1/org/workbot-settings")).body, "model"), aliases[configured], "the saved choice was not changed")
})

test("a cloud Automation with no usable default asks for one to be configured", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Second owner"), "No default fixture")
  const request = den.as(owner, orgId)
  const automation = await request("POST", "/v1/cloud-automations", { name: "Report", schedule, action: defaultAction })
  assert.equal(automation.status, 201, summary(automation))
  const initialRequests = runnerRequests
  const path = `/v1/automations/${automationDetailSchema.parse(automation.body).automation.id}`
  const run = await runAndRead(request, `${path}/run`)
  assert.equal(run.status, "failed")
  assert.equal(run.error?.code, "model_access_lost")
  assert.equal(run.error.retryable, false)
  assert.match(run.error.message, /no default cloud model is available/i)
  assert.match(run.error.message, /set up a default cloud model/i)
  assert.equal(runnerRequests, initialRequests)
})

test("an unpinned routine and Automation dispatch with their own preference instead of the Workbot default", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Routine Owner"), "Routine preferences")
  const request = den.as(owner, orgId)
  for (const feature of ["personalAgents", "experienceModelPreferences"] as const) {
    assert.equal((await den.setFeature(orgId, feature, true)).status, 200)
  }
  const [workbot, routine] = ["gpt-6-luna", "gpt-fixture-other"] as const
  const aliases = await grantGatewayModels(den, owner, orgId, [owner], [workbot, routine])
  assert.equal((await request("PUT", "/v1/org/workbot-settings", { model: aliases[workbot] })).status, 200)
  const saved = await request("PUT", "/v1/org/model-preferences", { experience: "routine", teamIds: [], models: [routine] })
  assert.equal(saved.status, 200, summary(saved))
  const automation = await request("POST", "/v1/cloud-automations", { name: "Report", schedule, action: defaultAction })
  const agent = await request("POST", "/v1/personal-agents", { name: "Report helper", brief: "Help prepare reports." })
  const agentPath = `/v1/personal-agents/${personalAgentDetailSchema.parse(agent.body).agent.id}`
  const created = await request("POST", `${agentPath}/routines`, { name: "Report routine", instructions, schedule })
  assert.equal(created.status, 201, summary(created))
  const before = turns.size
  for (const path of [`/v1/automations/${automationDetailSchema.parse(automation.body).automation.id}`, agentPath]) {
    const run = await runAndRead(request, `${path}/run`)
    assert.equal(run.status, "succeeded", run.error?.message)
  }
  assert.deepEqual([...turns.values()].slice(before).map(turn => turn.model), [aliases[routine], aliases[routine]])
})
