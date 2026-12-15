import assert from "node:assert/strict"
import { test } from "node:test"
import { createGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { createCloudChatCatalog } from "../src/remote-sessions/cloud-catalog.js"
import { createCloudAgentGatewayModelService, type CloudAgentGatewaySummary } from "../src/workbot/gateway-model.js"

const actor = { organizationId: "fixture-organization", userId: "fixture-user" }
const group = createDenTypeId("gatewayModelGroup")
const model = createDenTypeId("inferenceProviderModel")

function fixtureModel(name: string, modelGroupId = group, gatewayProviderModelId = model) {
  const credentialSetId = createDenTypeId("gatewayCredentialSet")
  return {
    id: createGatewayModelAlias({ modelGroupId, gatewayProviderModelId, credentialSetId }),
    name, modelGroupId, credentialSetId, config: {}, upstreamModelId: "fixture-upstream",
    modelGroupName: "Fixture models", credentialSetName: "Fixture credentials",
  }
}

function provider(providerId: string, npm: string, models: CloudAgentGatewaySummary["models"]): CloudAgentGatewaySummary {
  return { id: createDenTypeId("gatewayProvider"), providerId, status: "active", providerConfig: { npm }, models }
}

function fixture(configured: string, summaries: CloudAgentGatewaySummary[]) {
  const reads: { scope: typeof actor; readOnly: boolean }[] = []
  const service = createCloudAgentGatewayModelService({
    snapshot: async (scope, options) => {
      reads.push({ scope, readOnly: Boolean(options?.readOnly) })
      return { memberId: "fixture-member", gatewayBaseUrl: "https://gateway.example.com", summaries }
    },
    memberKey: async () => { assert.fail("Catalog reads must not issue model keys") },
  })
  const catalog = createCloudChatCatalog({ configuredModelId: () => configured, gatewayModels: service.catalogModels })
  return { reads, service, catalog }
}

test("local model fixtures keep one model without reading gateway state", async () => {
  const { reads, catalog } = fixture(" local-test ", [])
  assert.deepEqual(await catalog(actor), {
    modelId: "local-test", models: [{ id: "local-test", name: "local-test", protocol: "openai" }],
  })
  assert.deepEqual(reads, [])
})

test("managed catalog lists only usable member aliases and keeps protocol metadata off Workbot's catalog", async () => {
  const configured = fixtureModel("Completions")
  const memberDefault = fixtureModel("Completions")
  const anthropic = fixtureModel("Anthropic", createDenTypeId("gatewayModelGroup"))
  const responses = fixtureModel("Responses", createDenTypeId("gatewayModelGroup"))
  const pending = fixtureModel("Needs authentication")
  const completions = provider("litellm", "@ai-sdk/openai-compatible", [memberDefault])
  const { reads, service, catalog } = fixture(configured.id, [
    { ...completions, authorizationRequests: [{ credentialSetId: pending.credentialSetId, name: pending.name, authUrl: "https://gateway.example.com/connect", models: [pending] }] },
    provider("anthropic", "@ai-sdk/anthropic", [anthropic]),
    provider("openai", "@ai-sdk/openai", [responses]),
    provider("google", "@ai-sdk/google", [fixtureModel("Unsupported protocol")]),
    { ...provider("disabled", "@ai-sdk/openai", [fixtureModel("Disabled provider")]), status: "disabled" },
  ])
  const models = [
    { id: anthropic.id, name: anthropic.name, provider: "anthropic", protocol: "anthropic" },
    { id: memberDefault.id, name: memberDefault.name, provider: "litellm", protocol: "openai" },
    { id: responses.id, name: responses.name, provider: "openai", protocol: "openai-responses" },
  ]
  assert.deepEqual(await catalog(actor), { modelId: memberDefault.id, models })
  assert.deepEqual(reads, [{ scope: actor, readOnly: true }])
  assert.deepEqual((await service.catalog(actor)).models, models.map(({ protocol: _protocol, ...model }) => model))
  assert.deepEqual(reads[1], { scope: actor, readOnly: false })
})

test("the exact configured alias wins over alternative member credential sets", async () => {
  const configured = fixtureModel("Configured model")
  const { catalog } = fixture(configured.id, [provider("litellm", "@ai-sdk/openai-compatible", [fixtureModel("Another set"), configured])])
  assert.equal((await catalog(actor)).modelId, configured.id)
})

test("missing or ambiguous defaults do not silently select another model or credential set", async () => {
  const configured = fixtureModel("Configured model")
  for (const models of [
    [],
    [fixtureModel("Different group", createDenTypeId("gatewayModelGroup"))],
    [fixtureModel("Different model", group, createDenTypeId("inferenceProviderModel"))],
    [fixtureModel("First member set"), fixtureModel("Second member set")],
  ]) {
    const { catalog } = fixture(configured.id, [provider("litellm", "@ai-sdk/openai-compatible", models)])
    await assert.rejects(catalog(actor), /cloud_model_unavailable/)
  }
  for (const configuredId of ["  ", "gwm_invalid", "https://gateway.example.com/model"]) {
    const { catalog, reads } = fixture(configuredId, [])
    await assert.rejects(catalog(actor), /cloud_model_not_configured/)
    assert.deepEqual(reads, [])
  }
})
