import assert from "node:assert/strict"
import { test } from "node:test"
import { discoverCustomProviderModels } from "../src/llm/custom-provider-discovery.js"

const workspace = "https://sample.cloud.databricks.com"
const baseUrl = workspace + "/ai-gateway/mlflow/v1"
const chat = "mlflow/v1/chat/completions"

function service(id: string, api: string) {
  return { name: "model-services/system.ai." + id, supported_api_types: [api], capabilities: { function_calling: true, reasoning: false, image_input: true } }
}

function discover(address: string, fetch: typeof globalThis.fetch, maxBytes?: number) {
  return discoverCustomProviderModels({ baseUrl: address, apiKey: "fixture-key" }, { fetch, maxBytes, loadMatchCatalog: async () => [] })
}

test("Databricks follows opaque cursors even on empty pages and only offers distinct MLflow chat services", async () => {
  const pages = [
    { next_page_token: "a+b/?=" },
    { model_services: [service("embed", "mlflow/v1/embeddings"), service("chat", chat)], next_page_token: "last" },
    { model_services: [service("chat", chat), service("second", chat)] },
  ]
  const tokens: (string | null)[] = []
  const result = await discover(baseUrl, async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin + url.pathname, workspace + "/api/2.1/unity-catalog/model-services")
    assert.equal(url.searchParams.get("parent"), "schemas/system.ai")
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-key")
    assert.equal(init?.redirect, "error")
    tokens.push(url.searchParams.get("page_token"))
    return Response.json(pages.shift())
  })
  assert.deepEqual(tokens, [null, "a+b/?=", "last"])
  assert.deepEqual(result.models.map(m => m.id), ["system.ai.chat", "system.ai.second"])
  assert.equal(result.models[0]?.model?.tool_call, true)
  assert.equal(result.models[0]?.model?.attachment, true)
  assert.equal(result.baseUrl, baseUrl)
})

test("generic providers, Databricks serving endpoints and lookalike hosts keep OpenAI discovery", async () => {
  for (const address of ["https://api.example.org/v1", workspace + "/serving-endpoints", "https://sample.cloud.databricks.com.example.org/ai-gateway/mlflow/v1"]) {
    const result = await discover(address, async (input) => {
      assert.equal(String(input), address + "/models")
      return Response.json({ data: [{ id: "custom-model" }] })
    })
    assert.equal(result.status, "basic")
    assert.equal(result.models[0]?.id, "custom-model")
  }
})

test("catalog permission failure offers manual setup and preserves the upstream status", async () => {
  const result = await discover(baseUrl, async () => new Response(null, { status: 403 }))
  assert.equal(result.status, "unavailable")
  assert.equal(result.upstreamStatus, 403)
  assert.match(result.reason ?? "", /Unity Catalog/)
  assert.deepEqual(result.models, [])
})

test("Databricks rejects repeated cursors and applies one byte budget across pages", async () => {
  const body = { model_services: [service("chat", chat)], next_page_token: "again" }
  for (const maxBytes of [100_000, Buffer.byteLength(JSON.stringify(body)) + 1]) {
    let calls = 0
    const result = await discover(baseUrl, async () => {
      assert.ok(++calls <= 2)
      return Response.json(body)
    }, maxBytes)
    assert.equal(result.status, "unavailable")
    assert.deepEqual(result.models, [])
    assert.equal(calls, 2)
    assert.match(result.reason ?? "", maxBytes === 100_000 ? /pag/i : /too large/)
  }
})

test("OpenRouter-style discovery preserves detailed metadata and pricing", async () => {
  const result = await discover("https://provider.example/v1", async () => Response.json({ data: [{
    id: "example/chat", name: "Example", context_length: 32_768,
    pricing: { prompt: "0.0000005", completion: "0.000002" }, supported_parameters: ["tools"],
  }] }))
  assert.equal(result.status, "detailed")
  assert.equal(result.models[0]?.model?.limit.context, 32_768)
  assert.deepEqual(result.models[0]?.model?.cost, { input: 0.5, output: 2 })
  assert.equal(result.models[0]?.model?.tool_call, true)
})

test("an invalid or non-chat catalog never presents a partially fetched list", async () => {
  for (const page of [{ model_services: "invalid" }, { next_page_token: 42 }, { model_services: [service("embed", "mlflow/v1/embeddings")] }]) {
    const result = await discover(baseUrl, async () => Response.json(page))
    assert.equal(result.status, "unavailable")
    assert.deepEqual(result.models, [])
  }
  let calls = 0
  const partial = await discover(baseUrl, async () => ++calls === 1
    ? Response.json({ model_services: [service("chat", chat)], next_page_token: "next" })
    : new Response(null, { status: 429 }))
  assert.equal(partial.upstreamStatus, 429)
  assert.deepEqual(partial.models, [])
})
