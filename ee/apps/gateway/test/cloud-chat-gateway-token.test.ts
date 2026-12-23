import assert from "node:assert/strict"
import { once } from "node:events"
import { test } from "node:test"
import { Hono } from "hono"
import { createGatewayModelAlias, createProviderCatalog } from "@openwork-ee/gateway-catalog"
import { signCloudChatGatewayToken } from "@openwork-ee/gateway-upstreams/cloud-chat-gateway-token"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import type { ActiveGatewayKey } from "../src/keys.js"
import type { InferenceAuthEnv } from "../src/middleware/inference-auth.js"
import type { OrganizationVariables } from "../src/middleware/org-context.js"
import type { GatewayAccessRow } from "../src/provider-access.js"
import type { GatewayCredential, GatewayProvider } from "../src/provider-credentials.js"
import type { GatewayRequestLogRow } from "../src/request-log.js"

process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const { gatewayAuth } = await import("../src/middleware/gateway-auth.js")
const { registerGatewayRoutes } = await import("../src/gateway.js")
const { modelOptions } = await import("../../headless-runner/cloud-chats/model.mjs")
const { callbackRelay } = await import("../../headless-runner/cloud-chats/fleet/relay.mjs")

const secret = process.env.DEN_DB_ENCRYPTION_KEY
const organizationId = createDenTypeId("organization")
const memberId = createDenTypeId("member")
const providerId = createDenTypeId("inferenceProvider")
const memberKey: Extract<ActiveGatewayKey, { source: "member" }> = {
  source: "member",
  id: createDenTypeId("gatewayKey"),
  organization_id: organizationId,
  org_membership_id: memberId,
}

function createApp(options?: {
  memberKey?: Extract<ActiveGatewayKey, { source: "member" }> | null
  now?: number
}) {
  const lookups: Array<{ organizationId: string; memberId: string }> = []
  const app = new Hono<InferenceAuthEnv>()
  app.use("*", gatewayAuth({
    findActiveGatewayKey: async () => assert.fail("Short-lived Cloud chat tokens must not use bearer key lookup"),
    cloudChatToken: {
      signingSecret: secret,
      findActiveMemberGatewayKey: async (input) => {
        lookups.push(input)
        return options && "memberKey" in options ? (options.memberKey ?? null) : memberKey
      },
      now: options?.now ? () => options.now! : undefined,
    },
  }))
  app.all("*", (c) => c.json(c.get("inference")))
  return { app, lookups }
}

test("short-lived Cloud chat token authenticates /api/v1/providers/* across Anthropic, OpenAI, and Google headers", async () => {
  const now = 1_700_000_000_000
  const { token } = signCloudChatGatewayToken(secret, { organizationId, memberId }, { now, ttlSeconds: 300 })
  const { app, lookups } = createApp({ now: now + 10_000 })

  const cases = [
    [`/api/v1/providers/${providerId}/messages`, { "x-api-key": token }],
    [`/api/v1/providers/${providerId}/responses`, { authorization: `Bearer ${token}` }],
    [`/api/v1/providers/${providerId}/chat/completions`, { authorization: `Bearer ${token}` }],
    [`/api/v1/providers/${providerId}/models/gwm_test:streamGenerateContent?alt=sse`, { "x-goog-api-key": token }],
  ] as const

  for (const [path, headers] of cases) {
    const response = await app.request(path, { method: "POST", headers })
    assert.equal(response.status, 200, path)
    assert.deepEqual(await response.json(), {
      kind: "gateway",
      organizationId,
      orgMembershipId: memberId,
      keySource: "member",
      gatewayKeyId: memberKey.id,
    })
  }
  assert.equal(lookups.length, cases.length)
  assert.deepEqual(lookups[0], { organizationId, memberId })
})

test("short-lived Cloud chat token is rejected when expired, revoked, or used outside /api/v1/providers/*", async () => {
  const now = 1_700_000_000_000
  const { token } = signCloudChatGatewayToken(secret, { organizationId, memberId }, { now, ttlSeconds: 300 })

  // Expired
  const expired = createApp({ now: now + 300_000 })
  assert.equal((await expired.app.request(`/api/v1/providers/${providerId}/messages`, { method: "POST", headers: { "x-api-key": token } })).status, 401)
  assert.equal(expired.lookups.length, 0)

  // Revoked member / gateway key
  const revoked = createApp({ now: now + 10_000, memberKey: null })
  assert.equal((await revoked.app.request(`/api/v1/providers/${providerId}/messages`, { method: "POST", headers: { "x-api-key": token } })).status, 401)
  assert.equal(revoked.lookups.length, 1)

  // Outside /api/v1/providers/*
  const restricted = createApp({ now: now + 10_000 })
  for (const path of ["/api/v1/provider-tests", "/api/v1/messages", "/api/v1/chat/completions", "/api/v1/cursor/responses", "/api/v1/claude-code/v1/messages", "/api/v1/codex/responses"]) {
    assert.equal((await restricted.app.request(path, { method: "POST", headers: { "x-api-key": token } })).status, 401, path)
  }
  assert.equal(restricted.lookups.length, 0)
})

test("end-to-end: Cloud chat model.mjs -> relay.mjs -> AI Gateway preserves Claude beta headers and thinking block binding without Den proxying", async (t) => {
  const upstreamCalls: Request[] = []
  const logs: GatewayRequestLogRow[] = []
  const groupId = createDenTypeId("gatewayModelGroup")
  const setId = createDenTypeId("gatewayCredentialSet")
  const modelRowId = createDenTypeId("inferenceProviderModel")
  const modelAlias = createGatewayModelAlias({ modelGroupId: groupId, gatewayProviderModelId: modelRowId, credentialSetId: setId })
  const nowDate = new Date()
  const accessRow: GatewayAccessRow = {
    grant: { id: createDenTypeId("inferenceProviderAccess"), gateway_provider_id: providerId, model_group_id: groupId, credential_set_id: setId, audience_key: "organization", org_membership_id: null, team_id: null, created_at: nowDate },
    group: { id: groupId, gateway_provider_id: providerId, name: "Default", description: null, status: "active", created_at: nowDate, updated_at: nowDate },
    credentialSet: { id: setId, gateway_provider_id: providerId, created_by_org_membership_id: null, name: "Organization key", credential_mode: "org", oauth_client_id: null, oauth_client_secret: null, oauth_tenant_id: null, aws_sso: null, status: "active", created_at: nowDate, updated_at: nowDate },
    model: { id: modelRowId, gateway_provider_id: providerId, model_id: "claude-fable-5-2", name: "Claude Fable 5.2", created_at: nowDate, model_config: { id: "claude-fable-5-2", name: "Claude Fable 5.2" } },
  }
  const provider: GatewayProvider = {
    id: providerId,
    organization_id: organizationId,
    provider_id: "anthropic",
    provider_config: { id: "anthropic", name: "Anthropic", npm: "@ai-sdk/anthropic", env: ["ANTHROPIC_API_KEY"], api: "https://api.anthropic.com/v1" },
    settings: {},
    status: "active",
  }
  const credential: GatewayCredential = {
    id: createDenTypeId("inferenceProviderCredential"),
    kind: "api_key",
    secret: "sk-ant-upstream-fixture-0000",
    expires_at: null,
    status: "active",
  }
  const gatewayApp = new Hono<{ Variables: InferenceAuthEnv["Variables"] & OrganizationVariables }>()
  gatewayApp.use("/api/v1/*", gatewayAuth({
    findActiveGatewayKey: async () => assert.fail("Expected short-lived Cloud chat token auth"),
    cloudChatToken: {
      signingSecret: secret,
      findActiveMemberGatewayKey: async () => memberKey,
    },
  }))
  gatewayApp.use("/api/v1/*", async (c, next) => {
    c.set("organization", { id: organizationId, metadata: null })
    await next()
  })
  registerGatewayRoutes(gatewayApp, {
    fetch: async (input, init) => {
      upstreamCalls.push(new Request(input, init))
      return Response.json({
        id: "msg_fixture",
        type: "message",
        role: "assistant",
        model: "claude-fable-5-2",
        content: [{ type: "text", text: "OK" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 2 },
      })
    },
    insertRequestLog: async (row) => { logs.push(row) },
    updateRequestLog: async (row) => { logs.push(row); return true },
    reporter: { request: () => {}, handledError: () => {} },
    checkUsage: async () => null,
    bedrockGuardrailsEnabled: async () => false,
    vertexAiScopeEnabled: async () => false,
    loadGatewayProvider: async () => provider,
    loadGatewayAccess: async () => [accessRow],
    loadMemberGatewayAccess: async () => [accessRow],
    loadProviderCredential: async () => credential,
    refreshMemberToken: async () => ({ kind: "error", reason: "unsupported" }),
    mintGcpAccessToken: async () => { throw new Error("unused") },
    mintAwsRoleCredentials: async () => { throw new Error("unused") },
    catalog: createProviderCatalog({
      anthropic: { id: "anthropic", name: "Anthropic", npm: "@ai-sdk/anthropic", env: ["ANTHROPIC_API_KEY"], api: "https://api.anthropic.com/v1" },
    }),
    now: () => new Date(),
    loadAutoRouterConfig: async () => null,
    loadMemberAutoRouters: async () => [],
    askJev: async () => { throw new Error("unused") },
    autoRouterReasoning: { get: async () => null, set: async () => {} },
    autoRouterRoutingConfigured: false,
  })

  const userId = createDenTypeId("user")
  const owner = `${organizationId}:${userId}`
  const denToken = "a".repeat(64)
  const denOriginUrl = "http://api-private-fixture:10000"
  const gatewayOriginUrl = "http://inference-private-fixture:10000"
  const denCalls: string[] = []
  const relay = callbackRelay({
    origin: denOriginUrl,
    gatewayOrigin: gatewayOriginUrl,
    org: organizationId,
    token: denToken,
    request: async (url, init) => {
      const parsed = new URL(url)
      if (parsed.origin === denOriginUrl) {
        denCalls.push(`${init.method} ${parsed.pathname}`)
        assert.equal(parsed.pathname, "/v1/internal/cloud-chats/gateway-token")
        return Response.json(signCloudChatGatewayToken(secret, { organizationId, memberId }))
      }
      assert.equal(parsed.origin, gatewayOriginUrl)
      return gatewayApp.request(new Request(`http://gateway.local${parsed.pathname}${parsed.search}`, init))
    },
  })
  relay.listen(0, "127.0.0.1")
  await once(relay, "listening")
  t.after(() => relay.close())

  const relayBase = `http://127.0.0.1:${relay.address().port}`
  const relayAdapter = modelOptions(
    { OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:8789/", OPENWORK_CHAT_CELL_DIGEST: "fixture", OPENWORK_CHAT_CATALOG: "1" },
    owner,
    {
      modelId: modelAlias,
      models: [{ id: modelAlias, name: "Claude Fable 5.2", provider: "anthropic", gatewayProviderId: providerId, protocol: "anthropic" }],
    },
  )
  const realFetch = globalThis.fetch
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
    const rewritten = typeof input === "string" ? input.replace("http://127.0.0.1:8789", relayBase) : input
    return realFetch(rewritten, init)
  })

  const beta = "interleaved-thinking-2025-05-14,thinking-binding-controls-2026-08-01"
  const response = await relayAdapter.fetch("http://127.0.0.1:8789/v1/internal/cloud-chats/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
      "anthropic-beta": beta,
      "x-api-key": "openwork-chat",
    },
    body: JSON.stringify({
      model: modelAlias,
      max_tokens: 1024,
      thinking: { type: "adaptive", display: "summarized", block_binding: { prefix_mismatch_behavior: "drop_block" } },
      messages: [{ role: "user", content: "Hello" }],
    }),
  })
  assert.equal(response.status, 200)
  const payload = await response.json() as { content: Array<{ text: string }> }
  assert.equal(payload.content[0]?.text, "OK")
  assert.deepEqual(denCalls, ["POST /v1/internal/cloud-chats/gateway-token"])
  assert.equal(upstreamCalls.length, 1)
  assert.equal(upstreamCalls[0]!.headers.get("anthropic-beta"), beta)
  assert.equal(upstreamCalls[0]!.headers.get("anthropic-version"), "2023-06-01")
  assert.equal(upstreamCalls[0]!.headers.get("x-api-key"), "sk-ant-upstream-fixture-0000")
  const upstreamBody = await upstreamCalls[0]!.json() as { model: string; thinking: { block_binding: { prefix_mismatch_behavior: string } } }
  assert.equal(upstreamBody.model, "claude-fable-5-2")
  assert.equal(upstreamBody.thinking.block_binding.prefix_mismatch_behavior, "drop_block")
  assert.ok(logs.some((row) => row.gateway_key_id === memberKey.id && row.org_membership_id === memberId))
})
