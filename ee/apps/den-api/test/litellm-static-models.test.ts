import assert from "node:assert/strict"
import { test } from "node:test"
import { pickModelFacts } from "@openwork-ee/gateway-catalog"
import { matchTrueFoundryModel, trueFoundryModelConfig, trueFoundryVirtualModelConfig } from "../src/llm/truefoundry-models.js"
import { liteLlmStaticModels } from "../src/llm/litellm.js"
import type { ModelsDevProvider } from "../src/llm/models-dev.js"

function provider(id: string, models: Array<{ id: string; config: Record<string, unknown> }>): ModelsDevProvider {
  return { id, name: id, npm: null, env: [], doc: null, api: null, config: {}, models: models.map((model) => ({ id: model.id, name: `${id} ${model.id}`, config: { id: model.id, ...model.config } })) }
}

const catalog = [
  provider("openai", [{ id: "gpt-4o-mini", config: { tool_call: true, attachment: true, limit: { context: 128_000, output: 16_384 }, modalities: { input: ["text", "image"], output: ["text"] }, cost: { input: 0.15, output: 0.6 } } }]),
  provider("azure", [{ id: "gpt-4o", config: { tool_call: true, limit: { context: 128_000, output: 16_384 } } }]),
]

test("a typed name the catalog knows takes its limits and capabilities", () => {
  const [model] = liteLlmStaticModels(["gpt-4o-mini"], catalog)
  assert.deepEqual(model, {
    id: "gpt-4o-mini",
    name: "gpt-4o-mini",
    config: { id: "gpt-4o-mini", name: "gpt-4o-mini", tool_call: true, attachment: true, limit: { context: 128_000, output: 16_384 }, modalities: { input: ["text", "image"], output: ["text"] } },
  })
})

test("prices are not copied: LiteLLM budgets people signing in with Microsoft", () => {
  const [model] = liteLlmStaticModels(["gpt-4o-mini"], catalog)
  assert.equal(model?.config.cost, undefined)
})

test("a provider-prefixed LiteLLM name matches its catalog model", () => {
  const [model] = liteLlmStaticModels(["azure/gpt-4o"], catalog)
  assert.deepEqual(model?.config.limit, { context: 128_000, output: 16_384 })
  assert.equal(model?.id, "azure/gpt-4o")
})

test("an unknown name keeps only its name", () => {
  assert.deepEqual(liteLlmStaticModels(["team-router-alias"], catalog), [{ id: "team-router-alias", name: "team-router-alias", config: { id: "team-router-alias", name: "team-router-alias" } }])
})

test("without a catalog, names stay bare", () => {
  assert.deepEqual(liteLlmStaticModels(["gpt-4o-mini"]), [{ id: "gpt-4o-mini", name: "gpt-4o-mini", config: { id: "gpt-4o-mini", name: "gpt-4o-mini" } }])
})

test("provider adapters share sparse capabilities without inheriting another deployment's price or address", () => {
  const cost = { input: 4, output: 8 }
  const config = {
    attachment: false, tool_call: false, reasoning: undefined, limit: { context: 64_000 },
    cost, headers: { "x-example": "private" }, api: "https://example.invalid", provider: "other",
  }
  const capabilities = { attachment: false, tool_call: false, limit: { context: 64_000 } }
  assert.deepEqual(pickModelFacts(config), capabilities)
  assert.deepEqual(pickModelFacts({}), {})
  const providers = [provider("openai", [{ id: "chat-main", config }])]
  const [lite] = liteLlmStaticModels(["openai/chat-main"], providers)
  assert.deepEqual(lite?.config, { ...capabilities, id: "openai/chat-main", name: "openai/chat-main" })
  const match = matchTrueFoundryModel("openai/chat-main", providers)
  assert.ok(match)
  const saved = { ...capabilities, modalities: { input: ["text"], output: ["text"] }, id: "deployment-a", name: "openai chat-main" }
  assert.deepEqual(trueFoundryModelConfig("deployment-a", match, false), saved)
  assert.deepEqual(trueFoundryModelConfig("deployment-a", match, true), { ...saved, cost })
})

test("direct and virtual deployments use only a catalog model's own capabilities", () => {
  const source = provider("openai", [])
  source.models.push({ id: "chat", name: "Chat", config: { __proto__: { reasoning: true, tool_call: false }, temperature: false } })
  const target = "openai/chat"
  const [lite] = liteLlmStaticModels([target], [source])
  assert.deepEqual(lite?.config, { id: target, name: target, temperature: false })
  const direct = trueFoundryModelConfig("direct", matchTrueFoundryModel(target, [source]))
  const virtual = trueFoundryVirtualModelConfig("virtual", [{ target }], [source], false)
  for (const config of [direct, virtual]) {
    assert.equal(config.temperature, false)
    assert.equal(config.reasoning, undefined)
    assert.equal(config.tool_call, true)
  }
})
