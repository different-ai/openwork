import assert from "node:assert/strict"
import { beforeEach, mock, test } from "node:test"
import { HeadlessResumeGrantTable, MemberTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId } from "@openwork-ee/utils/typeid"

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
  assert.deepEqual(authorize.mock.calls.map((call) => call.arguments), [[actor, original]])
  assert.equal(readSession.mock.calls[0]?.arguments[1].messageId, turn.messageId)
  savedModel = null
  assert.deepEqual(await exchangeHeadlessResumeGrant(row, { ...task, model: original }), unavailable)
})
