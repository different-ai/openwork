import assert from "node:assert/strict"
import { test } from "node:test"
import { createGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { preferenceCandidates, resolveChoices } from "../src/model-preferences/catalog.js"
import type { GatewayPreferenceProvider } from "../src/workbot/gateway-model.js"

const first = createDenTypeId("inferenceProvider")
const second = createDenTypeId("inferenceProvider")
const member = {
  organizationId: createDenTypeId("organization"), memberId: createDenTypeId("member"), userId: createDenTypeId("user"),
  email: "member@example.test", teams: [],
}

function usable(upstreamModelId: string, modelGroupId = createDenTypeId("gatewayModelGroup"), gatewayProviderModelId = createDenTypeId("inferenceProviderModel")) {
  const credentialSetId = createDenTypeId("gatewayCredentialSet")
  return {
    id: createGatewayModelAlias({ modelGroupId, credentialSetId, gatewayProviderModelId }),
    config: {}, name: upstreamModelId, upstreamModelId, modelGroupId, credentialSetId,
    modelGroupName: "Member group", credentialSetName: "Member credentials",
  }
}

function catalogProvider(
  id: string,
  npm: string,
  models: GatewayPreferenceProvider["summary"]["models"],
  unavailable: GatewayPreferenceProvider["unavailable"] = new Map(),
): GatewayPreferenceProvider {
  return { summary: { id, providerId: "fixture", status: "active", providerConfig: { npm }, models }, unavailable }
}

test("resolves exact and qualified Gateway IDs in order, including upstream IDs containing slashes", async () => {
  const choices = [
    { providerId: first, modelId: "studio/large" },
    { providerId: second, modelId: "studio/large" },
    { providerId: second, modelId: "studio/small" },
  ]
  const read = async (organizationId: string) => {
    assert.equal(organizationId, member.organizationId)
    return choices
  }
  assert.deepEqual(await resolveChoices(member.organizationId, ["studio/small", `${first}/studio/large`], read), [choices[2], choices[0]])
  await assert.rejects(resolveChoices(member.organizationId, ["studio/large"], read), { message: "ambiguous_model" })
  await assert.rejects(resolveChoices(member.organizationId, ["small"], read), { message: "unknown_model" })
  await assert.rejects(resolveChoices(member.organizationId, [`${first}/studio/small`], read), { message: "unknown_model" })
  await assert.rejects(resolveChoices(member.organizationId, [usable("studio/small").id], read), { message: "unknown_model" })
})

test("does not confuse a catalog read failure with an unknown model; reset does not read the catalog", async () => {
  let reads = 0
  const read = async () => { reads += 1; throw new Error("fixture_read_failed") }
  assert.deepEqual(await resolveChoices(member.organizationId, [], read), [])
  assert.equal(reads, 0)
  await assert.rejects(resolveChoices(member.organizationId, ["studio/small"], read), { message: "model_source_unavailable" })
  assert.equal(reads, 1)
})

test("returns only ordered aliases for this member and provider, keeping grant and credential misses distinct", async () => {
  const sam = usable("studio/small")
  const anotherMember = usable("studio/small", sam.modelGroupId)
  const otherProvider = usable("studio/small")
  const modelRowInFirstProvider = createDenTypeId("inferenceProviderModel")
  const authRequest = usable("sign-in", sam.modelGroupId, modelRowInFirstProvider)
  const firstProvider = (ready: typeof sam) => {
    const provider = catalogProvider(first, "@ai-sdk/openai", [ready], new Map([
      ["ungiven", "gateway_member_access_missing"],
      ["sign-in", "gateway_authentication_required"],
      ["org-key", "gateway_credentials_unavailable"],
    ]))
    provider.summary.authorizationRequests = [{ name: "Sign in", credentialSetId: authRequest.credentialSetId, authUrl: "https://example.test/sign-in", models: [authRequest] }]
    return provider
  }
  const models = ["ungiven", "sign-in", "org-key", "studio/small", "removed"].map((modelId) => ({ providerId: first, modelId }))
  const altMember = { ...member, memberId: createDenTypeId("member"), userId: createDenTypeId("user") }

  for (const [target, ready] of [[member, sam], [altMember, anotherMember]] as const) {
    const result = await preferenceCandidates(target, "workbot", models, async (actor, requested) => {
      assert.deepEqual(actor, { organizationId: target.organizationId, userId: target.userId, memberId: target.memberId })
      assert.deepEqual(requested, models)
      return [catalogProvider(second, "@ai-sdk/openai", [otherProvider]), firstProvider(ready)]
    })
    assert.deepEqual(result, [
      { ...models[0], alias: null, reason: "gateway_member_access_missing" },
      { ...models[1], alias: null, reason: "gateway_authentication_required" },
      { ...models[2], alias: null, reason: "gateway_credentials_unavailable" },
      { ...models[3], alias: ready.id },
      { ...models[4], alias: null, reason: "gateway_model_unavailable" },
    ])
  }
})

test("desktop can select its usable Google alias while all headless experiences skip that protocol", async () => {
  const gemini = usable("gemini")
  const models = [{ providerId: second, modelId: gemini.upstreamModelId }]
  const read = async () => [catalogProvider(second, "@ai-sdk/google", [gemini])]
  assert.deepEqual(await preferenceCandidates(member, "desktop", models, read), [{ ...models[0], alias: gemini.id }])
  for (const experience of ["workbot", "slack", "agent-chat", "routine"] as const) {
    assert.deepEqual(await preferenceCandidates(member, experience, models, read), [{ ...models[0], alias: null, reason: "gateway_protocol_unsupported" }])
  }
  await assert.rejects(preferenceCandidates(member, "desktop", models, async () => { throw new Error("fixture_read_failed") }), { message: "fixture_read_failed" })
})
