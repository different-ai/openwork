import assert from "node:assert/strict"
import { after, test, type TestContext } from "node:test"
import { createHeadlessRunnerClient } from "@openwork-ee/headless-protocol"
import { createHeadlessThreadClient, toTranscript } from "@openwork/headless-threads"
import { AUTOMATION_CLOUD_DEFAULT_MODEL } from "@openwork/types/automations"
import { GATEWAY_MODEL_ERRORS } from "@openwork/types/den/gateway"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { automationRunScope, personalAgentRunScope } from "../src/mcp/workbot-turn-limits.js"
import type { CloudAgentExecutorInput } from "../src/automations/cloud-agent-executor.js"
import type { HeadlessAgentExecutorDeps } from "../src/automations/headless-agent-executor.js"

process.env.DATABASE_URL = "mysql://test:test@127.0.0.1:3306/automation_runtime_unit_test"
process.env.DB_MODE = "mysql"
process.env.DATABASE_REDIS_URL = ""
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-automation-runtime-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-automation-runtime-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"
process.env.OTEL_SDK_DISABLED = "true"

const { executeHeadlessAgent } = await import("../src/automations/headless-agent-executor.js")
const { connectHealth, cloudAgentTurnFailure } = await import("../src/automations/cloud-agent-executor.js")
const { PreferenceRefusal } = await import("../src/model-preferences/resolve.js")
const { CloudAgentGatewayAccessError } = await import("../src/workbot/gateway-model.js")
const { client, readClient } = await import("../src/db.js")
after(async () => {
  if (readClient && "getConnection" in readClient) await readClient.end()
  if ("getConnection" in client) await client.end()
})
const HOUR = 3_600_000
const messageIds: string[] = []

function cloudComputer() {
  const organizationId = createDenTypeId("organization")
  const workerId = createDenTypeId("worker")
  const userId = createDenTypeId("user")
  const automationRunId = createDenTypeId("automationRun")
  const controller = new AbortController()
  const baseUrl = "https://worker.example"
  const input: Parameters<typeof connectHealth>[0] = {
    organizationId, workerId, baseUrl, workspaceId: "workspace", signal: controller.signal,
    access: { url: baseUrl, expiresAt: new Date(Date.now() + HOUR), workerId, hostToken: "host", clientToken: "client" },
    action: { kind: "agent", instructions: "Report", model: { providerId: "fixture", modelId: "selected" } },
    run: { automationRunId, userId, maximumRuntimeMs: HOUR, mcpScopes: [personalAgentRunScope(automationRunId)] },
  }
  const released: string[] = []
  const issued: string[] = []
  const revoked: string[] = []
  const options: NonNullable<Parameters<typeof connectHealth>[1]> = {
    credentials: {
      url: "https://den.example/mcp/agent",
      mint: async (request) => {
        assert.deepEqual(request, { organizationId, userId, ttlMs: HOUR,
          scopes: [automationRunScope(automationRunId), personalAgentRunScope(automationRunId)] })
        const tokenId = createDenTypeId("oauthAccessToken")
        issued.push(tokenId)
        return { token: `synthetic-${issued.length}`, tokenId, expiresAt: new Date(Date.now() + HOUR) }
      },
      revoke: async id => { revoked.push(id) },
    },
    materializeProviders: async () => ({ ok: true, status: "cached", fingerprint: "ok", providers: 1, missingMemberCredentials: [] }),
    fetchImpl: async (url, init) => {
      assert.equal(init.redirect, "error")
      if (url.endsWith("/status")) return Response.json({ automationEngine: true, chatRouting: true })
      if (url.includes("/health") || url.endsWith("/engine-refresh")) {
        const health = { usable: false, firstFailure: { code: "cloud_mcp_needs_auth", stage: "transport_auth" } }
        return Response.json(init.method === "POST" ? { health } : health)
      }
      assert.equal(url, `${baseUrl}/workspace/workspace/automation-engine`)
      const headers = new Headers(init.headers)
      assert.equal(headers.get("x-openwork-host-token"), "host")
      if (init.method === "DELETE") {
        released.push(headers.get("x-openwork-automation-engine") ?? "")
        return Response.json({ ok: true })
      }
      const body = JSON.parse(String(init.body))
      assert.equal(body.token, `synthetic-${issued.length}`)
      assert.equal(body.model, "selected")
      assert.equal(body.provider, "fixture")
      assert.equal(body.url, "https://den.example/mcp/agent")
      return Response.json({ ready: true })
    },
  }
  return { input, options, controller, issued, revoked, released }
}

test("the Cloud computer pauses on a rejected key and records only the safe explanation and usage", async () => {
  const code = "openwork_gateway_member_key_rejected"
  const responseBody = JSON.stringify({ error: { source: "openwork_gateway", code, message: "private provider text" } })
  const thread = createHeadlessThreadClient({
    baseUrl: "https://worker.example", workspaceId: "workspace", engine: "v2", token: "fixture",
    fetch: async (url, init) => {
      assert.equal(init?.method, "GET")
      if (url.endsWith("/active")) return Response.json({ data: {} })
      if (url.endsWith("/ses_run")) return Response.json({ data: { id: "ses_run" } })
      assert.ok(new URL(url).pathname.endsWith("/ses_run/message"))
      return Response.json({ data: [
        { id: "msg_reply", type: "assistant", error: { type: "api", message: "private body", responseBody },
          tokens: { input: 123, output: 4 }, cost: 0.01 },
        { id: "msg_prompt", type: "user", text: "Report" },
      ] })
    },
  })
  const waited = await thread.waitForThread("ses_run", { timeoutMs: 1_000 })
  assert.equal(waited.outcome, "failed")
  assert.ok(waited.terminalError)
  const transcript = toTranscript(waited.snapshot)
  assert.deepEqual(transcript.terminalError, waited.terminalError)
  const result = cloudAgentTurnFailure({ error: waited.terminalError, transcript })
  if (result.ok) assert.fail("Expected the run to pause")
  assert.equal(result.code, "model_access_lost")
  assert.equal(result.needsAttention, true)
  assert.equal(result.retryable, false)
  assert.equal(result.message, GATEWAY_MODEL_ERRORS[code])
  assert.equal(result.events?.at(-1)?.payload.message, result.message)
  assert.deepEqual(result.usage, { inputTokens: 123, outputTokens: 4, costMicros: 10_000 })
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test("Cloud computer obtains separate scoped credentials even when the saved sign-in is stale", async () => {
  const f = cloudComputer()
  for (let attempt = 1; attempt <= 2; attempt++) {
    const result = await connectHealth(f.input, f.options)
    assert.ok(result.ok && result.engine, "a stale interactive login must not block the run")
    assert.equal(JSON.stringify(result).includes("synthetic-"), false)
    assert.equal(f.issued.length, attempt)
    assert.equal(f.revoked.length, attempt - 1)
    await result.engine.release()
    assert.equal(f.released.at(-1), result.engine.lease)
    assert.deepEqual(f.revoked, f.issued)
  }
  assert.notEqual(f.released[0], f.released[1])
})

test("Cloud computer cleans up on failed or cancelled setup without falling back to the shared sign-in", async () => {
  for (const cancel of [false, true]) {
    const f = cloudComputer()
    const fetchImpl = f.options.fetchImpl
    assert.ok(fetchImpl)
    const start = connectHealth(f.input, { ...f.options, fetchImpl: async (url, init) => {
      if (init.method !== "POST") return fetchImpl(url, init)
      if (cancel) f.controller.abort()
      return Response.json({ message: "synthetic-secret" }, { status: 503 })
    } })
    if (cancel) await assert.rejects(start, { name: "AbortError" })
    else {
      const result = await start
      assert.ok(!result.ok && result.retryable)
      assert.equal(result.message.includes("synthetic-secret"), false)
    }
    assert.equal(f.released.length, 1)
    assert.deepEqual(f.revoked, f.issued)
  }
})

function fixture(t: TestContext, ticks: number[], statuses: string[], turnError: string | null = null) {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let aborted = 0
  let polls = 0
  let mints = 0
  let messageId = ""
  let sentModel = ""
  const models: Array<string | undefined> = []
  const ttls: number[] = []
  let accessRevoked = false
  const client = createHeadlessRunnerClient({
    config: { url: "http://runner", token: "synthetic-runner-token" },
    maxTokenTtlMs: HOUR,
    mintToken: async ({ ttlMs, model }) => {
      mints += 1
      ttls.push(ttlMs ?? 0)
      models.push(model)
      if (accessRevoked) throw new CloudAgentGatewayAccessError("gateway_member_access_missing")
      return { token: `synthetic-token-${mints}` }
    },
    fetch: async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname === "/v1/sessions") return Response.json({ id: "runtime-session" }, { status: 201 })
      if (url.pathname.endsWith("/turns")) {
        assert.equal(typeof init?.body, "string")
        if (typeof init?.body !== "string") throw new Error("Expected a turn body")
        const body: unknown = JSON.parse(init.body)
        if (!body || typeof body !== "object" || !("messageId" in body) || typeof body.messageId !== "string") throw new Error("Expected message id")
        messageId = body.messageId
        assert.ok("model" in body && typeof body.model === "string")
        sentModel = body.model
        messageIds.push(messageId)
        return Response.json({ state: "queued" }, { status: 202 })
      }
      if (url.pathname.endsWith("/abort")) { aborted += 1; return Response.json({ accepted: true }) }
      const status = aborted ? "aborted" : messageId ? statuses[polls++] ?? "running" : "idle"
      return Response.json({ turns: messageId ? [{ messageId, status, model: sentModel, error: turnError }] : [], messages: [], finalAssistantText: "Completed.", status: "idle" })
    },
  })
  const input: CloudAgentExecutorInput = {
    organizationId: "org_fixture", ownerMemberId: "om_fixture", automationRunId: "atr_fixture", automationName: "Report",
    action: { kind: "agent", instructions: "Prepare a report.", model: { providerId: "fixture", modelId: "fixture" } },
    maximumRuntimeMs: HOUR, previousReceipt: null, signal: new AbortController().signal, onAdmitted: async () => {},
  }
  let sleeps = 0
  const run = (overrides?: Partial<HeadlessAgentExecutorDeps>) => executeHeadlessAgent(input, {
    client, ownerUserId: async () => "usr_fixture", stillHeadless: async () => true,
    experiencePreference: async () => null,
    gatewayCatalog: async () => ({ defaultModel: "fixture", models: [{ id: "fixture", name: "Fixture", provider: "fixture" }], verified: true }),
    stepTurns: async () => true, pollIntervalMs: 1,
    sleep: async (_ms, signal) => { t.mock.timers.tick(ticks[sleeps++] ?? HOUR); signal.throwIfAborted() },
    ...overrides,
  })
  return { run, input, ttls, models, revokeModel: () => { accessRevoked = true }, aborted: () => aborted, sleeps: () => sleeps, mints: () => mints }
}

test("the headless executor continues past 15 minutes, refreshes credentials, and stops at exactly one hour", async (t) => {
  messageIds.length = 0
  const runtime = fixture(t, [900_001, 2_099_999, 599_999, 1], ["running", "interrupted", "running"])
  const result = await runtime.run()
  assert.equal(result.ok, false)
  if (result.ok) throw new Error("Expected the one-hour deadline")
  assert.equal(result.code, "execution_timed_out")
  assert.equal(result.status, "failed")
  assert.equal(runtime.sleeps(), 4, "no earlier whole-run deadline cuts off useful work")
  assert.equal(runtime.aborted(), 1)
  assert.equal(runtime.mints(), 2, "an interrupted credential stretch gets fresh credentials")
  assert.deepEqual(runtime.ttls, [HOUR, HOUR], "credential TTL is still capped at one hour")
  assert.equal(messageIds.length, 2)
  assert.equal(messageIds[0], messageIds[1], "credential renewal resumes the same turn rather than repeating work")
})

test("a saved one-hour budget can finish normally after 20 minutes", async (t) => {
  const runtime = fixture(t, [1_200_000], ["completed"])
  const result = await runtime.run()
  assert.equal(result.ok, true)
  assert.equal(runtime.aborted(), 0)
})

test("the existing 15-minute budget is still enforced when no one changes it", async (t) => {
  const runtime = fixture(t, [900_000], ["running"])
  runtime.input.maximumRuntimeMs = 900_000
  const result = await runtime.run()
  assert.equal(result.ok, false)
  if (result.ok) throw new Error("Expected the saved deadline")
  assert.equal(result.code, "execution_timed_out")
  assert.equal(runtime.aborted(), 1)
})

test("a failed or unverified catalog lookup can retry without asking the owner to change models", async (t) => {
  const runtime = fixture(t, [], [])
  runtime.input.action.model = AUTOMATION_CLOUD_DEFAULT_MODEL
  const rejectedLookup = async () => { throw new Error("synthetic catalog failure") }
  for (const gatewayCatalog of [rejectedLookup, async () => ({ defaultModel: "fixture", models: [], verified: false })]) {
    const result = await runtime.run({
      gatewayCatalog,
      cloudDefaultModel: async () => ({ model: "fixture", source: "organization" }),
    })
    assert.deepEqual(result, {
      ok: false,
      status: "failed",
      code: "execution_failed",
      message: "OpenWork couldn't check cloud model availability. Try again in a moment.",
      retryable: true,
    })
  }
  assert.equal(runtime.mints(), 0)
})

for (const [code, message] of Object.entries(GATEWAY_MODEL_ERRORS)) {
  test(`Automation pauses once and explains ${code} without replaying the run`, async (t) => {
    const runtime = fixture(t, [1], ["failed"], code)
    const result = await runtime.run()
    assert.equal(result.ok, false)
    if (result.ok) throw new Error("Expected the provider failure")
    assert.equal(result.code, "provider_unavailable")
    assert.equal(result.message, message)
    assert.equal(result.retryable, false)
    assert.equal(result.needsAttention, true)
    assert.equal(runtime.mints(), 1)
  })
}

test("a provider outage after selecting the default remains retryable", async (t) => {
  const runtime = fixture(t, [1], ["failed"], "model_http_503")
  runtime.input.action.model = AUTOMATION_CLOUD_DEFAULT_MODEL
  const result = await runtime.run({ cloudDefaultModel: async () => ({ model: "fixture", source: "organization" }) })
  assert.equal(result.ok, false)
  if (result.ok) throw new Error("Expected a provider outage")
  assert.equal(result.code, "execution_failed")
  assert.match(result.message, /cloud model was briefly unavailable/i)
  assert.equal(result.retryable, true)
  assert.equal(result.needsAttention, undefined)
  assert.equal(runtime.mints(), 1, "the assigned default made it through to execution")
})

test("a deployment without AI Gateway needs setup, not a retry", async (t) => {
  const runtime = fixture(t, [], [])
  runtime.input.action.model = AUTOMATION_CLOUD_DEFAULT_MODEL
  const result = await runtime.run({ gatewayCatalog: async () => { throw new CloudAgentGatewayAccessError("gateway_not_configured") } })
  assert.equal(result.ok, false)
  if (result.ok) throw new Error("Expected missing deployment setup")
  assert.equal(result.code, "execution_runtime_unavailable")
  assert.match(result.message, /AI Gateway is not configured for this deployment/)
  assert.equal(result.retryable, false)
  assert.equal(result.needsAttention, true)
  assert.equal(runtime.mints(), 0)
})

const shouldNotSelect = async () => assert.fail("This run must not select another model")

test("an inherited automation chooses the routine preference for its run-as member and keeps it on interruption", async (t) => {
  const runtime = fixture(t, [1, 1], ["interrupted", "completed"])
  runtime.input.action.model = AUTOMATION_CLOUD_DEFAULT_MODEL
  let lookups = 0
  const result = await runtime.run({
    experiencePreference: async (actor, experience) => {
      lookups += 1
      assert.deepEqual(actor, { userId: "usr_fixture", organizationId: "org_fixture", memberId: "om_fixture" })
      assert.equal(experience, "routine")
      return { model: "member-alias", choice: { providerId: "provider", modelId: "upstream" }, source: "team" }
    },
    gatewayCatalog: shouldNotSelect,
    cloudDefaultModel: shouldNotSelect,
  })
  assert.equal(result.ok, true)
  assert.equal(lookups, 1)
  assert.deepEqual(runtime.models, ["member-alias", "member-alias"])
})

test("a blocked routine preference stops before admission without using legacy", async (t) => {
  const runtime = fixture(t, [], [])
  runtime.input.action.model = AUTOMATION_CLOUD_DEFAULT_MODEL
  runtime.input.onAdmitted = shouldNotSelect
  const result = await runtime.run({
    experiencePreference: async () => { throw new PreferenceRefusal("budget_exhausted", "blocked") },
    gatewayCatalog: shouldNotSelect,
    cloudDefaultModel: shouldNotSelect,
  })
  if (result.ok) assert.fail("Expected a spending refusal")
  assert.equal(result.code, "model_access_lost")
  assert.match(result.message, /spending limit/)
  assert.equal(result.retryable, false)
  assert.equal(runtime.mints(), 0)
})

test("explicit automation models bypass routine preferences", async (t) => {
  const runtime = fixture(t, [1], ["completed"])
  const result = await runtime.run({ experiencePreference: shouldNotSelect, cloudDefaultModel: shouldNotSelect })
  assert.equal(result.ok, true)
  assert.deepEqual(runtime.models, ["fixture"])
})

test("a receipt keeps the selected model and member when the worker stopped before dispatch", async (t) => {
  const runtime = fixture(t, [1], ["completed"])
  runtime.input.action.model = AUTOMATION_CLOUD_DEFAULT_MODEL
  runtime.input.previousReceipt = { runtime: "headless", sessionId: "runtime-session", messageId: "saved", memberId: "om_fixture", model: "original-alias" }
  const overrides = { experiencePreference: shouldNotSelect, gatewayCatalog: shouldNotSelect, cloudDefaultModel: shouldNotSelect }
  runtime.input.ownerMemberId = "different-member"
  const mismatch = await runtime.run(overrides)
  if (mismatch.ok) assert.fail("Expected a membership refusal")
  assert.equal(mismatch.code, "owner_membership_lost")
  assert.equal(runtime.mints(), 0)
  runtime.input.ownerMemberId = "om_fixture"
  assert.equal((await runtime.run(overrides)).ok, true)
  assert.deepEqual(runtime.models, ["original-alias"])

  runtime.revokeModel()
  const revoked = await runtime.run(overrides)
  if (revoked.ok) assert.fail("Expected a model-access refusal")
  assert.equal(revoked.code, "provider_unavailable")
  assert.equal(revoked.retryable, false)
  assert.deepEqual(runtime.models, ["original-alias", "original-alias"])
})
