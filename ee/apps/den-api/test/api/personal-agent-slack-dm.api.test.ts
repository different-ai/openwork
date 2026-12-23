import assert from "node:assert/strict"
import { after, test } from "node:test"
import { automationDetailSchema, automationRunReceiptSchema } from "@openwork/types/automations"
import { personalAgentDetailSchema, personalAgentRequestListSchema, personalAgentRunResponseSchema, personalAgentToolCatalogSchema } from "@openwork/types/den/personal-agents"
import { bootDen, field, list, startFakeHttpServer, summary, text } from "./harness.js"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"

const restoreCatalog = stubPublicModelCatalog()
const turns: { sessionId: string; messageId: string; token: string; model: string }[] = []
let holdRun = false
const runner = await startFakeHttpServer((request, raw, response) => {
  const url = new URL(request.url ?? "/", "http://runner")
  response.setHeader("content-type", "application/json")
  if (request.method === "POST" && url.pathname === "/v1/sessions") {
    response.writeHead(201).end(JSON.stringify({ id: `fixture-session-${turns.length + 1}` })); return
  }
  const sessionId = decodeURIComponent(url.pathname.split("/")[3] ?? "")
  if (request.method === "POST" && url.pathname.endsWith("/turns")) {
    const body: unknown = JSON.parse(raw)
    turns.push({ sessionId, messageId: text(field(body, "messageId"), "message id"), token: text(field(body, "credentials", "mcpToken"), "run token"), model: text(field(body, "model"), "model") })
    response.writeHead(202).end(JSON.stringify({ state: "queued" })); return
  }
  const turn = turns.find((entry) => entry.sessionId === sessionId)
  response.end(JSON.stringify({
    turns: turn ? [{ messageId: turn.messageId, status: holdRun ? "running" : "completed", model: turn.model, error: null, usage: { inputTokens: 120, cachedInputTokens: 0, outputTokens: 30 } }] : [],
    messages: [], finalAssistantText: "Checked the tracker.", status: holdRun ? "running" : "idle",
  }))
})
const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud", DEN_HEADLESS_RUNNER_URL: runner.url, DEN_HEADLESS_RUNNER_TOKEN: "fixture-runner-token-at-least-thirty-two-characters" } })
after(async () => { holdRun = false; await runner.close(); await den.close(); restoreCatalog() })
const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana@acme.test"), "Acme Corp")
await grantGatewayModels(den, dana, orgId, [dana])
const asDana = den.as(dana, orgId)
assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
const created = await asDana("POST", "/v1/personal-agents", { name: "Release watcher", brief: "Tell me what changed." })
assert.equal(created.status, 201, summary(created))
const path = `/v1/personal-agents/${personalAgentDetailSchema.parse(created.body).agent.id}`
const routine = await asDana("POST", `${path}/routines`, { name: "Morning", instructions: "Send me the release notes.", schedule: { kind: "daily", hour: 8, minute: 0, timezone: "UTC" } })
assert.equal(routine.status, 201, summary(routine))
const OPENWORK = "openwork"
const SLACK_TOOL = "slack_send_as_bot"

async function startScheduledRun() {
  const { automationService } = await import("../../src/automations/service.js")
  const { db } = await import("../../src/db.js")
  const { AutomationTable } = await import("@openwork-ee/den-db/schema")
  const { eq } = await import("@openwork-ee/den-db/drizzle")
  const { normalizeDenTypeId } = await import("@openwork-ee/utils/typeid")
  const id = normalizeDenTypeId("automation", automationDetailSchema.parse(routine.body).automation.id)
  await db.update(AutomationTable).set({ next_due_at: new Date(Date.now() - 1_000) }).where(eq(AutomationTable.id, id))
  const [runId] = await automationService.tick({ batchSize: 1 })
  assert.ok(runId)
  return runId
}

async function startManualRun() {
  const started = await asDana("POST", `${path}/run`, {})
  assert.equal(started.status, 202, summary(started))
  return personalAgentRunResponseSchema.parse(started.body).run.id
}

async function runToken(start = startManualRun) {
  const before = turns.length
  holdRun = true
  const receiptPath = `${path}/runs/${await start()}`
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const read = await asDana("GET", receiptPath)
    const receipt = automationRunReceiptSchema.parse(read.body)
    if (receipt.run.status === "running" && turns[before]) {
      return { token: turns[before].token, finish: async () => {
        holdRun = false
        for (let wait = 0; wait < 100; wait += 1) {
          if (automationRunReceiptSchema.parse((await asDana("GET", receiptPath)).body).run.finishedAt !== null) return
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
      } }
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error("Run did not start")
}

async function slackTool() {
  const catalog = personalAgentToolCatalogSchema.parse((await asDana("GET", `${path}/tools`)).body)
  return catalog.connections.find((entry) => entry.connectionId === OPENWORK)?.tools.find((tool) => tool.name === SLACK_TOOL)
}

function send(token: string, body: Record<string, unknown>) {
  return den.callMcpTool(token, "execute_capability", { name: SLACK_TOOL, body })
}

async function discovered(token: string) {
  const found = await den.callMcpTool(token, "search_capabilities", { query: SLACK_TOOL, limit: 5 })
  return list(field(found.body, "matches")).some((row) => row.name === SLACK_TOOL)
}

async function setPolicy(access: "allow" | "ask" | "block") {
  const changed = await asDana("PATCH", path, { toolPolicy: { connections: { [OPENWORK]: "allow" }, tools: { [OPENWORK]: { [SLACK_TOOL]: access } } } })
  assert.equal(changed.status, 200, summary(changed))
}

test("the Cloud Slack DM tool is listed under OpenWork and asks first by default", async () => {
  assert.equal((await asDana("PATCH", path, { toolPolicy: { connections: { [OPENWORK]: "allow" } } })).status, 200)
  assert.deepEqual(await slackTool(), { name: SLACK_TOOL, title: "Send you a Slack message", write: true, access: "ask", chosen: null, lockedByOrganization: false, organizationRule: null })
  const { token, finish } = await runToken()
  assert.equal(await discovered(token), true)
  const asked = await send(token, { target: "me", text: "Release notes are ready." })
  assert.equal(field(asked.body, "error"), "needs_approval", asked.raw)
  const requests = personalAgentRequestListSchema.parse((await asDana("GET", `${path}/requests`)).body).items
  assert.ok(requests.some((row) => row.toolName === SLACK_TOOL && row.connectionId === OPENWORK && row.status === "pending"), JSON.stringify(requests))
  await finish()
})

test("a DM grant alone reaches Slack delivery for its owner and refuses channels", async () => {
  await setPolicy("allow")
  const { token, finish } = await runToken()
  const sent = await send(token, { target: "me", text: "Release notes are ready." })
  const error = field(sent.body, "error")
  assert.ok(error !== "policy_blocked" && error !== "needs_approval", sent.raw)
  const channel = await send(token, { target: "channel", channelId: "C0FIXTURE1", text: "Release notes are ready." })
  assert.equal(field(channel.body, "error"), "policy_blocked", channel.raw)
  assert.match(text(field(channel.body, "message"), "message"), /only send a Slack DM to the person it runs for/)
  await finish()
})

test("only the approved destination reaches Slack and revocation applies during a run", async () => {
  const agent = personalAgentDetailSchema.parse(created.body).agent
  const grant = `slack_post:${agent.id}:T0FIXTURE1:C0FIXTURE1`
  const change = async (base: "allow" | "block", channel: "allow" | "block") => {
    const changed = await asDana("PATCH", path, {
      toolPolicy: { connections: { [OPENWORK]: "allow" }, tools: { [OPENWORK]: { [SLACK_TOOL]: base, [grant]: channel } } },
    })
    assert.equal(changed.status, 200, summary(changed))
  }
  await change("allow", "allow")
  const catalog = personalAgentToolCatalogSchema.parse((await asDana("GET", `${path}/tools`)).body)
  assert.equal(catalog.connections.find((item) => item.connectionId === OPENWORK)?.tools.find((tool) => tool.name === grant)?.access, "allow")
  const { token, finish } = await runToken()
  const post = async (channelId: string, expected: string) => {
    const result = await send(token, { target: "channel", channelId, text: "Release notes are ready." })
    assert.equal(field(result.body, "error"), expected, result.raw)
  }
  try {
    await post("C0FIXTURE1", "slack_app_not_installed")
    await post("C0FIXTURE2", "policy_blocked")
    await post("D0FIXTURE1", "policy_blocked")
    await change("allow", "block")
    await post("C0FIXTURE1", "policy_blocked")
    await change("block", "allow")
    await post("C0FIXTURE1", "policy_blocked")
  } finally {
    await finish()
  }
})

test("blocked, the tool is hidden from the run and refused", async () => {
  await setPolicy("block")
  const { token, finish } = await runToken()
  assert.equal(await discovered(token), false)
  const refused = await send(token, { target: "me", text: "Release notes are ready." })
  assert.equal(field(refused.body, "error"), "policy_blocked", refused.raw)
  await finish()
})

test("checking a workspace reads only and testing rechecks the owner's channel grant", async (t) => {
  const { defaultWorkbotDirectMessageDeps: links } = await import("../../src/slack-assistant/direct-message.js")
  const { defaultWorkbotChannelPostDeps: delivery } = await import("../../src/slack-assistant/bot-post.js")
  const { createDenTypeId } = await import("@openwork-ee/utils/typeid")
  const teamId = "T0FIXTURE1"
  const channelId = "C0FIXTURE1"
  const connectionId = createDenTypeId("externalMcpConnection")
  const sent: unknown[] = []
  const lines: string[] = []
  t.mock.method(links, "installations", async () => [{ teamId, connectionId }])
  t.mock.method(links, "linkedSlackUser", async () => "U0FIXTURE1")
  t.mock.method(delivery, "botToken", async () => "fixture")
  t.mock.method(delivery, "memberCanReadChannel", async () => true)
  t.mock.method(delivery, "slack", () => async (method: string, body: Record<string, unknown>) => {
    if (method === "conversations.info") return { channel: { id: channelId, name: "updates", is_member: true } }
    if (method === "chat.postMessage") {
      sent.push(body.channel)
      lines.push(String(body.text).split("\n")[0])
      return { channel: channelId, ts: "123.0001" }
    }
    return {}
  })
  const grant = `slack_post:${personalAgentDetailSchema.parse(created.body).agent.id}:${teamId}:${channelId}`
  const rule = async (access: "allow" | "block") => {
    const changed = await asDana("PATCH", path, { toolPolicy: { connections: { openwork: "allow" }, tools: { openwork: { [SLACK_TOOL]: "allow", [grant]: access } } } })
    assert.equal(changed.status, 200, summary(changed))
  }
  const check = `${path}/slack-posting`
  const post = () => asDana("POST", `${check}/test`, { teamId, channelId })
  assert.deepEqual((await asDana("GET", `${check}?teamId=${teamId}&channelId=${channelId}`)).body, { workspaces: [teamId], channel: "updates" })
  assert.equal((await asDana("POST", `${check}/test`, { teamId, channelId, text: "Custom text" })).status, 400)
  await rule("block")
  assert.equal((await post()).status, 403)
  assert.deepEqual(sent, [])
  await rule("allow")
  const result = await post()
  assert.equal(result.status, 200, summary(result))
  assert.deepEqual(result.body, { messageTs: "123.0001" })
  await rule("block")
  assert.equal((await post()).status, 403)
  assert.deepEqual(sent, [channelId])
  assert.deepEqual(lines, ["Release watcher · Manual test · Requested by <@U0FIXTURE1>"])

  await rule("allow")
  for (const [start, label] of [
    [startManualRun, "Manual · Requested by"],
    [startScheduledRun, "Scheduled · On behalf of"],
  ] as const) {
    const { token, finish } = await runToken(start)
    try {
      const response = await send(token, { target: "channel", channelId, text: `Update ${lines.length}` })
      assert.equal(field(response.body, "sent"), true, response.raw)
      assert.equal(lines.at(-1), `Release watcher · ${label} <@U0FIXTURE1>`)
    } finally {
      await finish()
    }
  }
  assert.deepEqual(sent, [channelId, channelId, channelId])
  await rule("block")
})
