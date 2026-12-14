import assert from "node:assert/strict"
import { generateKeyPairSync } from "node:crypto"
import { test } from "node:test"
import { Hono } from "hono"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { createProviderCatalog } from "@openwork-ee/gateway-catalog"
import { createGcpServiceAccountTokenMinter } from "@openwork-ee/gateway-upstreams"
import { gatewayAccountingUnavailableResponse } from "@openwork/types/den/gateway-usage-limits"
import type { GatewayAccessRow } from "../src/provider-access.js"
import type { GatewayCredential } from "../src/provider-credentials.js"
import type { InferenceAuthVariables } from "../src/middleware/inference-auth.js"
import type { OrganizationVariables } from "../src/middleware/org-context.js"

process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const { registerGatewayRoutes, gatewayPathPrefix } = await import("../src/gateway.js")
const { isGatewayUsageAccountable } = await import("../src/usage-limits.js")
const priced = { getModelPrice: () => ({ input: 1, output: 1, cacheRead: null, cacheWrite: null, reasoning: null }) }
const full = "https://www.googleapis.com/auth/cloud-platform"
const narrow = "https://www.googleapis.com/auth/aiplatform"
const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" })
const account = { type: "service_account", client_email: "inference@sample.iam.gserviceaccount.com", private_key: privateKey, token_uri: "https://oauth2.googleapis.com/token" }
const now = new Date()
const model = "gemini-example"

for (const mode of ["org", "member"] as const) {
  test(`Gemini ${mode} credentials keep generation and token counting until the provider or its organization chooses the Vertex AI scope`, async () => {
    const organizationId = createDenTypeId("organization")
    const orgMembershipId = createDenTypeId("member")
    const providerId = createDenTypeId("inferenceProvider")
    const groupId = createDenTypeId("gatewayModelGroup")
    const setId = createDenTypeId("gatewayCredentialSet")
    const settings = { project: "sample-project", location: "global" }
    let limited = false
    const config = { id: "google-vertex", name: "Vertex", npm: "@ai-sdk/google-vertex", env: [] }
    const credential: GatewayCredential = { id: createDenTypeId("inferenceProviderCredential"), status: "active",
      kind: mode === "org" ? "gcp_service_account" : "oauth_google", expires_at: mode === "org" ? null : new Date(now.getTime() + 3600_000),
      secret: mode === "org" ? JSON.stringify(account) : JSON.stringify({ accessToken: "compatible", tokenType: "Bearer" }) }
    const row: GatewayAccessRow = {
      grant: { id: createDenTypeId("inferenceProviderAccess"), gateway_provider_id: providerId, model_group_id: groupId, credential_set_id: setId, audience_key: "organization", org_membership_id: null, team_id: null, created_at: now },
      group: { id: groupId, gateway_provider_id: providerId, name: "Models", description: null, status: "active", created_at: now, updated_at: now },
      credentialSet: { id: setId, gateway_provider_id: providerId, created_by_org_membership_id: null, name: "Vertex", credential_mode: mode, oauth_client_id: null, oauth_client_secret: null, oauth_tenant_id: null, aws_sso: null, status: "active", created_at: now, updated_at: now },
      model: { id: createDenTypeId("inferenceProviderModel"), gateway_provider_id: providerId, model_id: model, name: model, created_at: now, model_config: { id: model, name: model } },
    }
    const minted: string[] = []
    const sent: string[] = []
    const mintGcpAccessToken = createGcpServiceAccountTokenMinter({ tokenFetch: async (_url, init) => {
      const jwt = new URLSearchParams(String(init?.body)).get("assertion") ?? ""
      const { scope } = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString())
      minted.push(scope)
      return Response.json({ access_token: scope === full ? "compatible" : "restricted", expires_in: 3600 })
    } })
    const api = new Hono<{ Variables: InferenceAuthVariables & OrganizationVariables }>()
    api.use("*", async (c, next) => {
      c.set("inference", { kind: "gateway", organizationId, orgMembershipId, keySource: "member", gatewayKeyId: createDenTypeId("gatewayKey") })
      c.set("organization", { id: organizationId, metadata: null })
      c.set("openworkRequestId", "owr_vertex_scope")
      await next()
    })
    registerGatewayRoutes(api, {
      catalog: createProviderCatalog({ "google-vertex": config }), mintGcpAccessToken, now: () => now, vertexAiScopeEnabled: async () => limited,
      loadGatewayProvider: async () => ({ id: providerId, organization_id: organizationId, provider_id: config.id, provider_config: config, status: "active", settings }),
      loadGatewayAccess: async () => [row], loadMemberGatewayAccess: async () => [], loadProviderCredential: async () => credential,
      checkUsage: async (input) => isGatewayUsageAccountable(input, priced) ? null : gatewayAccountingUnavailableResponse(), insertRequestLog: async () => {}, updateRequestLog: async () => true,
      reporter: { request: () => {}, handledError: () => {} },
      fetch: async (url, init) => {
        const req = new Request(url, init)
        const operation = new URL(req.url).pathname.split(":").at(-1)
        sent.push(operation + " " + req.headers.get("authorization"))
        return Response.json(operation === "countTokens" ? { totalTokens: 2 } : { candidates: [], usageMetadata: { totalTokenCount: 2 } })
      },
    })
    const send = (operation: string) => api.request(`${gatewayPathPrefix}/${providerId}/models/${model}:${operation}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Hi" }] }] }),
    })
    assert.equal((await send("generateContent")).status, 200)
    assert.equal((await send("countTokens")).status, 200)
    assert.deepEqual(sent, ["generateContent Bearer compatible", "countTokens Bearer compatible"])
    assert.equal((await send("embedContent")).status, 503)
    assert.equal(sent.length, 2)
    limited = true
    if (mode === "member") {
      assert.notEqual((await send("generateContent")).status, 200)
      Object.assign(credential, { scopes: narrow, secret: JSON.stringify({ accessToken: "restricted", tokenType: "Bearer" }) })
    }
    assert.equal((await send("generateContent")).status, 200)
    const counted = await send("countTokens")
    assert.equal(counted.status, 400)
    assert.equal((await counted.json()).error.code, "vertex_scope_unsupported")
    assert.deepEqual(sent.slice(2), ["generateContent Bearer restricted"])
    limited = false
    const restored = await send("countTokens")
    assert.equal(restored.status, mode === "org" ? 200 : 401)
    if (mode === "org") {
      assert.equal(sent.at(-1), "countTokens Bearer compatible")
      assert.deepEqual(minted, [full, narrow])
    }
    Object.assign(settings, { googleScope: "vertex-ai" })
    assert.equal((await send("generateContent")).status, 200)
    assert.equal((await (await send("countTokens")).json()).error.code, "vertex_scope_unsupported")
    limited = true
    Object.assign(settings, { googleScope: "cloud-platform" })
    assert.equal((await send("countTokens")).status, mode === "org" ? 200 : 401)
  })
}
