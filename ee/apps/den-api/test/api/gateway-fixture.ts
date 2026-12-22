import assert from "node:assert/strict"
import { field, list, summary, text, type bootDen, type Member } from "./harness.js"

export const GATEWAY_FIXTURE_BASE_URL = "http://127.0.0.1:8791"

export const gatewayFixtureEnv = {
  GATEWAY_ENABLED: "true",
  GATEWAY_PROXY_BASE_URL: GATEWAY_FIXTURE_BASE_URL,
  GATEWAY_PUBLIC_BASE_URL: GATEWAY_FIXTURE_BASE_URL,
}

export function stubPublicModelCatalog(extraOpenAiModels: Record<string, Record<string, unknown>> = {}): () => void {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url !== "https://models.openworklabs.com/api.json") return realFetch(input, init)
    return Response.json({
      openai: { id: "openai", name: "Fixture OpenAI", npm: "@ai-sdk/openai", env: ["OPENAI_API_KEY"], api: "https://api.openai.com/v1", models: {
        "gpt-6-luna": { id: "gpt-6-luna", name: "Fixture Luna", limit: { context: 100000, output: 1000 } },
        "gpt-fixture-other": { id: "gpt-fixture-other", name: "Fixture Other", limit: { context: 100000, output: 1000 } },
        ...extraOpenAiModels,
      } },
    })
  }
  return () => { globalThis.fetch = realFetch }
}

type Den = Awaited<ReturnType<typeof bootDen>>
let providers = 0

export async function grantGatewayModels(
  den: Den,
  owner: Member,
  orgId: string,
  audience: Member[],
  upstreamModelIds: string[] = ["gpt-6-luna"],
): Promise<Record<string, string>> {
  const call = den.as(owner, orgId)
  const created = await call("POST", "/v1/inference-providers", { name: `Fixture OpenAI ${++providers}`, providerId: "openai", modelIds: upstreamModelIds })
  assert.equal(created.status, 201, summary(created))
  const providerId = text(field(created.body, "inferenceProvider", "id"), "provider id")
  const group = await call("POST", `/v1/inference-providers/${providerId}/model-groups`, { name: "Assigned models", modelIds: upstreamModelIds })
  assert.equal(group.status, 201, summary(group))
  const modelGroupId = text(field(group.body, "modelGroup", "id"), "model group id")
  const credential = await call("POST", `/v1/inference-providers/${providerId}/credential-sets`, {
    name: "Fixture credential", credentialMode: "org", credential: { kind: "api_key", secret: "fixture-openai-private-key" },
  })
  assert.equal(credential.status, 201, summary(credential))
  const credentialSetId = text(field(credential.body, "credentialSet", "id"), "credential set id")
  for (const person of audience) {
    const grant = await call("POST", `/v1/inference-providers/${providerId}/access-grants`, {
      modelGroupId, credentialSetId, audience: { type: "member", memberId: person.memberId },
    })
    assert.equal(grant.status, 201, summary(grant))
  }
  const viewer = audience[0]
  assert.ok(viewer, "grant to at least one member")
  const usable = await den.as(viewer, orgId)("GET", "/v1/inference-providers?scope=usable")
  assert.equal(usable.status, 200, summary(usable))
  const provider = list(field(usable.body, "inferenceProviders")).find((entry) => entry.id === providerId)
  const aliases: Record<string, string> = {}
  for (const upstream of upstreamModelIds) {
    const model = list(provider?.models).find((entry) => entry.upstreamModelId === upstream)
    aliases[upstream] = text(model?.id, `Gateway alias for ${upstream}`)
  }
  return aliases
}

export async function memberGatewayKey(orgId: string, member: Member): Promise<string> {
  const [{ ensureMemberGatewayKey }, { normalizeDenTypeId }] = await Promise.all([
    import("../../src/gateway-keys.js"), import("@openwork-ee/utils/typeid"),
  ])
  return ensureMemberGatewayKey({ organizationId: normalizeDenTypeId("organization", orgId), memberId: normalizeDenTypeId("member", member.memberId) })
}
