import assert from "node:assert/strict"
import { test } from "node:test"
import { gatewayPersistentEndpoint, resolveUpstream, supportsGatewayPersistentResponses, type UpstreamProvider } from "../src/upstream.ts"

const provider: UpstreamProvider = { provider_id: "openai", provider_config: { npm: "@ai-sdk/openai" }, settings: {} }
const model = { model_id: "gpt-6.3-astra", model_config: { reasoning: true } }
const route = { provider, model, profile: null }
const native = "https://api.openai.com/v1/responses"
const proxy = "https://relay.example.com/openai/v1"
const endpoint = proxy + "/responses"

test("Astra Persistent requires an unprofiled native OpenAI Responses selection", () => {
  assert.equal(gatewayPersistentEndpoint(provider), native)
  assert.equal(supportsGatewayPersistentResponses(route), true)
  assert.equal(supportsGatewayPersistentResponses(route, endpoint), false)
  assert.equal(supportsGatewayPersistentResponses({ ...route, model: null }), false)
  assert.equal(supportsGatewayPersistentResponses({ ...route, profile: { model: model.model_id } }), false)
  for (const alternate of [
    { ...model, model_id: "gpt-6.3-astra-copy" },
    { ...model, model_config: { reasoning: false, openworkPersistent: true } },
    { ...model, model_config: { tool_call: false } },
    { ...model, model_config: { provider: { npm: "@ai-sdk/openai-compatible" } } },
    { ...model, model_config: { npm: "@ai-sdk/openai-compatible" } },
  ]) assert.equal(supportsGatewayPersistentResponses({ ...route, model: alternate }), false)
  for (const alternate of [
    { ...provider, provider_id: "other" },
    { ...provider, provider_config: { npm: "@ai-sdk/openai-compatible", openworkPersistent: true } },
    { ...provider, settings: { upstreamBaseUrl: "https://api.openai.com.other.example.com/v1", openworkPersistent: true } },
    { ...provider, settings: { upstreamBaseUrl: "https://api.openai.com/v2" } },
  ]) assert.equal(supportsGatewayPersistentResponses({ ...route, provider: alternate }), false)
})

test("a proxy must match both the saved and live route and a single approved HTTPS Responses endpoint", () => {
  const upstream = resolveUpstream(provider, { npm: "@ai-sdk/openai", api: proxy, env: [] }, "responses", "")
  assert.ok(!("error" in upstream))
  assert.equal(supportsGatewayPersistentResponses({ ...route, upstream }, endpoint), false)
  for (const override of [
    { settings: { upstreamBaseUrl: proxy } },
    { provider_config: { ...provider.provider_config, options: { baseURL: proxy } } },
    { provider_config: { ...provider.provider_config, api: proxy } },
  ]) {
    const candidate = { ...route, provider: { ...provider, ...override }, upstream }
    assert.equal(gatewayPersistentEndpoint(candidate.provider), endpoint)
    assert.equal(supportsGatewayPersistentResponses(candidate, endpoint), true)
    for (const rejected of [undefined, proxy, endpoint + "/", endpoint + ", " + native]) {
      assert.equal(supportsGatewayPersistentResponses(candidate, rejected), false)
    }
    for (const changes of [{ protocol: "openai_chat" }, { family: "azure" }, { url: new URL(native) }] as const) {
      assert.equal(supportsGatewayPersistentResponses({ ...candidate, upstream: { ...upstream, ...changes } }, endpoint), false)
    }
  }
  for (const upstreamBaseUrl of ["http://relay.example.com", proxy + "?route=other", proxy + "#x",
    "https://user:secret@relay.example.com", "https://api.openai.com/v2", "https://127.0.0.1"]) {
    assert.equal(gatewayPersistentEndpoint({ ...provider, settings: { upstreamBaseUrl } }), null)
  }
})
