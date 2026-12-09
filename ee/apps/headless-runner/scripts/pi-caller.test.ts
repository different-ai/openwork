import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { createHeadlessRunnerClient } from "@openwork-ee/headless-protocol"
import { createApp } from "../src/app.js"
import { nodeSqlite } from "../src/node-sqlite.js"
import { PI_ENGINE, type Engine } from "../src/pi/contract.js"
import { Runner } from "../src/runner.js"
import { Store } from "../src/store.js"

const apiToken = "test-runner-token-0123456789-0123456789"
const agentChatToken = "test-standing-chat-token"
const agentChat = { profile: "agent_chat", owner: "fixture-owner" } as const
const sessionId = "hs_agent_caller"
const usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }
const limits = { maxConcurrentTurns: 1, maxSteps: 3, turnTimeoutMs: Infinity, credentialRefreshMs: 0, contextCharBudget: 100_000 }

function fakeEngine(store: Store): Engine {
  return {
    owns: (id) => store.getSession(id)?.engine === PI_ENGINE,
    async send(input) {
      const turn = store.admitTurn({ sessionId: input.sessionId, messageId: input.messageId, prompt: input.prompt, model: input.model ?? null })
      store.setTurnStatus(input.sessionId, input.messageId, "completed")
      return { ok: true, state: "accepted", turn }
    },
    async abort() { return false },
    async deleteSession() {},
    async recover() {},
    nextWakeAt: () => null,
    async wake() {},
    async idle() {},
    async shutdown() {},
  }
}

function setup(t: TestContext, olderRunner = false) {
  const store = new Store(nodeSqlite(":memory:"))
  const runner = new Runner({
    store, limits, defaultModel: "test", defaultModelApiKey: "test-model-key",
    model: { complete: async () => ({ text: "Reply from the default engine", toolCalls: [], usage }) },
    agentChatMcp: async ({ token }) => {
      assert.equal(token, agentChatToken)
      return {
        tools: [{ name: "search_capabilities", description: "Find connected tools", inputSchema: { type: "object" } }],
        call: async () => assert.fail("unexpected tool call"),
        async close() {},
      }
    },
  })
  const engine = olderRunner ? undefined : fakeEngine(store)
  const app = createApp({ store, runner, apiToken, engine })
  t.after(async () => {
    await engine?.shutdown()
    await runner.shutdown()
    store.close()
  })
  const puts: number[] = []
  const client = createHeadlessRunnerClient({
    config: { url: "http://localhost:44700", token: apiToken },
    maxTokenTtlMs: 1000,
    mintToken: async () => assert.fail("no generic token should be minted"),
    fetch: async (url, init) => {
      if (init?.method !== "PUT") return app.request(String(url), init)
      if (olderRunner && typeof init.body === "string" && Object.hasOwn(JSON.parse(init.body), "engine")) {
        puts.push(400)
        return Response.json({ error: "invalid_request", issues: [{ code: "unrecognized_keys", keys: ["engine"], path: [] }] }, { status: 400 })
      }
      const response = await app.request(String(url), init)
      puts.push(response.status)
      return response
    },
  })
  return { client, store, runner, puts }
}

test("the client creates a durable standing chat when the runner supports the field", async (t) => {
  const { client, store, puts } = setup(t)
  assert.deepEqual(await client.putSession(sessionId, { ...agentChat, engine: PI_ENGINE }), { ok: true, value: { id: sessionId, created: true, engine: PI_ENGINE } })
  assert.deepEqual(puts, [201])
  assert.equal(store.getSession(sessionId)?.engine, PI_ENGINE)
})

test("the client falls back against an older runner and the default runner completes the turn", async (t) => {
  const { client, store, runner, puts } = setup(t, true)
  assert.deepEqual(await client.putSession(sessionId, { ...agentChat, engine: PI_ENGINE }), { ok: true, value: { id: sessionId, created: true } })
  assert.deepEqual(puts, [400, 201])
  assert.equal(store.getSession(sessionId)?.profile, "agent_chat")
  assert.equal(store.getSession(sessionId)?.engine, undefined)
  const messageId = "from-fallback"
  assert.ok((await client.sendAgentChatTurn({ sessionId, messageId, prompt: "Hello", agentChatToken })).ok)
  await runner.idle()
  const turn = await client.readSession(sessionId, { messageId })
  assert.ok(turn.ok)
  assert.equal(turn.value.turns[0]?.status, "completed")
  assert.equal(turn.value.finalAssistantText, "Reply from the default engine")
})

test("existing standing chats keep their engine when the preference changes", async (t) => {
  const { client, store, runner, puts } = setup(t)
  assert.deepEqual(await client.putSession(sessionId, agentChat), { ok: true, value: { id: sessionId, created: true } })
  assert.ok((await client.sendAgentChatTurn({ sessionId, messageId: "before-enable", prompt: "Hello", agentChatToken })).ok)
  await runner.idle()
  assert.equal(store.getTurn(sessionId, "before-enable")?.status, "completed")
  assert.deepEqual(await client.putSession(sessionId, { ...agentChat, engine: PI_ENGINE }), { ok: true, value: { id: sessionId, created: false } })
  assert.equal(store.getSession(sessionId)?.engine, undefined)

  const durableId = "hs_agent_caller_durable"
  assert.ok((await client.putSession(durableId, { ...agentChat, engine: PI_ENGINE })).ok)
  assert.ok((await client.sendAgentChatTurn({ sessionId: durableId, messageId: "before-disable", prompt: "Hello", agentChatToken })).ok)
  assert.deepEqual(await client.putSession(durableId, agentChat), { ok: true, value: { id: durableId, created: false, engine: PI_ENGINE } })
  assert.equal(store.getSession(durableId)?.engine, PI_ENGINE)
  assert.equal(store.getTurn(durableId, "before-disable")?.status, "completed")
  assert.ok((await client.sendAgentChatTurn({ sessionId: durableId, messageId: "after-disable", prompt: "Continue", agentChatToken })).ok)
  assert.equal(store.getTurn(durableId, "after-disable")?.status, "completed")
  assert.deepEqual(puts, [201, 200, 201, 200])
})
