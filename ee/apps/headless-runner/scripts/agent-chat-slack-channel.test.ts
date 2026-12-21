import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import type { HeadlessModelAccess } from "@openwork-ee/headless-protocol"
import { createApp } from "../src/app.js"
import { nodeSqlite } from "../src/node-sqlite.js"
import { Runner } from "../src/runner.js"
import { Store } from "../src/store.js"

const apiToken = "fixture-slack-runner-token-0123456789"
const agentChatToken = "fixture-slack-agent-chat-token"
const mcpToken = "fixture-slack-mcp-token"
const resumeGrant = `hrg_${"g".repeat(43)}`
const modelAccess: HeadlessModelAccess = { baseUrl: "https://scoped.example.test/v1", apiKey: "fixture-scoped-model-key", protocol: "openai" }
const sessions = "/v1/sessions"
const session = `${sessions}/hs_slack_agent_${"a".repeat(32)}`
const ordinary = `${sessions}/hs_slack_ordinary_fixture`
const sessionUpdate = {
  instructions: "Reply to the channel mention.",
  computer: false,
  repeats: { maxWaitingMs: 600_000, maxIdenticalFailures: 3 },
  profile: "agent_chat",
  owner: "agent-slack:org_fixture:agt_fixture:om_fixture",
} as const
const sessionBody = { title: "Slack channel fixture", ...sessionUpdate }
const turnBody = { prompt: "What is the status?", model: "test-model" }
const answer = "The fixture is ready."
const tool = { name: "search_capabilities", description: "Search", inputSchema: { type: "object" } }

function fixture(t: TestContext) {
  const store = new Store(nodeSqlite(":memory:"))
  const connections: Array<{ connector: "agent_chat" | "ordinary"; token: string }> = []
  const models: string[] = []
  const scopedAccess: HeadlessModelAccess[] = []
  const runner = new Runner({
    store,
    defaultModel: "test-default",
    defaultModelApiKey: "fixture-model-key",
    limits: { maxConcurrentTurns: 1, maxSteps: 3, turnTimeoutMs: Infinity, credentialRefreshMs: Infinity, contextCharBudget: 100_000 },
    sleep: async () => {},
    agentChatMcp: async ({ token }) => {
      connections.push({ connector: "agent_chat", token })
      return { tools: [tool], close: async () => {}, call: async () => assert.fail("unexpected tool call") }
    },
    mcp: async ({ token }) => {
      connections.push({ connector: "ordinary", token })
      throw new Error("403 wrong_mcp_resource")
    },
    model: { complete: async ({ model }) => {
      models.push(model)
      return assert.fail("unexpected call to the runner's default model adapter")
    } },
    modelForAccess: access => ({ complete: async ({ model, apiKey }) => {
      scopedAccess.push(access)
      models.push(model)
      assert.equal(apiKey, modelAccess.apiKey)
      return { text: answer, toolCalls: [], usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 } }
    } }),
  })
  t.after(async () => {
    await runner.shutdown()
    store.close()
  })
  const app = createApp({ store, runner, apiToken })
  return {
    request: (method: string, path: string, body?: unknown) => app.request(path, {
      method, headers: { authorization: `Bearer ${apiToken}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    idle: () => runner.idle(), connections, models, scopedAccess,
  }
}

async function check(t: TestContext, label: string, response: Response, status: number, expected: Record<string, unknown>) {
  const body = await response.json()
  t.diagnostic(`${label}: HTTP ${response.status} ${body.error ?? body.state ?? ""}`.trimEnd())
  assert.equal(response.status, status)
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(body[key], value, key)
  return body
}

test("runner creates Slack channel agent sessions but rejects enabled reactions", async t => {
  const { request } = fixture(t)
  for (const [method, path] of [["PUT", session], ["POST", sessions]]) {
    await check(t, `${method} agent_chat`, await request(method, path, sessionBody), 201, sessionBody)
    await check(t, `${method} reactions:true`, await request(method, path, { ...sessionBody, reactions: true }), 400, { error: "invalid_request" })
    await check(t, `${method} tasks:false`, await request(method, path, { ...sessionBody, tasks: false }), method === "PUT" ? 200 : 201, { ...sessionBody, tasks: false })
  }
})

test("Slack channel agent turns use the agent-chat connector and scoped model credentials", async t => {
  const { request, idle, connections, models, scopedAccess } = fixture(t)
  await check(t, "Create agent_chat", await request("PUT", session, sessionBody), 201, { profile: "agent_chat" })
  const turns = [
    { messageId: `msg_${"a".repeat(32)}`, credentials: { agentChatToken, modelAccess, resumeGrant } },
    { messageId: `msg_${"b".repeat(32)}`, credentials: { agentChatToken, modelAccess } },
  ]
  for (const { messageId, credentials } of turns) {
    await check(t, "Update agent session before sending", await request("PUT", session, sessionUpdate), 200, sessionBody)
    await check(t, "resumeGrant" in credentials ? "Send with resume grant" : "Send without resume grant", await request("POST", `${session}/turns`, {
      messageId, ...turnBody, credentials,
    }), 202, { state: "accepted" })
    await idle()
    const snapshot = await check(t, "Read agent turn", await request("GET", `${session}?messageId=${messageId}`), 200, { finalAssistantText: answer })
    const [turn] = snapshot.turns
    t.diagnostic(`Agent turn: ${turn?.status}, error=${turn?.error}, connector=${connections.at(-1)?.connector}`)
    assert.equal(snapshot.turns.length, 1)
    assert.deepEqual([turn?.messageId, turn?.status, turn?.error, turn?.modelAccessRequired], [messageId, "completed", null, true])
    const reply = snapshot.messages.find((message: { role: string }) => message.role === "assistant")
    assert.equal(reply?.messageId, messageId)
    assert.equal(reply?.text, answer)
  }
  assert.deepEqual(connections, Array.from({ length: 2 }, () => ({ connector: "agent_chat", token: agentChatToken })))
  assert.deepEqual(scopedAccess, [modelAccess, modelAccess])
  assert.deepEqual(models, [turnBody.model, turnBody.model])
})

test("ordinary steps turns fail before the model when the ordinary connector refuses the token", async t => {
  const { request, idle, connections, models } = fixture(t)
  const { profile: _profile, ...body } = sessionBody
  await check(t, "Create ordinary session", await request("PUT", ordinary, body), 201, {})
  const messageId = `msg_${"c".repeat(32)}`
  await check(t, "Send ordinary steps turn", await request("POST", `${ordinary}/turns`, {
    messageId, ...turnBody, credentials: { mcpToken }, execution: "steps",
  }), 202, { state: "accepted" })
  await idle()
  const snapshot = await check(t, "Read ordinary turn", await request("GET", `${ordinary}?messageId=${messageId}`), 200, { finalAssistantText: "" })
  const [turn] = snapshot.turns
  t.diagnostic(`Ordinary turn: ${turn?.status}, error=${turn?.error}, connector=${connections[0]?.connector}, attempts=${connections.length}, model calls=${models.length}`)
  assert.deepEqual([turn?.messageId, turn?.execution, turn?.status, turn?.error], [messageId, "steps", "failed", "mcp_unavailable"])
  assert.deepEqual(connections, Array.from({ length: 3 }, () => ({ connector: "ordinary", token: mcpToken })))
  assert.deepEqual(models, [])
})

test("agent-chat rejects ordinary credentials and steps and reports admitted turn retries as already present", async t => {
  const { request, idle, connections, models } = fixture(t)
  await check(t, "Create agent_chat", await request("PUT", session, sessionBody), 201, { profile: "agent_chat" })
  const messageId = `msg_${"d".repeat(32)}`
  const post = (body: object) => request("POST", `${session}/turns`, { messageId, ...turnBody, ...body })
  const bad = { error: "invalid_agent_chat_turn" }
  const generic = { credentials: { mcpToken } }
  const agentChat = { credentials: { agentChatToken, modelAccess } }
  await check(t, "Turn with mcpToken", await post(generic), 400, bad)
  await check(t, "Retry rejected mcpToken turn", await post(generic), 400, bad)
  await check(t, "Turn with steps", await post({ ...agentChat, execution: "steps" }), 400, bad)
  await check(t, "Corrected turn with same messageId", await post(agentChat), 202, { state: "accepted" })
  await idle()
  const replay = await check(t, "Replay admitted turn", await post(agentChat), 202, { state: "already_present" })
  assert.equal(replay.turn.status, "completed")
  assert.deepEqual(connections, [{ connector: "agent_chat", token: agentChatToken }])
  assert.deepEqual(models, [turnBody.model])
})

test("runner refuses to change an existing ordinary Slack session to agent-chat", async t => {
  const { request } = fixture(t)
  const { profile: _profile, ...body } = sessionBody
  await check(t, "Create ordinary session", await request("PUT", ordinary, body), 201, {})
  await check(t, "Change ordinary session to agent_chat", await request("PUT", ordinary, sessionUpdate), 409, { error: "session_profile_mismatch" })
})
