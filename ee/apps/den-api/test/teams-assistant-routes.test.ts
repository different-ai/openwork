import assert from "node:assert/strict"
import { test } from "node:test"
import { Hono } from "hono"
import type { TeamsRouteDeps } from "../src/teams-assistant/routes.js"

process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/teams_routes_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-teams-routes-test-secret-0000"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-teams-routes-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"
const { registerTeamsAssistantRoutes } = await import("../src/teams-assistant/routes.js")

const config = {
  appId: "ba211dd9-e9f2-4c61-8fea-7ec672eca914",
  appSecret: "fixture-secret",
  tenantId: "d3062dff-7cd3-4e45-916d-10272a5c6cc5",
  organizationId: "fixture-org",
  bindings: {},
  redisUrl: "redis://127.0.0.1:6379",
} satisfies NonNullable<TeamsRouteDeps["config"]>

const actor = { userId: "fixture-user", organizationId: config.organizationId, memberId: "fixture-member" }
const authorization = "Bearer fixture-bot-framework-token"
const activity = {
  type: "message",
  id: "1781539200123",
  timestamp: "2026-06-15T16:00:00.123Z",
  channelId: "msteams",
  serviceUrl: "https://smba.trafficmanager.net/amer/",
  from: { id: "29:fixture-teams-user", aadObjectId: "483419ad-c1c8-447a-89c6-257461024b37" },
  recipient: { id: `28:${config.appId}`, name: "OpenWork" },
  conversation: { id: "a:fixture-personal-chat", conversationType: "personal", tenantId: config.tenantId },
  channelData: { tenant: { id: config.tenantId } },
  text: "  Summarize my open tasks.  ",
}

const expectedTurn = {
  id: activity.id,
  tenantId: config.tenantId,
  aadId: activity.from.aadObjectId,
  conversationId: activity.conversation.id,
  serviceUrl: activity.serviceUrl,
  rootId: "personal",
  personal: true,
  text: "Summarize my open tasks.",
}

const boundTurn = { ...expectedTurn, boundMemberId: actor.memberId }

function setup(overrides: Partial<TeamsRouteDeps> = {}) {
  const app = new Hono()
  const calls: Array<[string, ...unknown[]]> = []
  registerTeamsAssistantRoutes(app, {
    config,
    verify: async (...args) => {
      calls.push(["verify", ...args])
      return (overrides.verify ?? (async () => true))(...args)
    },
    resolve: async (...args) => {
      calls.push(["resolve", ...args])
      return (overrides.resolve ?? (async () => actor))(...args)
    },
    enqueue: async (...args) => {
      calls.push(["enqueue", ...args])
      return (overrides.enqueue ?? (async () => true))(...args)
    },
    control: async (...args) => {
      calls.push(["control", ...args])
      await overrides.control?.(...args)
    },
    ...("config" in overrides ? { config: overrides.config ?? null } : {}),
  })
  function post(body = JSON.stringify(activity), token: string | null = authorization) {
    const headers = new Headers({ "content-type": "application/json" })
    if (token) headers.set("authorization", token)
    return app.request("/v1/teams/messages", { method: "POST", headers, body })
  }
  return { calls, post }
}

void test("a channel mention becomes a member turn and updates the reply in the original thread", async () => {
  const { processTeamsTurn } = await import("../src/teams-assistant/worker.js")
  const channel = {
    ...activity,
    conversation: { ...activity.conversation, id: "19:team;messageid=123", conversationType: "channel" },
    replyToId: "123",
    text: "<at>OpenWork</at> What changed?",
    entities: [{ type: "mention", mentioned: activity.recipient, text: "<at>OpenWork</at>" }],
  }
  const values = new Map<string, string>()
  const delivered: unknown[] = []
  const { post: submit } = setup({ enqueue: async (turn) => {
    await processTeamsTurn(turn, {
      config,
      resolve: async () => actor,
      store: {
        enqueue: async () => true, claim: async () => null, renew: async () => true, finish: async () => {},
        get: async (key) => values.get(key) ?? null, put: async (key, value) => { values.set(key, value) }, close: () => {},
      },
      transport: {
        reply: async (target) => { delivered.push(target.rootId); return "bot-reply" },
        update: async (target, id, message) => { delivered.push([target.conversationId, id, message.text]) },
      },
      run: async (input) => {
        assert.equal(input.turn.boundMemberId, input.actor.memberId)
        assert.equal(input.turn.text, "What changed?")
        return "The review is complete."
      },
    })
    return true
  } })
  await assertResponse(await submit(JSON.stringify(channel)), 200)
  assert.deepEqual(delivered, ["123", [channel.conversation.id, "bot-reply", "The review is complete."]])
})

async function assertResponse(response: Response, status: number) {
  assert.equal(response.status, status)
  assert.deepEqual(await response.json(), { ok: status === 200 })
}

void test("disabled Teams webhook returns 404 without calling dependencies", async () => {
  const { calls, post } = setup({ config: null })
  await assertResponse(await post(), 404)
  assert.deepEqual(calls, [])
})

void test("Teams webhook returns 401 for missing or rejected Bot Framework authorization", async () => {
  const { calls, post } = setup({ verify: async () => false })
  await assertResponse(await post(undefined, null), 401)
  assert.deepEqual(calls, [])
  await assertResponse(await post(), 401)
  assert.deepEqual(calls, [["verify", authorization, activity.serviceUrl, config.appId]])
})

void test("Teams webhook returns 400 for malformed JSON or an envelope without a service URL", async () => {
  const { calls, post } = setup()
  await assertResponse(await post("{"), 400)
  await assertResponse(await post(JSON.stringify({ type: "message" })), 400)
  assert.deepEqual(calls, [])
})

void test("Teams webhook acknowledges other tenants, other bots, and unknown members without dispatching", async () => {
  const { calls, post } = setup({ resolve: async () => null })
  const otherTenant = "9b385f08-deca-4e25-a61c-6e83f331d3db"
  const verifyCall = ["verify", authorization, activity.serviceUrl, config.appId]
  for (const overrides of [
    { channelData: { tenant: { id: otherTenant } }, conversation: { ...activity.conversation, tenantId: otherTenant } },
    { recipient: { ...activity.recipient, id: `28:${otherTenant}` } },
    { from: { id: activity.from.id } },
  ]) {
    await assertResponse(await post(JSON.stringify({ ...activity, ...overrides })), 200)
  }
  assert.deepEqual(calls, [verifyCall, verifyCall, verifyCall])
  await assertResponse(await post(), 200)
  assert.deepEqual(calls.slice(3), [verifyCall, ["resolve", config, expectedTurn]])
})

void test("Teams webhook verifies and resolves a personal activity before enqueueing the normalized turn", async () => {
  const { calls, post } = setup()
  await assertResponse(await post(), 200)
  assert.deepEqual(calls, [
    ["verify", authorization, activity.serviceUrl, config.appId],
    ["resolve", config, expectedTurn],
    ["enqueue", boundTurn],
  ])
})

void test("Teams webhook acknowledges concurrent duplicate deliveries through an idempotent queue", { timeout: 1_000 }, async () => {
  const acceptedIds = new Set<string>()
  let attempts = 0
  const { resolve: bothAtQueue, promise: ready } = Promise.withResolvers<void>()
  const { post } = setup({
    enqueue: async (turn) => {
      if (++attempts === 2) bothAtQueue()
      await ready
      if (acceptedIds.has(turn.id)) return false
      acceptedIds.add(turn.id)
      return true
    },
  })
  const responses = await Promise.all([post(), post()])
  await Promise.all(responses.map((response) => assertResponse(response, 200)))
  assert.equal(attempts, 2)
  assert.deepEqual([...acceptedIds], [activity.id])
})

void test("Teams webhook returns 503 when enqueueing fails", async () => {
  const { calls, post } = setup({ enqueue: async () => { throw new Error("Queue unavailable") } })
  await assertResponse(await post(), 503)
  assert.deepEqual(calls.at(-1), ["enqueue", boundTurn])
})

void test("Teams webhook dispatches a card action with the resolved actor instead of enqueueing", async () => {
  const { calls, post } = setup()
  const action = { kind: "stop", turnId: "fixture-turn" }
  await assertResponse(await post(JSON.stringify({ ...activity, type: "invoke", text: "", value: action })), 200)
  const turn = { ...expectedTurn, text: "", action }
  assert.deepEqual(calls, [
    ["verify", authorization, activity.serviceUrl, config.appId],
    ["resolve", config, turn],
    ["control", turn, actor],
  ])
})
