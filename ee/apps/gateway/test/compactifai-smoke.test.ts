// Live smoke test: every CompactifAI model in the catalog, at every reasoning
// effort it advertises, through the real gateway handler to the provider's API.
// Only the database is stubbed. It spends real tokens, so it is opt-in:
//   COMPACTIFAI_SMOKE=1 COMPACTIFAI_API_KEY=... pnpm exec node \
//     --conditions=development --import tsx --test test/compactifai-smoke.test.ts
import assert from "node:assert/strict"
import { test } from "node:test"
import { Hono } from "hono"
import { z } from "zod"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import type { GatewayAccessRow } from "../src/provider-access.js"
import type { GatewayCredential, GatewayProvider } from "../src/provider-credentials.js"
import type { GatewayRequestLogRow } from "../src/request-log.js"
import type { InferenceAuthVariables } from "../src/middleware/inference-auth.js"
import type { OrganizationVariables } from "../src/middleware/org-context.js"
import { readProviderCatalog } from "../src/models/catalog.js"

// env.ts validates at import; nothing here touches a database.
process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const { registerGatewayRoutes, gatewayPathPrefix } = await import("../src/gateway.js")
const { createProviderCatalog } = await import("@openwork-ee/gateway-catalog")

const apiKey = process.env.COMPACTIFAI_API_KEY ?? ""
const skip = process.env.COMPACTIFAI_SMOKE === "1" ? false : "set COMPACTIFAI_SMOKE=1 to call the live API"

const catalog = readProviderCatalog()
const provider = z.object({
  id: z.string(), name: z.string(), npm: z.string(), env: z.array(z.string()), api: z.string(),
  models: z.record(z.string(), z.object({
    name: z.string(),
    reasoning_options: z.array(z.object({ type: z.string(), values: z.array(z.string()).optional() })).default([]),
    cost: z.object({ input: z.number(), output: z.number(), cache_read: z.number() }),
  }).passthrough()),
}).parse(catalog.compactifai)

const completionSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1),
  usage: z.object({
    prompt_tokens: z.number(),
    completion_tokens: z.number(),
    prompt_tokens_details: z.object({ cached_tokens: z.number().nullish() }).nullish(),
    completion_tokens_details: z.object({ reasoning_tokens: z.number().nullish() }).nullish(),
  }),
})

function gateway(modelId: string) {
  const sent: unknown[] = []
  const logs: GatewayRequestLogRow[] = []
  const model = provider.models[modelId]
  assert.ok(model)
  const now = new Date()
  const organizationId = createDenTypeId("organization")
  const providerId = createDenTypeId("inferenceProvider")
  const groupId = createDenTypeId("gatewayModelGroup")
  const setId = createDenTypeId("gatewayCredentialSet")
  const row: GatewayAccessRow = {
    grant: { id: createDenTypeId("inferenceProviderAccess"), gateway_provider_id: providerId, model_group_id: groupId, credential_set_id: setId, audience_key: "organization", org_membership_id: null, team_id: null, created_at: now },
    group: { id: groupId, gateway_provider_id: providerId, name: "Default", description: null, status: "active", created_at: now, updated_at: now },
    credentialSet: { id: setId, gateway_provider_id: providerId, created_by_org_membership_id: null, name: "Organization key", credential_mode: "org", oauth_client_id: null, oauth_client_secret: null, oauth_tenant_id: null, aws_sso: null, status: "active", created_at: now, updated_at: now },
    model: { id: createDenTypeId("inferenceProviderModel"), gateway_provider_id: providerId, model_id: modelId, name: model.name, created_at: now, model_config: model },
  }
  const saved: GatewayProvider = {
    id: providerId, organization_id: organizationId, provider_id: provider.id, settings: {}, status: "active",
    provider_config: { id: provider.id, name: provider.name, npm: provider.npm, env: provider.env, api: provider.api },
  }
  const credential: GatewayCredential = { id: createDenTypeId("inferenceProviderCredential"), kind: "api_key", secret: apiKey, expires_at: null, status: "active" }
  const api = new Hono<{ Variables: InferenceAuthVariables & OrganizationVariables }>()
  api.use("*", async (c, next) => {
    c.set("inference", { kind: "gateway", organizationId, orgMembershipId: createDenTypeId("member"), keySource: "member", gatewayKeyId: createDenTypeId("gatewayKey") })
    c.set("openworkRequestId", "owr_smoke")
    c.set("organization", { id: organizationId, metadata: null })
    await next()
  })
  registerGatewayRoutes(api, {
    fetch: async (input, init) => {
      const request = new Request(input, init)
      sent.push(await request.clone().json())
      return fetch(request)
    },
    insertRequestLog: async (log) => { logs.push(log) },
    updateRequestLog: async (log) => { logs.push(log); return true },
    reporter: { request: () => {}, handledError: () => {} },
    checkUsage: async () => null,
    loadGatewayProvider: async () => saved,
    loadGatewayAccess: async () => [row],
    loadProviderCredential: async () => credential,
    catalog: createProviderCatalog(catalog),
    now: () => new Date(),
  })
  const send = (effort: string) => api.request(`${gatewayPathPrefix}/${providerId}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: modelId, max_tokens: 4000, reasoning_effort: effort, messages: [{ role: "user", content: "What is 17*23? Reply with only the number." }] }),
  })
  return { sent, logs, send, cost: model.cost }
}

async function settledCost(logs: GatewayRequestLogRow[]) {
  const settled = () => logs.find((log) => log.status !== undefined && log.status !== null)
  for (let attempt = 0; attempt < 50 && !settled(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10))
  return settled()?.cost_micro_usd
}

test("CompactifAI models answer at every advertised reasoning effort", { skip, concurrency: 4, timeout: 120_000 }, async (t) => {
  assert.ok(apiKey, "COMPACTIFAI_API_KEY is required")
  const cases = Object.entries(provider.models).flatMap(([modelId, model]) =>
    model.reasoning_options.flatMap((option) => option.type === "effort" ? option.values ?? [] : []).map((effort) => ({ modelId, effort })))
  await Promise.all(cases.map(({ modelId, effort }) => t.test(`${modelId} ${effort}`, async (t) => {
    const { sent, logs, send, cost } = gateway(modelId)
    const response = await send(effort)
    const text = await response.text()
    assert.equal(response.status, 200, text.slice(0, 500))
    assert.equal(z.object({ reasoning_effort: z.string() }).parse(sent[0]).reasoning_effort, effort)
    const { choices, usage } = completionSchema.parse(JSON.parse(text))
    assert.match(choices[0]?.message.content ?? "", /391/)
    const reasoning = usage.completion_tokens_details?.reasoning_tokens ?? 0
    t.diagnostic(`${modelId} ${effort}: ${usage.completion_tokens} output tokens, ${reasoning} reasoning`)
    if (effort === "none") assert.equal(reasoning, 0, "effort none must turn reasoning off")
    const cached = usage.prompt_tokens_details?.cached_tokens ?? 0
    assert.equal(await settledCost(logs), Math.round((usage.prompt_tokens - cached) * cost.input + cached * cost.cache_read + usage.completion_tokens * cost.output))
  })))
})
