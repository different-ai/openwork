import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { createSlackRunner, SLACK_REPEAT_LIMITS, type HeadlessDeps } from "../src/slack-assistant/headless.js"

/** Which failures of a Slack send end the task, and which the run loop tries again. */

const actor = { userId: "user_1", organizationId: "organization_1" }
const turn = { sessionId: "session_1", messageId: "message_1", prompt: "hello" }

function deps(overrides: Partial<HeadlessDeps>): HeadlessDeps {
  return {
    config: { url: "https://runner.test", token: "t".repeat(32) },
    fetch: async () => new Response(JSON.stringify({ state: "accepted" }), { status: 202, headers: { "content-type": "application/json" } }),
    mintToken: async () => ({ token: "token" }),
    maxTokenTtlMs: 60_000,
    ...overrides,
  }
}

test("a dropped connection to the runner is tried again", async () => {
  const runner = createSlackRunner(actor, deps({ fetch: async () => { throw new TypeError("fetch failed") } }))
  const sent = await runner.send(turn)
  assert.deepEqual(sent, { ok: false, error: "headless_send_unavailable", retryable: true, retryAfterMs: 5_000 })
})

test("a dropped connection while reading the saved turn is tried again", async () => {
  const runner = createSlackRunner(actor, deps({ fetch: async () => { throw new TypeError("fetch failed") } }))
  const sent = await runner.send({ ...turn, resolveModel: async () => "model" })
  assert.equal(sent.ok, false)
  assert.equal(!sent.ok && sent.retryable, true)
})

test("a model the member may not use ends the task", async () => {
  for (const reason of ["cloud_agent_model_unavailable", "cloud_model_unavailable", "model_access_unavailable"]) {
    const runner = createSlackRunner(actor, deps({
      fetch: async () => new Response(JSON.stringify({ turns: [], messages: [], finalAssistantText: "" }), { status: 200, headers: { "content-type": "application/json" } }),
    }))
    const sent = await runner.send({ ...turn, resolveModel: async () => { throw new Error(reason) } })
    assert.deepEqual(sent, { ok: false, error: "model_access_unavailable", retryable: false })
  }
})

test("a Gateway refusal while minting the token ends the task", async () => {
  const runner = createSlackRunner(actor, deps({ mintToken: async () => { throw new Error("cloud_agent_gateway_model_unavailable") } }))
  const sent = await runner.send(turn)
  assert.deepEqual(sent, { ok: false, error: "model_access_unavailable", retryable: false })
})

const sessionPath = `/v1/sessions/${turn.sessionId}`
const settings = { instructions: "Reply in Slack", reactions: true, tasks: true, computer: true }
const scopes = ["openwork:personal-agent-chat-turn:turn_1"]
const owner = "agent-slack:organization_1:member_1"
const agentSettings = { ...settings, reactions: false, tasks: false, mcpScopes: scopes, agentChat: { owner } }
const agentSessionBody = { instructions: settings.instructions, computer: true, repeats: SLACK_REPEAT_LIMITS, profile: "agent_chat", owner }
const modelAccess = { baseUrl: "https://models.test", apiKey: "fake-api-key", protocol: "openai" } as const
const unavailable = { ok: false, error: "model_access_unavailable", retryable: false }

function captureRunner(t: TestContext, respond: (request: { method: string; path: string; body: unknown }) => Response) {
  const requests: Parameters<typeof respond>[0][] = []
  t.after(() => t.diagnostic(JSON.stringify(requests, (key, value: unknown) =>
    ["agentChatToken", "mcpToken", "apiKey", "resumeGrant", "indexCapability", "headers"].includes(key) ? "[redacted]" : value)))
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const captured = { method: request.method, path: url.pathname + url.search, body: request.body ? await request.json() : null }
    requests.push(captured)
    return respond(captured)
  }
  return { requests, fetch }
}

function agentTurnResponse(method: string) {
  return method === "PUT"
    ? Response.json({ id: turn.sessionId, profile: "agent_chat" })
    : Response.json({ state: "accepted", turn: { profile: "agent_chat" } }, { status: 202 })
}

test("an agent Slack session is created with its profile and owner", async (t) => {
  const { requests, fetch } = captureRunner(t, ({ path }) =>
    Response.json({ id: path.split("/").at(-1), profile: "agent_chat" }, { status: 201 }))
  const runner = createSlackRunner(actor, deps({ fetch }))
  const created = await runner.create({ title: "Slack thread", settings: agentSettings })
  assert.ok(created.ok)
  assert.match(created.sessionId, /^hs_slack_agent_[a-f0-9]{32}$/)
  assert.deepEqual(requests, [{
    method: "PUT", path: `/v1/sessions/${created.sessionId}`, body: { ...agentSessionBody, title: "Slack thread" },
  }])
})

test("an agent Slack send posts model access and the agent-chat credential", async (t) => {
  const { requests, fetch } = captureRunner(t, ({ method }) => agentTurnResponse(method))
  const minted: Parameters<HeadlessDeps["mintToken"]>[0][] = []
  const runner = createSlackRunner(actor, deps({
    fetch,
    mintToken: async (input) => {
      minted.push(input)
      return { token: "fake-agent-chat-token", modelAccess, resumeGrant: "fake-resume-grant", indexCapability: "fake-index-capability" }
    },
  }))
  const sent = await runner.send({ ...turn, model: "model", modelAccessRequired: true, settings: agentSettings })
  assert.deepEqual(sent, { ok: true, accepted: true })
  assert.deepEqual(minted, [{ ...actor, ttlMs: 60_000, sessionId: turn.sessionId, messageId: turn.messageId, scopes, model: "model", modelAccessRequired: true }])
  assert.deepEqual(requests, [
    { method: "PUT", path: sessionPath, body: agentSessionBody },
    { method: "POST", path: `${sessionPath}/turns`, body: {
      messageId: turn.messageId, prompt: turn.prompt, model: "model",
      credentials: { agentChatToken: "fake-agent-chat-token", modelAccess, resumeGrant: "fake-resume-grant" },
    } },
  ])
})

test("an agent Slack send uses the saved model when resolving model access", async (t) => {
  const { requests, fetch } = captureRunner(t, ({ method }) => method === "GET"
    ? Response.json({ turns: [{ messageId: turn.messageId, status: "queued", error: null, model: "saved-model" }], messages: [], finalAssistantText: "" })
    : agentTurnResponse(method))
  const fallback: Parameters<NonNullable<HeadlessDeps["modelAccess"]>>[] = []
  const runner = createSlackRunner(actor, deps({
    fetch,
    modelAccess: async (...input) => { fallback.push(input); return modelAccess },
  }))
  const sent = await runner.send({ ...turn, settings: agentSettings, resolveModel: async () => "new-model" })
  assert.deepEqual(sent, { ok: true, accepted: true })
  assert.deepEqual(fallback, [[actor, { model: "saved-model" }]])
  assert.deepEqual(requests, [
    { method: "PUT", path: sessionPath, body: agentSessionBody },
    { method: "GET", path: `${sessionPath}?limit=1&messageId=${turn.messageId}&outputs=none`, body: null },
    { method: "POST", path: `${sessionPath}/turns`, body: {
      messageId: turn.messageId, prompt: turn.prompt, model: "saved-model", credentials: { agentChatToken: "token", modelAccess },
    } },
  ])
})

for (const [label, model] of [["model access", "model"], ["a model", undefined]] as const) {
  test(`an agent Slack send without ${label} fails without posting a turn`, async (t) => {
    const { requests, fetch } = captureRunner(t, ({ method }) => agentTurnResponse(method))
    const runner = createSlackRunner(actor, deps({ fetch }))
    const sent = await runner.send({ ...turn, ...(model ? { model } : {}), settings: agentSettings })
    assert.deepEqual(sent, unavailable)
    assert.deepEqual(requests, [{ method: "PUT", path: sessionPath, body: agentSessionBody }])
  })
}

for (const [label, sessionSettings, body] of [
  ["agent", agentSettings, agentSessionBody],
  ["ordinary", settings, { ...settings, repeats: SLACK_REPEAT_LIMITS }],
] as const) {
  test(`an ${label} Slack send treats a mismatching profile as an unknown session`, async (t) => {
    const { requests, fetch } = captureRunner(t, () => Response.json({ error: "session_profile_mismatch" }, { status: 409 }))
    const runner = createSlackRunner(actor, deps({ fetch }))
    const sent = await runner.send({ ...turn, settings: sessionSettings })
    assert.deepEqual(sent, { ok: false, error: "unknown_session", retryable: false })
    assert.deepEqual(requests, [{ method: "PUT", path: sessionPath, body }])
  })
}

const interruptedTurn = { messageId: turn.messageId, status: "interrupted", model: "model", error: "runner_restarted" }
const interruptedRead = `${sessionPath}?limit=500&messageId=${turn.messageId}&outputs=none`

test("reading an interrupted agent Slack turn reports failure without resending", async (t) => {
  const { requests, fetch } = captureRunner(t, () => Response.json({
    turns: [{ ...interruptedTurn, profile: "agent_chat" }], messages: [], finalAssistantText: "",
  }))
  const runner = createSlackRunner(actor, deps({ fetch }))
  const read = await runner.read(turn)
  assert.ok(read.ok)
  assert.equal(read.snapshot.status, "idle")
  assert.deepEqual(read.snapshot.terminalError, { code: "runner_restarted" })
  assert.deepEqual(requests, [{ method: "GET", path: interruptedRead, body: null }])
})

test("reading an interrupted ordinary Slack turn resends in steps mode", async (t) => {
  const { requests, fetch } = captureRunner(t, ({ method }) => method === "GET"
    ? Response.json({ turns: [interruptedTurn], messages: [], finalAssistantText: "" })
    : Response.json({ state: "accepted" }, { status: 202 }))
  const runner = createSlackRunner(actor, deps({ fetch }))
  const read = await runner.read(turn)
  assert.ok(read.ok)
  assert.equal(read.snapshot.status, "busy")
  assert.equal(read.snapshot.terminalError, undefined)
  assert.deepEqual(requests, [
    { method: "GET", path: interruptedRead, body: null },
    { method: "POST", path: `${sessionPath}/turns`, body: {
      messageId: turn.messageId, prompt: "resume", model: "model", execution: "steps", credentials: { mcpToken: "token" },
    } },
  ])
})

test("an ordinary Slack send still posts an MCP credential in steps mode", async (t) => {
  const { requests, fetch } = captureRunner(t, ({ method }) => method === "PUT"
    ? Response.json({ id: turn.sessionId })
    : Response.json({ state: "accepted" }, { status: 202 }))
  const runner = createSlackRunner(actor, deps({ fetch }))
  const sent = await runner.send({ ...turn, settings })
  assert.deepEqual(sent, { ok: true, accepted: true })
  assert.deepEqual(requests, [
    { method: "PUT", path: sessionPath, body: { ...settings, repeats: SLACK_REPEAT_LIMITS } },
    { method: "POST", path: `${sessionPath}/turns`, body: {
      messageId: turn.messageId, prompt: turn.prompt, execution: "steps", credentials: { mcpToken: "token" },
    } },
  ])
})
