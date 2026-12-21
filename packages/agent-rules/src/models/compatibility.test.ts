import assert from "node:assert/strict"
import test from "node:test"
import { catalogThinkingBlockBinding, modelCompatibility } from "./compatibility.ts"

const anthropic = "@opencode/ai/providers/anthropic"
const openaiCompatible = "@opencode/ai/providers/openai-compatible"

function fixtureModel(config: Record<string, unknown>, id = "fixture-model") {
  return { id, config, name: "Fixture", upstreamModelId: null, modelGroupName: null, credentialSetName: null }
}

test("published plugin and managed configs agree on thinking block binding", async () => {
  const providerFixture = { id: "ipr_fixture", providerId: "fixture", name: "Fixture", credentialStatus: "ready", providerConfig: {}, models: [] }
  const { toModelInfo }: {
    toModelInfo: (provider: typeof providerFixture, model: ReturnType<typeof fixtureModel>, pkg: string) => { compatibility?: unknown }
  } = await import(new URL("../../../opencode-plugin/src/providers.ts", import.meta.url).href)
  const bindingPackages = [anthropic, "@opencode/ai/providers/google-vertex/messages", "@opencode/ai/providers/amazon-bedrock"]
  const modelIds = [
    "claude-fable-5-2", "claude-mythos-5-1", "claude-mythos-5-2", "claude-fable-5-1",
    "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-6",
    "global.anthropic.claude-opus-5-5", "us.anthropic.claude-fable-5-2",
    "claude-fable-5-2@20261101", "anthropic/CLAUDE-MYTHOS-5.1:0",
    "claude-opus-5-1-20260724", "global.anthropic.claude-opus-5-5-20260901-v1:0",
    "claude-opus-5", "claude-opus-5-0", "claude-sonnet-4-6", "claude-opus-4-6", "gpt-6", "gemini-3.5-flash",
    "not-claude-opus-5-5", "claude-opus-5-123", "claude-opus-5-20260724", "anthropic.claude-opus-5-20260724-v1:0",
  ]
  const models = [
    ...modelIds.map(canonical_model_id => fixtureModel({ canonical_model_id })),
    fixtureModel({ id: "claude-fable-5-2" }),
    fixtureModel({ id: "claude-opus-5", canonical_model_id: "claude-fable-5-2" }),
    fixtureModel({ canonical_model_id: "claude-fable-5-2", compatibility: { supportsThinkingBlockBinding: false, requireReasoning: true } }),
    fixtureModel({ canonical_model_id: "claude-opus-5", compatibility: { supportsThinkingBlockBinding: true } }),
    fixtureModel({ canonical_model_id: "claude-fable-5-2", compatibility: { streamUsage: false } }),
    fixtureModel({}, "claude-fable-5-2"),
  ]
  for (const pkg of [...bindingPackages, "@opencode/ai/providers/openai", "@opencode/ai/providers/google"]) {
    for (const model of models) {
      assert.deepEqual(modelCompatibility(model.config, model.id, pkg), toModelInfo(providerFixture, model, pkg).compatibility,
        `${pkg}: ${model.id} ${JSON.stringify(model.config)}`)
    }
  }
})

test("managed OpenAI-compatible Claude cache defaults do not use the canonical id", () => {
  assert.deepEqual(modelCompatibility({ id: "ANTHROPIC/model" }, "fixture-model", openaiCompatible), { cacheFormat: "anthropic" })
  assert.deepEqual(modelCompatibility({ id: "fixture-model", compatibility: { streamUsage: false } }, "Claude-alias", openaiCompatible),
    { streamUsage: false, cacheFormat: "anthropic" })
  assert.deepEqual(modelCompatibility({ id: "claude-fable-5-2", compatibility: { cacheFormat: "openai" } }, "fixture-model", openaiCompatible),
    { cacheFormat: "openai" })
  assert.equal(modelCompatibility({ canonical_model_id: "claude-fable-5-2" }, "fixture-model", openaiCompatible), undefined)
})

test("catalog binding uses the upstream id first and only publishes booleans on Anthropic", () => {
  const canonical = { canonical_model_id: "claude-fable-5-2" }
  assert.equal(catalogThinkingBlockBinding(canonical, "anthropic", " claude-opus-5 "), undefined)
  assert.equal(catalogThinkingBlockBinding(canonical, "anthropic", " "), true)
  assert.equal(catalogThinkingBlockBinding({ id: " claude-fable-5-2 " }, "anthropic"), true)
  assert.equal(catalogThinkingBlockBinding({ ...canonical, compatibility: { supportsThinkingBlockBinding: false } }, "anthropic"), false)
  assert.equal(catalogThinkingBlockBinding({ ...canonical, compatibility: { supportsThinkingBlockBinding: "true" } }, "anthropic"), undefined)
  assert.equal(catalogThinkingBlockBinding({ ...canonical, compatibility: { supportsThinkingBlockBinding: true } }, "openai"), undefined)
})
