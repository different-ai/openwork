import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { servedTrueFoundryModel } from "../src/llm/truefoundry-models.js"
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

test("both virtual owner spellings trigger discovery regardless of case", async () => {
  for (const owned_by of ["virtual-model", "Virtual-Model", "VIRTUAL", "virtual"]) {
    const { client, calls } = fixture([{ ...virtualRow("routes/chat"), owned_by }], [integration("chat", [{ target: "openai/model-a" }])])
    const [model] = await planTrueFoundryCatalog(client, "admin-test-key", loadCatalog)
    assert.equal(calls.filter(([url]) => url.includes("provider-integrations")).length, 1, owned_by)
    assert.deepEqual(model?.config.cost, cost)
  }
})

test("virtual aliases use the catalog's exact regional Bedrock rate, not their display name's rate", async () => {
  const regional = "eu.anthropic.claude-sonnet-5-5"
  const bare = "claude-sonnet-5-5"
  const base = JSON.parse(readFileSync(new URL("../../gateway/src/models/base.json", import.meta.url), "utf8"))
  const standardCost = base.anthropic.models[bare].cost
  const regionalCost = base["amazon-bedrock"].models[regional].cost
  assert.ok(regionalCost.input > standardCost.input)
  assert.ok(regionalCost.output > standardCost.output)
  const providers = [
    { ...catalog[0]!, id: "anthropic", models: [{ id: bare, name: "Claude Sonnet 5.5", config: { cost: standardCost } }] },
    { ...catalog[0]!, id: "amazon-bedrock", models: [{ id: regional, name: "Claude Sonnet 5.5 (EU)", config: { cost: regionalCost } }] },
  ]
  const { client } = fixture([{ ...virtualRow(`routes/${bare}`), owned_by: "virtual-model" }], [
    integration(bare, [{ target: `bedrock/${regional}` }]),
  ])
  const [model] = await planTrueFoundryCatalog(client, "admin-test-key", async () => providers)
  assert.deepEqual(model?.config.cost, regionalCost)
  assert.deepEqual(model?.config.pricingTargets, [
    { target: `bedrock/${regional}`, sources: [{ provider: "amazon-bedrock", model: regional }], cost: regionalCost },
  ])
})

test("discovers rule and fallback targets together and discards unsafe route shapes", async () => {
  const primary = { target: "openai/model-a" }
  const backup = { target: "openai/model-b" }
  const cases = [
    ["routing_rules", { routing_rules: [primary], fallback_targets: [backup] }, [primary.target, backup.target]],
    ["rules", { rules: [primary], fallback_targets: [backup] }, [primary.target, backup.target]],
    ["targets", { targets: [primary], fallback_targets: [backup] }, [primary.target, backup.target]],
    ["weighted-with-fallback", { type: "weight-based-routing", load_balance_targets: [primary], fallback_targets: [backup] }, [primary.target, backup.target]],
    ["overridden", { rules: [primary], fallback_targets: [{ ...backup, headers_override: { example: "value" } }] }, []],
    ["malformed", { load_balance_targets: [primary], rules: [{ condition: "example" }] }, []],
    ["unsupported", { load_balance_targets: [primary], default_target: backup.target }, []],
  ] as const
  const rows = cases.map(([name, routing_config]) => {
    const row = integration(name, [])
    return { ...row, manifest: { ...row.manifest, routing_config } }
  })
  const { client } = fixture([], rows)
  const aliases = await client.listVirtualModelTargets("admin-test-key")
  for (const [name, , expected] of cases) assert.deepEqual(aliases.get(`routes/${name}`), expected, name)
})

test("does not resolve a virtual target as a catalog model even if the names match", async () => {
  for (const listed of [true, false]) {
    const { client } = fixture([virtualRow("routes/outer"), ...(listed ? [virtualRow("routes/model-a")] : [])], [
      integration("outer", [{ target: "routes/model-a" }, { target: "openai/model-b" }]),
      integration("model-a", [{ target: "openai/model-a" }]),
    ])
    const models = await planTrueFoundryCatalog(client, "admin-test-key", loadCatalog)
    if (listed) assert.deepEqual(models.find(({ id }) => id === "routes/model-a")?.config.cost, cost)
    const outer = models.find(({ id }) => id === "routes/outer")
    assert.ok(outer)
    assert.equal(outer.config.cost, undefined)
    assert.equal(outer.config.limit, undefined)
    assert.deepEqual(outer.config.pricingTargets, [])
  }
})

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
    assert.deepEqual(config.cost, cost)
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
    assert.deepEqual(config.cost, id === "routes/mixed" || id === "routes/consistent" ? cost : undefined)
  }
})

test("different target prices retain provenance privately and ambiguous catalog matches stay unpriced", async () => {
  const otherCost = { input: 4, output: 6 }
  const providers = [{
    ...catalog[0]!,
    models: [catalog[0]!.models[0]!, { ...catalog[0]!.models[1]!, config: { cost: otherCost } }],
  }]
  const { client } = fixture([virtualRow("routes/chat")], [integration("chat", [{ target: "first/model-a" }, { target: "second/model-b" }])])
  const [model] = await planTrueFoundryCatalog(client, "admin-test-key", async () => providers)
  assert.ok(model)
  assert.equal(model.config.cost, undefined)
  assert.deepEqual(model.config.pricingTargets, [
    { target: "first/model-a", sources: [{ provider: "openai", model: "model-a" }], cost },
    { target: "second/model-b", sources: [{ provider: "openai", model: "model-b" }], cost: otherCost },
  ])
  for (const enabled of [true, false]) assert.equal(servedTrueFoundryModel(model, enabled).config.pricingTargets, undefined)
  const conflicting = { ...providers[0]!, id: "other", models: [{ ...providers[0]!.models[0]!, config: { cost: otherCost } }] }
  const [ambiguous] = await planTrueFoundryCatalog(client, "admin-test-key", async () => [...providers, conflicting])
  assert.equal(ambiguous?.config.cost, undefined)
  assert.ok(Array.isArray(ambiguous?.config.pricingTargets))
  assert.equal(ambiguous.config.pricingTargets[0].cost, null)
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

test("virtual routes keep tool calls available unless a matching model explicitly rules them out", async () => {
  const modalities = { input: ["text"], output: ["text"] }
  const providers = [{ ...catalog[0]!, models: [
    { id: "supports-tools", name: "Supports tools", config: { modalities, tool_call: true } },
    { id: "no-tools", name: "No tools", config: { modalities, tool_call: false } },
    { id: "unspecified", name: "Unspecified", config: { modalities } },
  ] }]
  const cases: [string[], boolean][] = [
    [["supports-tools"], true],
    [["missing"], true],
    [["supports-tools", "missing"], true],
    [["unspecified"], true],
    [["supports-tools", "unspecified"], true],
    [["no-tools", "unspecified"], false],
    [["no-tools", "supports-tools"], false],
    [["no-tools", "missing"], false],
    [["missing", "no-tools"], false],
  ]
  for (const [targets, expected] of cases) {
    const { client } = fixture([virtualRow("routes/chat")], [integration("chat", targets.map((id) => ({ target: `account/${id}` })))])
    const [alias] = await planTrueFoundryCatalog(client, "admin-test-key", async () => providers)
    assert.equal(alias?.id, "routes/chat")
    assert.equal(alias?.config.tool_call, expected, targets.join(" + "))
  }
})

test("virtual routes compare exact integration names across providers, even for provider-like account names", async () => {
  const shared = { id: "shared", name: "Shared", config: { limit, reasoning: true, tool_call: true } }
  const restricted = { ...shared, config: { limit: { context: 32_000 }, reasoning: true, tool_call: false } }
  const providers = [
    { ...catalog[0]!, id: "openai", models: [shared, { ...shared, id: "unique" }, { ...shared, id: "vendor/nested" }] },
    { ...catalog[0]!, id: "azure", models: [restricted] },
  ]
  for (const source of [providers, [...providers].reverse()]) {
    for (const account of ["prod-account", "openai", "azure"]) {
      const { client } = fixture([virtualRow("routes/chat")], [
        integration("chat", [{ target: `${account}/shared` }]),
      ])
      const [alias] = await planTrueFoundryCatalog(client, "admin-test-key", async () => source)
      assert.equal(alias?.config.limit, undefined, account)
      assert.equal(alias?.config.reasoning, true, account)
      assert.equal(alias?.config.tool_call, false, account)
    }
  }
  const { client } = fixture(["account-prefix", "nested", "unique"].map((name) => virtualRow(`routes/${name}`)), [
    integration("account-prefix", [{ target: "vendor/nested" }]),
    integration("nested", [{ target: "prod/vendor/nested" }]),
    integration("unique", [{ target: "openai/unique" }]),
  ])
  const [unmatched, nested, unique] = await planTrueFoundryCatalog(client, "admin-test-key", async () => providers)
  assert.equal(unmatched?.config.limit, undefined)
  for (const alias of [nested, unique]) {
    assert.deepEqual(alias?.config.limit, limit)
    assert.equal(alias?.config.tool_call, true)
  }
})
