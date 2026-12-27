import assert from "node:assert/strict"
import { test } from "node:test"
import { createProviderCatalog } from "@openwork-ee/gateway-catalog"
import { createMemoryReasoningStore, type JsonObject } from "@openwork-ee/gateway-protocols"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { createGatewayTranslatorRegistry, handleAutoRequest, type AutoTarget, type ResolveGatewayTranslator } from "../src/auto-router/handler.js"

const providerId = createDenTypeId("inferenceProvider")
const user = { role: "user", content: "Explain the result." }
const assistant = { role: "assistant", content: "The first step is" }
const call = { role: "assistant", content: "Checking.", tool_calls: [{ id: "a", type: "function", function: { name: "read", arguments: "{}" } }] }

function route(messages: JsonObject[], forward: (target: AutoTarget) => Promise<Response>, stream = false, resolveTranslator?: ResolveGatewayTranslator) {
  const groupId = createDenTypeId("gatewayModelGroup")
  const setId = createDenTypeId("gatewayCredentialSet")
  const model = "gemini-4-neon"
  const now = new Date()
  return handleAutoRequest({
    request: new Request("https://example.test/chat/completions", { method: "POST" }),
    body: { messages, stream },
    routerId: "smart",
    identity: {
      kind: "gateway", keySource: "member", gatewayKeyId: createDenTypeId("gatewayKey"),
      organizationId: createDenTypeId("organization"), orgMembershipId: createDenTypeId("member"),
    },
    dependencies: {
      routingConfigured: true,
      resolveTranslator,
      catalog: createProviderCatalog({ "google-vertex": { id: "google-vertex", name: "Vertex", npm: "@ai-sdk/google-vertex", env: [] } }),
      loadConfig: async () => ({ id: "smart", name: "Smart", models: [{ id: "one", providerId, modelId: model, tasks: ["Writing"] }] }),
      loadMemberGatewayAccess: async () => [{
        provider: { id: providerId, provider_id: "google-vertex", name: "Vertex", litellmKeySource: null },
        grant: { id: createDenTypeId("inferenceProviderAccess"), gateway_provider_id: providerId, model_group_id: groupId, credential_set_id: setId, audience_key: "organization", org_membership_id: null, team_id: null, created_at: now },
        group: { id: groupId, gateway_provider_id: providerId, name: "Models", description: null, profile: null, status: "active", created_at: now, updated_at: now },
        credentialSet: { id: setId, gateway_provider_id: providerId, created_by_org_membership_id: null, name: "Vertex", credential_mode: "org", oauth_client_id: null, oauth_client_secret: null, oauth_tenant_id: null, aws_sso: null, status: "active", created_at: now, updated_at: now },
        model: { id: createDenTypeId("inferenceProviderModel"), gateway_provider_id: providerId, model_id: model, name: model, created_at: now, model_config: { id: model, name: model, reasoning_options: [{ type: "effort", values: ["medium"] }] } },
      }],
      askJev: async () => ({ tasks: new Map(), thinking: 0.6, model: null }),
      reasoningStore: createMemoryReasoningStore(),
      forward,
    },
  })
}

test("Smart uses the saved Vertex provider's translator and keeps its authorized alias and continuation", async () => {
  const resolveTranslator = createGatewayTranslatorRegistry([{
    version: 1,
    inferenceProviderId: providerId,
    family: "google_vertex",
    extend: (original) => ({
      ...original,
      toUpstream(input) {
        return original.toUpstream({ ...input, body: { ...input.body, temperature: 0.35 } })
      },
    }),
  }])
  const response = await route([user, assistant], async (target) => {
    assert.equal(target.inferenceProviderId, providerId)
    assert.equal(target.protocol, "google_generate_content")
    assert.match(target.model, /^gwm_/)
    assert.equal(target.rest, `models/${target.model}:generateContent`)
    const { generationConfig, contents } = await target.request.json()
    assert.equal(generationConfig.temperature, 0.35)
    assert.match(contents.at(-1).parts[0].text, /continue/i)
    return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "done" }] } }] })
  }, false, resolveTranslator)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).choices[0].message.content, "done")
})

for (const stream of [false, true]) {
  test(`Smart keeps partial assistant text and ends Vertex requests with a continuation (stream=${stream})`, async () => {
    const messages = [user, assistant]
    const response = await route(messages, async ({ request, rest }) => {
      assert.ok(rest.endsWith(stream ? ":streamGenerateContent" : ":generateContent"))
      const { contents, generationConfig } = await request.json()
      assert.equal(generationConfig.thinkingConfig.thinkingLevel, "medium")
      assert.deepEqual(contents.slice(0, 2), [
        { role: "user", parts: [{ text: user.content }] },
        { role: "model", parts: [{ text: assistant.content }] },
      ])
      assert.equal(contents.length, 3)
      assert.equal(contents[2].role, "user")
      assert.match(contents[2].parts[0].text, /continue/i)
      return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "done" }] } }] })
    }, stream)
    assert.equal(response.status, 200)
    await response.text()
    assert.deepEqual(messages, [user, assistant])
  })
}

test("Smart leaves normal follow-ups and completed tool turns intact", async () => {
  for (const [previous, next, expected] of [
    [assistant, user, { text: user.content }],
    [call, { role: "tool", tool_call_id: "a", content: "42" }, { functionResponse: { name: "read", response: { content: "42" } } }],
  ] as const) {
    const response = await route([user, previous, next], async ({ request }) => {
      const { contents } = await request.json()
      assert.equal(contents.length, 3)
      assert.deepEqual(contents[2], { role: "user", parts: [expected] })
      return Response.json({ candidates: [] })
    })
    assert.equal(response.status, 200)
  }
})

test("Smart stops incomplete tool calls and missing input before sending anything to Vertex", async () => {
  for (const [messages, code] of [
    [[user, call], "missing_tool_result"],
    [[assistant], "missing_user_content"],
    [[user, assistant, { role: "system", content: "Be brief." }], "missing_user_content"],
    [[user, assistant, { role: "user", content: [{ type: "text", text: " " }] }], "missing_user_content"],
    [[user, assistant, { role: "user", content: "" }], "missing_user_content"],
    [[user, assistant, { role: "user", content: [{ type: "input_audio" }] }], "missing_user_content"],
  ] as const) {
    const response = await route([...messages], async () => assert.fail("unexpected upstream request"))
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error.code, code)
  }
})
