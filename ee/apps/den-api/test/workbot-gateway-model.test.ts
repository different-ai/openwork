import assert from "node:assert/strict"
import { test } from "node:test"
import { createGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { CloudAgentGatewayAccessError, createCloudAgentGatewayModelService, type CloudAgentGatewaySummary } from "../src/workbot/gateway-model.js"

const actor = { organizationId: "fixture-organization", userId: "fixture-user" }
const group = createDenTypeId("gatewayModelGroup")
const model = createDenTypeId("inferenceProviderModel")
const sets = Array.from({ length: 3 }, () => createDenTypeId("gatewayCredentialSet"))
const aliases = sets.map(credentialSetId => createGatewayModelAlias({ modelGroupId: group, credentialSetId, gatewayProviderModelId: model }))

function summary(ids: string[], providerId = "litellm"): CloudAgentGatewaySummary {
  return {
    id: createDenTypeId("gatewayProvider"), providerId, status: "active",
    providerConfig: { npm: "@ai-sdk/openai-compatible" },
    models: ids.map(id => ({ id, name: "Shared alias", config: {}, upstreamModelId: "shared-alias", modelGroupId: group, modelGroupName: "Shared models", credentialSetId: sets[0], credentialSetName: "Member key" })),
  }
}

function fixture(ids: string[], enabled = true, providerId = "litellm") {
  let keyCalls = 0
  const service = createCloudAgentGatewayModelService({
    snapshot: async () => ({ memberId: "fixture-member", gatewayBaseUrl: "https://gateway.example.com", summaries: [summary(ids, providerId)], memberModelAliases: enabled }),
    memberKey: async () => { keyCalls += 1; return "fixture-member-gateway-key" },
    missingModelReason: async () => "gateway_member_access_missing",
  })
  return { service, keyCalls: () => keyCalls }
}

test("one configured LiteLLM model works for three team-specific keys", async () => {
  for (const alias of aliases) {
    const { service } = fixture([alias])
    const access = await service.access(actor, aliases[0])
    assert.equal(access.apiKey, "fixture-member-gateway-key")
    assert.equal(access.model ?? aliases[0], alias)
    assert.equal(access.protocol, "openai")
  }
})

test("disabled rollout retains exact credential-set access checks", async () => {
  const { service, keyCalls } = fixture([aliases[1]], false)
  await assert.rejects(service.access(actor, aliases[0]), error => error instanceof CloudAgentGatewayAccessError && error.reason === "gateway_member_access_missing")
  assert.equal(keyCalls(), 0)
})

test("never substitutes a different group, model, provider or ambiguous team key", async () => {
  const differentGroup = createGatewayModelAlias({ modelGroupId: createDenTypeId("gatewayModelGroup"), credentialSetId: sets[1], gatewayProviderModelId: model })
  const differentModel = createGatewayModelAlias({ modelGroupId: group, credentialSetId: sets[1], gatewayProviderModelId: createDenTypeId("inferenceProviderModel") })
  for (const { ids, providerId } of [
    { ids: [differentGroup], providerId: "litellm" },
    { ids: [differentModel], providerId: "litellm" },
    { ids: [aliases[1]], providerId: "openai" },
    { ids: [aliases[1], aliases[2]], providerId: "litellm" },
    { ids: [], providerId: "litellm" },
  ]) {
    const { service, keyCalls } = fixture(ids, true, providerId)
    await assert.rejects(service.access(actor, aliases[0]), CloudAgentGatewayAccessError)
    assert.equal(keyCalls(), 0)
  }
})

test("exact selection wins when a member has several team keys", async () => {
  const { service } = fixture(aliases)
  assert.equal((await service.access(actor, aliases[0])).model, undefined)
})
