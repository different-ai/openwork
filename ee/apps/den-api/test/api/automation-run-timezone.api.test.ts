import assert from "node:assert/strict"
import { setTimeout as delay } from "node:timers/promises"
import { after, test } from "node:test"
import { AUTOMATION_CLOUD_DEFAULT_MODEL, automationDetailSchema, automationRunReceiptSchema } from "@openwork/types/automations"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"
import { bootDen, field, startFakeHttpServer, summary, text } from "./harness.js"

const restoreCatalog = stubPublicModelCatalog()
const answer = "The source reports 00:00 UTC."
const instructions = "Summarize the inventory report."
let sessionTimeZone: unknown
let turn: { messageId: string; prompt: string } | undefined
const runner = await startFakeHttpServer((request, raw, response) => {
  const path = new URL(request.url ?? "/", "http://runner.test").pathname
  response.setHeader("content-type", "application/json")
  if (request.method === "POST" && path === "/v1/sessions") {
    sessionTimeZone = field(JSON.parse(raw), "timeZone")
    response.writeHead(201).end(JSON.stringify({ id: "fixture-session" }))
  } else if (request.method === "POST" && path.endsWith("/turns")) {
    const body: unknown = JSON.parse(raw)
    turn = { messageId: text(field(body, "messageId"), "message id"), prompt: text(field(body, "prompt"), "prompt") }
    response.writeHead(202).end(JSON.stringify({ state: "queued" }))
  } else {
    response.end(JSON.stringify({
      turns: turn ? [{ messageId: turn.messageId, status: "completed", model: "fixture", error: null }] : [],
      messages: [], finalAssistantText: answer, status: "idle",
    }))
  }
})
const den = await bootDen({ env: {
  ...gatewayFixtureEnv,
  DEN_DEPLOYMENT: "cloud",
  DEN_HEADLESS_RUNNER_URL: runner.url,
  DEN_HEADLESS_RUNNER_TOKEN: "synthetic-headless-runner-token-for-tests",
} })
after(async () => { await runner.close(); await den.close(); restoreCatalog() })

test("a scheduled headless run dates its model context in the saved time zone", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Fixture owner"), "Schedule clock fixture")
  await grantGatewayModels(den, owner, orgId, [owner])
  const request = den.as(owner, orgId)
  const schedule = { kind: "once", at: Date.now() + 60_000, timezone: "America/Los_Angeles" }
  const created = await request("POST", "/v1/cloud-automations", {
    name: "Inventory report", schedule,
    action: { kind: "agent", instructions, model: AUTOMATION_CLOUD_DEFAULT_MODEL },
  })
  assert.equal(created.status, 201, summary(created))
  assert.equal(automationDetailSchema.parse(created.body).automation.nextDueAt, schedule.at)
  const { automationService } = await import("../../src/automations/service.js")
  const [runId] = await automationService.tick({ now: schedule.at })
  assert.ok(runId, "the scheduler started the occurrence")
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const reply = await request("GET", `/v1/automation-runs/${runId}`)
    assert.equal(reply.status, 200, summary(reply))
    const { run } = automationRunReceiptSchema.parse(reply.body)
    if (run.finishedAt !== null) {
      assert.equal(run.status, "succeeded", JSON.stringify(run.error))
      assert.equal(run.trigger, "scheduled")
      assert.equal(run.scheduledFor, schedule.at)
      assert.equal(sessionTimeZone, schedule.timezone)
      assert.equal(turn?.prompt, instructions)
      assert.equal(run.resultSummary, answer, "do not rewrite times in the model's answer")
      return
    }
    await delay(200)
  }
  assert.fail("The scheduled run did not finish")
})
