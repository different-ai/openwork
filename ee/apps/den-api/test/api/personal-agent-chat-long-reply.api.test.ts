import assert from "node:assert/strict"
import { after, test } from "node:test"
import { personalAgentChatTurnResponseSchema, personalAgentDetailSchema, personalAgentStandingChatSchema } from "@openwork/types/den/personal-agents"
import { bootDen, field, startFakeHttpServer, summary, text } from "./harness.js"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"

type RunnerTurn = { session: string; id: string; token: string; grant: string | null; status: "running" | "completed" | "failed" | "missing" }

const callbackToken = "fixture-runner-callback-token-at-least-thirty-two-chars"
const restoreCatalog = stubPublicModelCatalog()
const sent: RunnerTurn[] = []
const aborted: string[] = []
let refuseGrants = false
const runner = await startFakeHttpServer((request, raw, response) => {
  const url = new URL(request.url ?? "/", "http://runner")
  const session = url.pathname.split("/")[3] ?? ""
  response.setHeader("content-type", "application/json")
  if (request.method === "PUT") {
    response.writeHead(201).end(JSON.stringify({ id: session, profile: "agent_chat" }))
    return
  }
  if (request.method === "POST" && url.pathname.endsWith("/abort")) {
    const body: unknown = raw ? JSON.parse(raw) : {}
    aborted.push(text(field(body, "messageId"), "aborted turn"))
    response.end(JSON.stringify({ accepted: true }))
    return
  }
  if (request.method === "POST") {
    const body: unknown = JSON.parse(raw)
    const grant = field(body, "credentials", "resumeGrant")
    if (refuseGrants && grant !== undefined) {
      response.writeHead(400).end(JSON.stringify({ error: "invalid_agent_chat_turn" }))
      return
    }
    sent.push({ session, id: text(field(body, "messageId"), "turn id"), token: text(field(body, "credentials", "agentChatToken"), "chat token"),
      grant: typeof grant === "string" ? grant : null, status: "running" })
    response.writeHead(202).end(JSON.stringify({ state: "accepted", turn: { profile: "agent_chat" } }))
    return
  }
  const messageId = url.searchParams.get("messageId")
  const known = sent.filter((entry) => entry.session === session && entry.status !== "missing" && (!messageId || entry.id === messageId))
  response.end(JSON.stringify({ turns: known.map((turn) => ({ messageId: turn.id, status: turn.status, error: null })), messages: [], finalAssistantText: "Done" }))
})
const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud", DEN_HEADLESS_RUNNER_URL: runner.url,
  DEN_HEADLESS_RUNNER_TOKEN: "fixture-runner-token-at-least-thirty-two-characters", DEN_HEADLESS_RUNNER_CALLBACK_TOKEN: callbackToken } })
after(async () => { await den.close(); await runner.close(); restoreCatalog() })

const { db } = await import("../../src/db.js")
const { PersonalAgentChatTurnTable } = await import("@openwork-ee/den-db/schema")
const { eq } = await import("@openwork-ee/den-db/drizzle")
const { normalizeDenTypeId } = await import("@openwork-ee/utils/typeid")

async function age(turnId: string, ms: number) {
  await db.update(PersonalAgentChatTurnTable).set({ created_at: new Date(Date.now() - ms) })
    .where(eq(PersonalAgentChatTurnTable.id, normalizeDenTypeId("personalAgentChatTurn", turnId)))
}

function tool(token: string) {
  return den.request(token, "POST", "/mcp/agent-chat", { headers: { accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_capabilities", arguments: { query: "tracker" } } } })
}

function exchange(turn: RunnerTurn) {
  return den.request(callbackToken, "POST", "/v1/headless/resume-token", { orgId: null, body: { grant: turn.grant, sessionId: turn.session, messageId: turn.id } })
}

async function agentChat(name: string) {
  const { orgId, owner } = await den.createOrg(await den.signUp(name), `${name} fixture`)
  const asOwner = den.as(owner, orgId)
  await grantGatewayModels(den, owner, orgId, [owner])
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const created = await asOwner("POST", "/v1/personal-agents", { name: "Long worker", brief: "Do long jobs." })
  assert.equal(created.status, 201, summary(created))
  const chat = `/v1/personal-agents/${personalAgentDetailSchema.parse(created.body).agent.id}/standing-chat`
  const send = async (clientMessageId: string) => {
    const response = await asOwner("POST", chat, { clientMessageId, message: "Run the long job." })
    assert.equal(response.status, 202, summary(response))
    const turn = personalAgentChatTurnResponseSchema.parse(response.body).turn
    const run = sent.find((entry) => entry.id === turn.id)
    assert.ok(run)
    return run
  }
  const status = async () => personalAgentStandingChatSchema.parse((await asOwner("GET", chat)).body).turns.at(-1)
  return { send, status }
}

test("a reply the runner still runs keeps its tools past ten minutes and renews them with its grant until it settles", async () => {
  const { send, status } = await agentChat("Long Reply Owner")
  const run = await send("long")
  assert.ok(run.grant, "Den hands the runner a resume grant with the reply")
  await age(run.id, 90 * 60_000)
  assert.equal((await status())?.status, "running")
  assert.deepEqual(aborted, [])
  assert.equal((await tool(run.token)).status, 200)

  const renewed = await exchange(run)
  assert.equal(renewed.status, 200, summary(renewed))
  const fresh = text(field(renewed.body, "mcpToken"), "renewed token")
  assert.equal((await tool(fresh)).status, 200)

  run.status = "failed"
  const settled = await status()
  assert.equal(settled?.status, "failed")
  assert.equal(settled?.error, "personal_agent_chat_failed")
  assert.equal((await tool(fresh)).status, 403)
  const refused = await exchange(run)
  assert.equal(refused.status, 403)
  assert.equal(field(refused.body, "error"), "grant_revoked")
})

test("a reply past two hours, or one the runner lost, is stopped and its grant no longer renews", async () => {
  const { send, status } = await agentChat("Timed Out Owner")
  const run = await send("too-long")
  await age(run.id, 2 * 60 * 60_000 + 60_000)
  assert.equal((await tool(run.token)).status, 403)
  const settled = await status()
  assert.equal(settled?.status, "failed")
  assert.equal(settled?.error, "personal_agent_chat_unavailable")
  assert.ok(aborted.includes(run.id))
  assert.equal((await exchange(run)).status, 403)

  const lost = await send("lost")
  lost.status = "missing"
  assert.equal((await status())?.status, "running")
  await age(lost.id, 2 * 60 * 60_000 + 60_000)
  assert.equal((await status())?.status, "failed")
})

test("a runner that does not know resume grants still gets the reply, without one", async () => {
  const { send } = await agentChat("Older Runner Owner")
  refuseGrants = true
  try {
    const run = await send("older")
    assert.equal(run.grant, null)
    assert.equal((await tool(run.token)).status, 200)
  } finally {
    refuseGrants = false
  }
})
