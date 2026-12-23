import assert from "node:assert/strict"
import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { test } from "node:test"
import { Hono } from "hono"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { createGatewayModelAlias, createProviderCatalog } from "@openwork-ee/gateway-catalog"
import { OPENAI_CYBER_PROGRAM, type GatewayModelProfile } from "@openwork/types/den/gateway"
import type { InferenceAuthVariables } from "../src/middleware/inference-auth.js"
import type { OrganizationVariables } from "../src/middleware/org-context.js"
import type { GatewayAccessRow } from "../src/provider-access.js"
import { MODEL_PROGRAM_PROOF } from "../src/model-program.js"

process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const { registerGatewayRoutes, gatewayPathPrefix } = await import("../src/gateway.js")
const organizationId = createDenTypeId("organization")
const orgMembershipId = createDenTypeId("member")
const providerId = createDenTypeId("inferenceProvider")
const setId = createDenTypeId("gatewayCredentialSet")
const credentialId = createDenTypeId("inferenceProviderCredential")
const modelId = createDenTypeId("inferenceProviderModel")
const now = new Date()
const model = "gpt-6.3-astra"
const issuer = generateKeyPairSync("ed25519")

function row(options?: GatewayModelProfile["options"]): GatewayAccessRow {
  const id = createDenTypeId("gatewayModelGroup")
  return {
    group: { id, gateway_provider_id: providerId, name: options ? "Tuned" : "Base", profile: options ? { model, options } : null, description: null, status: "active", created_at: now, updated_at: now },
    grant: { id: createDenTypeId("inferenceProviderAccess"), gateway_provider_id: providerId, model_group_id: id, credential_set_id: setId, audience_key: `member:${orgMembershipId}`, org_membership_id: orgMembershipId, team_id: null, created_at: now },
    credentialSet: { id: setId, gateway_provider_id: providerId, created_by_org_membership_id: null, name: "Shared", credential_mode: "org", oauth_client_id: null, oauth_client_secret: null, oauth_tenant_id: null, aws_sso: null, status: "active", created_at: now, updated_at: now },
    model: { id: modelId, gateway_provider_id: providerId, model_id: model, name: "Astra", created_at: now, model_config: { id: model, name: "Astra", reasoning: true } },
  }
}

function alias(entry: GatewayAccessRow) {
  return createGatewayModelAlias({ modelGroupId: entry.group.id, credentialSetId: setId, gatewayProviderModelId: modelId })
}

function gateway(rows: GatewayAccessRow[], programGrants: string[] = [], latest = rows) {
  const sent: unknown[] = []
  const api = new Hono<{ Variables: InferenceAuthVariables & OrganizationVariables }>()
  api.use("*", async (c, next) => {
    c.set("inference", { kind: "gateway", organizationId, orgMembershipId, keySource: "member", gatewayKeyId: createDenTypeId("gatewayKey") })
    c.set("organization", { id: organizationId, metadata: null })
    c.set("openworkRequestId", "owr_profiles")
    await next()
  })
  registerGatewayRoutes(api, {
    fetch: async (url, init) => {
      const request = new Request(url, init)
      assert.equal(request.headers.has(MODEL_PROGRAM_PROOF), false)
      sent.push(await request.json())
      return Response.json({ id: "resp_fixture", object: "response", output: [], usage: { input_tokens: 1, output_tokens: 1 } })
    },
    reporter: { request: () => {}, handledError: () => {} },
    checkUsage: async () => null,
    insertRequestLog: async () => {},
    updateRequestLog: async () => true,
    loadGatewayProvider: async () => ({
      id: providerId, organization_id: organizationId, provider_id: "openai", status: "active",
      provider_config: { id: "openai", name: "Fixture", npm: "@ai-sdk/openai", env: [] }, settings: {},
    }),
    loadGatewayAccess: async (_, consistency) => consistency === "primary" ? latest : rows,
    loadProviderCredential: async () => ({ id: credentialId, kind: "api_key", secret: "fixture-key", status: "active", expires_at: null }),
    catalog: createProviderCatalog({ openai: { npm: "@ai-sdk/openai", env: [] } }),
    modelProgramGrants: new Set(programGrants),
    modelProgramPublicKey: issuer.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  })
  const post = (id: string, options = {}, endpoint = "responses", headers = {}) => api.request(`${gatewayPathPrefix}/${providerId}/${endpoint}`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ model: id, input: "Hello", ...options }),
  })
  return { post, sent }
}

test("only the explicitly selected profile overrides options on the Responses wire request", async () => {
  const profile = row({ service_tier: "priority", reasoning: { effort: "high" }, max_output_tokens: 512 })
  const ordinary = row()
  const { post, sent } = gateway([profile, ordinary])
  const client = { service_tier: "flex", reasoning: { effort: "low", summary: "auto" }, max_output_tokens: 1024 }
  assert.equal((await post(alias(profile), client)).status, 200)
  assert.equal((await post(model, client)).status, 200)
  assert.equal((await post(alias(ordinary), client)).status, 200)
  assert.deepEqual(sent, [
    { model, input: "Hello", service_tier: "priority", reasoning: { effort: "high", summary: "auto" }, max_output_tokens: 512 },
    { model, input: "Hello", ...client }, { model, input: "Hello", ...client },
  ])
})

test("a grant cannot substitute for an access program entitlement, nor can a caller inject one", async () => {
  const program = { access_programs: { cyber: OPENAI_CYBER_PROGRAM.id } }
  const profile = row(program)
  const ordinary = row()
  const denied = gateway([profile, ordinary])
  assert.equal((await denied.post(alias(profile))).status, 403)
  assert.equal((await denied.post(model, program)).status, 403)
  assert.equal((await denied.post(alias(ordinary), program)).status, 403)
  assert.equal((await denied.post(alias(profile), {}, "chat/completions")).status, 403)
  assert.deepEqual(denied.sent, [])
  const scope = `${program.access_programs.cyber}:${organizationId}:${setId}:${orgMembershipId}`
  const proof = (country = "US", repositoryId = "1234", timestamp = Date.now(), signer = issuer, boundScope = scope) => {
    const digest = createHash("sha256").update(JSON.stringify({ model: alias(profile), input: "Hello" })).digest("hex")
    const message = `openwork-model-program-v1\n${boundScope}:${country}:${repositoryId}\n${timestamp}\n${digest}`
    const signature = sign(null, new TextEncoder().encode(message), signer.privateKey).toString("base64url")
    return { [MODEL_PROGRAM_PROOF]: Buffer.from(JSON.stringify({ timestamp, country, repositoryId, signature })).toString("base64url") }
  }
  const allowed = gateway([profile], [`${scope}:US:1234`, `${scope}:CA:1234`])
  assert.equal((await allowed.post(model)).status, 403)
  assert.equal((await allowed.post(alias(ordinary))).status, 403)
  for (const headers of [
    {}, { "cf-ipcountry": "US", "x-repository-id": "1234" }, { [MODEL_PROGRAM_PROOF]: "invalid" },
    proof("CA"), proof("US", "6789"), proof("US", "1234", Date.now() - 60_000), proof("US", "1234", Date.now() + 60_000),
    proof("US", "1234", Date.now(), generateKeyPairSync("ed25519")),
    proof("US", "1234", Date.now(), issuer, scope.replace(orgMembershipId, createDenTypeId("member"))),
  ]) {
    assert.equal((await allowed.post(alias(profile), {}, "responses", headers)).status, 403)
  }
  assert.equal((await allowed.post(alias(profile), { input: "Different" }, "responses", proof())).status, 403)
  assert.equal((await denied.post(alias(profile), {}, "responses", proof())).status, 403)
  assert.deepEqual(allowed.sent, [])
  assert.equal((await allowed.post(alias(profile), {}, "responses", proof())).status, 200)
  assert.deepEqual(allowed.sent, [{ model, input: "Hello", ...program }])
})

test("a profile edit or revocation before dispatch stops the request", async () => {
  const profile = row({ service_tier: "priority" })
  const edited = structuredClone(profile)
  edited.group.profile = { model, options: { service_tier: "flex" } }
  for (const latest of [[], [edited]]) {
    const { post, sent } = gateway([profile], [], latest)
    assert.equal((await post(alias(profile))).status, 403)
    assert.deepEqual(sent, [])
  }
})
