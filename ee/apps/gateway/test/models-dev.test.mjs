import assert from "node:assert/strict"
import test from "node:test"
import { includeVertexHelium, readPublishedCatalog } from "../src/models/catalog.ts"
import { readPublishedCatalogV2 } from "../src/models/catalog-v2.ts"

for (const [version, read] of [[1, readPublishedCatalog], [2, readPublishedCatalogV2]]) {
  test(`models.dev v${version}: Gemini Helium and Claude Opus 5.6 use the intended providers`, () => {
    const catalog = read("https://inference.openworklabs.com/api/v1")
    for (const [provider, id, sdk] of [
      ["google", "gemini-helium", "@ai-sdk/google"],
      ["google-vertex", "gemini-helium", "@ai-sdk/google-vertex"],
      ["anthropic", "claude-opus-5-6", "@ai-sdk/anthropic"],
    ]) {
      const model = catalog[provider]?.models?.[id]
      assert.equal(model?.id, id, `${provider}/${id} missing`)
      assert.ok(model.cost && model.limit.context > 0)
      if (version === 1) {
        assert.equal(model.provider?.npm ?? catalog[provider].npm, sdk)
      } else {
        assert.equal(model.api[model.recommended_api].sdk.aisdk, sdk)
        if (provider === "google-vertex") {
          assert.match(model.api["generate-content"].base_url, /GOOGLE_VERTEX_ENDPOINT/)
          for (const route of Object.values(model.api)) assert.doesNotMatch(route.base_url, /generativelanguage\.googleapis\.com/)
        }
      }
    }
  })
  test(`v${version}: an upstream Vertex entry takes precedence`, () => {
    const native = { id: "gemini-helium", name: "Vertex native" }
    const vertex = { "gemini-helium": native, "gemini-4-neon": { api: {} } }
    includeVertexHelium({ google: { models: { "gemini-helium": { id: native.id } } }, "google-vertex": { models: vertex } }, version)
    assert.equal(vertex[native.id], native)
  })
}
