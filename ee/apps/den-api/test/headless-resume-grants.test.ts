import assert from "node:assert/strict"
import { beforeEach, mock, test } from "node:test"
import { HeadlessResumeGrantTable, MemberTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { createHeadlessRunnerClient } from "@openwork-ee/headless-protocol"
import { agentCheckPrompt, agentOneMessageInstructions } from "@openwork/automations/proactive-brief"
import { createApp } from "../../headless-runner/src/app.js"
import { sessionMemory } from "../../headless-runner/src/memory.js"
import type { ModelClient } from "../../headless-runner/src/model.js"
import { nodeSqlite } from "../../headless-runner/src/node-sqlite.js"
import { grantVault } from "../../headless-runner/src/resume-grants.js"
import { Runner } from "../../headless-runner/src/runner.js"
import { SelfResume } from "../../headless-runner/src/self-resume.js"
import { Store } from "../../headless-runner/src/store.js"
import type { ToolCall } from "../../headless-runner/src/types.js"
import { runAgentSessionTurn } from "../src/workbot-proactive/turn.js"

const actor = { userId: createDenTypeId("user"), organizationId: createDenTypeId("organization") }
const memberId = createDenTypeId("member")
const turn = { sessionId: "fixture-session", messageId: "fixture-turn" }
const original = "original-gateway-model"
const replacement = "different-gateway-model"
const canonical = "member-specific-gateway-model"
const access = { baseUrl: "https://gateway.example.test/provider/original", apiKey: "fixture-member-key", protocol: "openai", model: canonical } as const
type Grant = typeof HeadlessResumeGrantTable.$inferSelect
let stored: Grant | undefined
let availableMember: string | null
let defaultModel: string
let resolvedModel: string
let denied: boolean
let savedModel: string | null
const mint = mock.fn(async (_input: unknown) => ({ token: "fixture-mcp", tokenId: "fixture-mcp-id", expiresAt: new Date() }))
const revoke = mock.fn(async (_tokenId: string) => {})
const authorize = mock.fn(async (_actor: unknown, _model: string) => {
  if (denied) throw new Error("gateway_member_access_missing")
  return { ...access, model: resolvedModel }
})
const selectDefault = mock.fn(async () => defaultModel)
const readSession = mock.fn(async (_session: string, _input: { messageId: string }) => ({
  ok: true,
  value: { turns: savedModel ? [{ messageId: turn.messageId, model: savedModel, modelAccessRequired: true }] : [] },
}))

const database = {
  select: (columns?: unknown) => ({ from: (table: unknown) => ({ where: () => ({ limit: async () => {
    if (table === MemberTable) return availableMember ? [{ id: availableMember }] : []
    if (table === HeadlessResumeGrantTable) return columns ? [{ revokedAt: null }] : [stored]
    return []
  } }) }) }),
  insert: () => ({ values: async (row: Grant) => { stored = row } }),
  delete: () => ({ where: async () => undefined }),
  update: () => ({ set: () => ({ where: async () => undefined }) }),
}

mock.module(new URL("../src/db.ts", import.meta.url), { exports: { db: { ...database, $primary: database } } })
mock.module(new URL("../src/mcp/headless-run-token-mint.ts", import.meta.url), { exports: { mintHeadlessRunMcpToken: mint, revokeHeadlessRunMcpToken: revoke } })
mock.module(new URL("../src/observability/logger.ts", import.meta.url), { exports: { appLogger: { child: () => ({ warn: () => undefined }) } } })
mock.module(new URL("../src/utils/rate-limit.ts", import.meta.url), { exports: { checkRateLimit: async () => null } })
mock.module(new URL("../src/workbot/model.ts", import.meta.url), { exports: { organizationCloudModelSelection: selectDefault } })
mock.module(new URL("../src/workbot/gateway-model.ts", import.meta.url), { exports: { cloudAgentGatewayAccess: authorize } })
mock.module(new URL("../src/workbot/managed-luna.ts", import.meta.url), { exports: { workbotManagedLunaAccess: () => assert.fail("unexpected managed model") } })
mock.module(new URL("../src/headless-runner/session-index.ts", import.meta.url), { exports: { indexCapabilityForTurn: async () => undefined } })
mock.module(new URL("../src/headless-runner/client.ts", import.meta.url), { exports: { defaultHeadlessRunnerDeps: () => ({ config: {} }), createHeadlessRunnerClient: () => ({ readSession }) } })
mock.module(new URL("../src/slack-assistant/desktop-handoff.ts", import.meta.url), { exports: { recordSlackRunToken: async () => true } })

const { activeHeadlessResumeGrantMember, exchangeHeadlessResumeGrant, findHeadlessResumeGrant, mintHeadlessTurnCredentials } = await import("../src/headless-runner/resume-grants.js")

beforeEach(() => {
  stored = undefined
  availableMember = memberId
  defaultModel = original
  resolvedModel = canonical
  denied = false
  savedModel = original
  for (const fn of [mint, revoke, authorize, selectDefault, readSession]) fn.mock.resetCalls()
})

async function grant() {
  const result = await mintHeadlessTurnCredentials({ ...actor, ...turn, readOnly: true, scopes: ["fixture:read"] })
  assert.ok(result.resumeGrant)
  const row = await findHeadlessResumeGrant(result.resumeGrant)
  assert.ok(row)
  authorize.mock.resetCalls()
  mint.mock.resetCalls()
  return row
}

const unavailable = { ok: false, status: 403, error: "model_unavailable" }

test("changing the default cannot repin a saved turn or its child task", async () => {
  const row = await grant()
  defaultModel = replacement
  assert.deepEqual(await exchangeHeadlessResumeGrant(row, { ...turn, memberId, model: replacement, modelAccessRequired: true }), unavailable)
  assert.equal(authorize.mock.callCount(), 0)
  assert.equal(mint.mock.callCount(), 0)

  const resumed = await exchangeHeadlessResumeGrant(row, { ...turn, messageId: `${turn.messageId}.t1`, memberId })
  assert.ok(resumed.ok)
  assert.deepEqual(resumed.modelAccess, access)
  assert.equal(resumed.readOnly, true, "a fully read-only grant stays read-only")
  assert.deepEqual(authorize.mock.calls.map((call) => call.arguments), [[actor, original]])
  assert.equal(selectDefault.mock.callCount(), 1, "only new turns read defaults")
  assert.equal(readSession.mock.callCount(), 0, "new grants carry their own binding")
  assert.deepEqual(mint.mock.calls[0]?.arguments, [{ ...actor, readOnly: true, scopes: ["fixture:read"] }])
})

test("replacement membership cannot use the existing grant", async () => {
  const row = await grant()
  availableMember = createDenTypeId("member")
  const current = await activeHeadlessResumeGrantMember(row)
  assert.notEqual(current, memberId)
  assert.deepEqual(await exchangeHeadlessResumeGrant(row, { ...turn, memberId: current, model: original }), {
    ok: false, status: 403, error: "membership_inactive",
  })
  assert.equal(authorize.mock.callCount(), 0)
  assert.equal(mint.mock.callCount(), 0)
})

test("a membership change during refresh revokes the freshly minted token", async () => {
  const row = await grant()
  const resumed = await exchangeHeadlessResumeGrant(row, {
    ...turn, memberId, afterMint: async () => { availableMember = null },
  })
  assert.deepEqual(resumed, { ok: false, status: 403, error: "membership_inactive" })
  assert.deepEqual(revoke.mock.calls.map((call) => call.arguments), [["fixture-mcp-id"]])
})

test("omitting model access does not skip reauthorization or fall back after a revoked grant", async () => {
  const row = await grant()
  denied = true
  defaultModel = replacement
  assert.deepEqual(await exchangeHeadlessResumeGrant(row, { ...turn, memberId, modelAccessRequired: false }), unavailable)
  assert.deepEqual(authorize.mock.calls.map((call) => call.arguments), [[actor, original]])
  assert.equal(selectDefault.mock.callCount(), 1)
  assert.equal(mint.mock.callCount(), 0)
})

test("reauthorization cannot replace the authorized Gateway alias", async () => {
  const row = await grant()
  resolvedModel = replacement
  assert.deepEqual(await exchangeHeadlessResumeGrant(row, { ...turn, memberId, model: original, modelAccessRequired: true }), unavailable)
  assert.equal(mint.mock.callCount(), 0)
})

test("legacy grants use the original runner turn as a trusted model source", async () => {
  const row = { ...await grant(), scopes: null }
  defaultModel = replacement
  const task = { ...turn, messageId: `${turn.messageId}.t1`, memberId }
  assert.deepEqual(await exchangeHeadlessResumeGrant(row, { ...task, model: replacement }), unavailable)
  assert.equal(authorize.mock.callCount(), 0)
  assert.equal(mint.mock.callCount(), 0)
  const resumed = await exchangeHeadlessResumeGrant(row, task)
  assert.ok(resumed.ok)
  assert.deepEqual(resumed.modelAccess, access)
  assert.equal(resumed.readOnly, true, "a fully read-only grant stays read-only")
  assert.deepEqual(authorize.mock.calls.map((call) => call.arguments), [[actor, original]])
  assert.equal(readSession.mock.calls[0]?.arguments[1].messageId, turn.messageId)
  savedModel = null
  assert.deepEqual(await exchangeHeadlessResumeGrant(row, { ...task, model: original }), unavailable)
})

test("scheduled checks keep progress across runner recovery and token renewal while apps stay read-only", async (t) => {
  const store = new Store(nodeSqlite(":memory:"))
  t.after(() => store.close())
  const sessionId = "hs_agent_progress"
  store.putSession(sessionId, {})
  const expired = "memory/checks/2026-11-03/09-00.md"
  const boundary = "memory/checks/2026-11-04/09-00.md"
  const first = "memory/checks/2026-11-18/09-00.md"
  for (const path of [expired, boundary, "draft.md"]) store.writeFile(sessionId, path, "kept")
  const usage = { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 }
  let processed = 0
  let blockSave = false
  const model: ModelClient = {
    async complete({ messages, system, tools }) {
      const prompt = messages.findLast(message => message.role === "user")
      assert.ok(prompt?.role === "user")
      const path = prompt.text.match(/checkpoint to (memory\/checks\/\S+\.md),/)?.[1]
      assert.ok(path)
      const last = messages.at(-1)
      if (last?.role === "user") return { text: "", usage, toolCalls: [{ id: "read", name: "events", input: {} }] }
      if (last?.role === "tool" && last.name === "events") {
        assert.equal(last.output, "event-1")
        assert.ok(tools.some(tool => tool.name === "write_file"))
        const seen = system.includes(`## ${first}\nevent-1`)
        const toolCalls: ToolCall[] = [{ id: "save", name: "write_file", input: { path, content: last.output } }]
        if (!seen) {
          processed++
          assert.match(prompt.text, /delete checkpoints in memory\/checks\/ from before 2026-11-04/)
          toolCalls.unshift(
            { id: "edit", name: "edit_file", input: { path: "./memory/notes.md", find: "previous", replace: "Processed event-1" } },
            { id: "notes", name: "write_file", input: { path: "memory/notes.md", content: "Processed event-1" } },
          )
          toolCalls.push({ id: "expire", name: "delete_file", input: { path: expired } })
        } else assert.match(system, /Processed event-1/)
        return { text: "", usage, toolCalls }
      }
      return { text: "NO_REPLY", usage, toolCalls: [] }
    },
  }
  const start = () => {
    const resume = new SelfResume({
      store, vault: grantVault("test-runner-key"), exchange: async input => {
        const row = await findHeadlessResumeGrant(input.grant)
        assert.ok(row)
        const fresh = await exchangeHeadlessResumeGrant(row, { ...input, memberId })
        assert.ok(fresh.ok)
        return { ...fresh, expiresAt: fresh.expiresAt.toISOString() }
      },
    })
    const runner = new Runner({
      store, resume, model, modelForAccess: () => model, defaultModel: original, stepAlarm: true,
      limits: { maxConcurrentTurns: 1, maxSteps: 8, turnTimeoutMs: Infinity, credentialRefreshMs: 0, contextCharBudget: 100_000 },
      memory: session => {
        const memory = sessionMemory(store, session.id)
        return blockSave ? { ...memory, write: async () => ({ ok: false, message: "Permission denied" }) } : memory
      },
      mcp: async () => ({
        tools: [{ name: "events", description: "List events", inputSchema: { type: "object" }, readOnly: true }],
        call: async () => ({ output: "event-1", isError: false }),
        close: async () => {},
      }),
    })
    runner.recoverSteps()
    return { runner, resume, app: createApp({ store, runner, apiToken: "fixture-service" }) }
  }
  let host = start()
  const client = createHeadlessRunnerClient({
    config: { url: "http://runner.test", token: "fixture-service" },
    fetch: (url, init) => host.app.request(String(url), init),
    mintToken: mintHeadlessTurnCredentials, modelAccessRequired: () => true, maxTokenTtlMs: 60_000,
  })
  let polls = 0
  const run = (hour: number) => runAgentSessionTurn({
    actor, sessionId, messageId: `check-${hour}`, model: original, scopes: ["fixture:read"],
    instructions: agentOneMessageInstructions({ name: "Reader", brief: "Check the event feed" }),
    prompt: agentCheckPrompt({
      occasion: { kind: "scheduled" }, now: Date.UTC(2026, 10, 18, hour), timeZone: "UTC", nextCheckAt: null,
      extraChecksLeft: 0, sources: [], oneMessage: { name: "Reader", sentToday: 0, cap: 4, conversation: [] },
    }),
  }, {
    client, now: () => polls, deadlineMs: 10, pollMs: 1,
    sleep: async () => {
      await host.runner.runDueSteps()
      await host.runner.selfResume()
      if (++polls === 1) {
        await host.resume.settled()
        host = start()
      }
    },
  })
  assert.equal((await run(9)).kind, "answered")
  assert.equal(store.readFile(sessionId, first), "event-1")
  assert.equal(store.readFile(sessionId, "memory/notes.md"), "Processed event-1")
  assert.equal(store.readFile(sessionId, expired), null)
  assert.equal(store.readFile(sessionId, boundary), "kept")
  assert.equal(store.readFile(sessionId, "draft.md"), "kept")
  assert.equal((await run(10)).kind, "answered")
  assert.equal(store.readFile(sessionId, "memory/checks/2026-11-18/10-00.md"), "event-1")
  assert.equal(processed, 1)
  const admissions = []
  for (const call of mint.mock.calls) {
    const request = call.arguments[0]
    assert.ok(request && typeof request === "object")
    assert.partialDeepStrictEqual(request, { readOnly: true, scopes: ["fixture:read"] })
    if ("messageId" in request) admissions.push(request.messageId)
  }
  assert.deepEqual(admissions, ["check-9", "check-10"])
  assert.ok(mint.mock.callCount() > admissions.length, "the runner used fresh tokens")

  blockSave = true
  assert.deepEqual(await run(11), { kind: "unavailable", code: "agent_progress_save_failed" })
  assert.equal(store.readFile(sessionId, "memory/checks/2026-11-18/11-00.md"), null)
})
