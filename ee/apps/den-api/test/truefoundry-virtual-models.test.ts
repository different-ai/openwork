import assert from "node:assert/strict"
import test from "node:test"
import type { ModelsDevProvider } from "../src/llm/models-dev.js"
import { createTrueFoundryClient, planTrueFoundryCatalog } from "../src/llm/truefoundry.js"

const controlPlaneUrl = "https://control.example.com"
const gatewayBaseUrl = "https://gateway.example.com/api/llm"
const limit = { context: 128_000, output: 16_384 }
const options = [{ type: "effort", values: ["low", "high"] }]
const cost = { input: 1, output: 2 }
const catalog: ModelsDevProvider[] = [{
  id: "openai", name: "OpenAI", npm: null, env: [], doc: null, api: null, config: {}, models: [
    { id: "model-a", name: "Model A", config: { limit, reasoning: true, reasoning_options: options, cost } },
    { id: "model-b", name: "Model B", config: { limit: { context: 64_000, output: 8_192 }, reasoning: false, cost } },
  ],
}]

function virtualRow(id: string) {
  return { id, owned_by: "virtual", model_types: ["chat"] }
}

function integration(name: string, targets: unknown[], slug?: string) {
  return {
    providerAccount: { manifest: { name: "routes", type: "provider-account/virtual-model" } },
    manifest: { name, slug, type: "integration/model/virtual", routing_config: { load_balance_targets: targets } },
  }
}

function fixture(models: unknown[], integrations: unknown[], integrationStatus = 200) {
  const calls: Array<[string, string | null]> = []
  const client = createTrueFoundryClient({ controlPlaneUrl, gatewayBaseUrl }, async (input, init) => {
    const url = String(input)
    calls.push([url, new Headers(init?.headers).get("authorization")])
    if (url === `${controlPlaneUrl}/api/svc/v1/users/register`) return Response.json({})
    if (url === `${gatewayBaseUrl}/models`) return Response.json({ data: models })
    if (url === `${controlPlaneUrl}/api/svc/v1/provider-integrations?type=model&limit=1000`) {
      return Response.json({ data: integrations, pagination: { total: integrations.length } }, { status: integrationStatus })
    }
    throw new Error(`Unexpected fixture URL ${url}`)
  })
  return { client, calls }
}

function pagedFixture(pages: Array<{ data: unknown[]; pagination: { total: number; offset?: number } } | number>) {
  const offsets: number[] = []
  const client = createTrueFoundryClient({ controlPlaneUrl, gatewayBaseUrl }, async (input) => {
    const url = new URL(String(input))
    assert.equal(url.pathname, "/api/svc/v1/provider-integrations")
    assert.equal(url.searchParams.get("type"), "model")
    const page = pages[offsets.length]
    offsets.push(Number(url.searchParams.get("offset")))
    assert.ok(page, "unexpected integration page request")
    return typeof page === "number" ? new Response(null, { status: page }) : Response.json(page)
  })
  return { client, offsets }
}

test("reads capped integration pages and detects duplicate aliases across pages", async () => {
  const route = (name: string) => integration(name, [{ target: "openai/model-a" }])
  const { client, offsets } = pagedFixture([
    { data: [route("first"), route("duplicate")], pagination: { total: 4, offset: 0 } },
    { data: [route("duplicate"), route("last")], pagination: { total: 4, offset: 2 } },
  ])
  const aliases = await client.listVirtualModelTargets("admin-test-key")
  assert.deepEqual(offsets, [0, 2])
  assert.deepEqual(aliases.get("routes/first"), ["openai/model-a"])
  assert.deepEqual(aliases.get("routes/last"), ["openai/model-a"])
  assert.deepEqual(aliases.get("routes/duplicate"), [])
})

test("discards partial discovery when a later integration page fails or makes no progress", async () => {
  const page = { data: [integration("first", [{ target: "openai/model-a" }])], pagination: { total: 2, offset: 0 } }
  for (const second of [503, { data: [], pagination: { total: 2, offset: 1 } }, page]) {
    const { client, offsets } = pagedFixture([page, second])
    assert.deepEqual(await client.listVirtualModelTargets("admin-test-key"), new Map())
    assert.deepEqual(offsets, [0, 1])
  }
})

const loadCatalog = async () => catalog

test("enriches opaque TrueFoundry aliases without changing their IDs or exposing unlisted targets", async () => {
  const { client, calls } = fixture([
    { id: "openai/model-a" }, virtualRow("routes/production"), virtualRow("prod"),
    { ...virtualRow("routes/non-chat"), model_types: ["embedding"] },
  ], [integration("production", [{ target: "openai/model-a" }], "prod"), integration("not-listed", [{ target: "openai/model-b" }])])
  const models = await planTrueFoundryCatalog(client, "admin-test-key", loadCatalog)
  assert.deepEqual(models.map(({ id, name }) => [id, name]), [
    ["openai/model-a", "Model A"], ["prod", "prod"], ["routes/production", "routes/production"],
  ])
  assert.deepEqual(models[0]?.config.cost, cost)
  for (const { config } of models.slice(1)) {
    assert.deepEqual(config.limit, limit)
    assert.deepEqual(config.reasoning_options, options)
    assert.equal(config.cost, undefined)
  }
  assert.deepEqual(await client.listModels("member-test-key"), models.map(({ id }) => id))
  assert.deepEqual(calls.filter(([url]) => url.includes("provider-integrations")), [
    [`${controlPlaneUrl}/api/svc/v1/provider-integrations?type=model&limit=1000`, "Bearer admin-test-key"],
  ])
})

test("does not guess limits, effort, or cost for mixed, unknown, or overridden routes", async () => {
  const { client } = fixture(["mixed", "consistent", "unknown", "modified", "ambiguous"].map((name) => virtualRow(`routes/${name}`)), [
    integration("mixed", [{ target: "openai/model-a" }, { target: "openai/model-b" }]),
    integration("consistent", [{ target: "openai/model-a" }, { target: "openai-backup/model-a" }]),
    integration("unknown", [{ target: "openai/model-a" }, { target: "openai/model-a-2026-01-01" }]),
    integration("modified", [{ target: "openai/model-a" }, { target: "openai/model-a", override_params: { max_tokens: 500 } }]),
    integration("ambiguous", [{ target: "openai/model-a" }]),
    integration("ambiguous", [{ target: "openai/model-b" }]),
  ])
  const models = await planTrueFoundryCatalog(client, "admin-test-key", loadCatalog)
  for (const { id, config } of models) {
    assert.deepEqual(config.limit, id === "routes/consistent" ? limit : undefined)
    assert.deepEqual(config.reasoning_options, id === "routes/consistent" ? options : undefined)
    assert.equal(config.cost, undefined)
  }
})

test("keeps virtual models selectable without borrowing metadata from their name if discovery is denied", async () => {
  const { client } = fixture([virtualRow("routes/model-a")], [], 403)
  const [model] = await planTrueFoundryCatalog(client, "admin-test-key", loadCatalog)
  assert.equal(model?.id, "routes/model-a")
  assert.equal(model?.name, "routes/model-a")
  assert.equal(model?.config.limit, undefined)
  assert.equal(model?.config.reasoning, undefined)
})

test("does not request integration metadata for direct models", async () => {
  const { client, calls } = fixture([{ id: "openai/model-a" }], [])
  const [model] = await planTrueFoundryCatalog(client, "admin-test-key", loadCatalog)
  assert.deepEqual(model?.config.limit, limit)
  assert.equal(calls.length, 2)
})
