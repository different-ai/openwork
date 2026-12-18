import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { TRUEFOUNDRY_ROUTE_TARIFF_CHECK_VERSION } from "@openwork-ee/gateway-catalog/truefoundry"
import { trueFoundryRequestPricing, type PricingCatalog } from "../../gateway/src/pricing.js"
import { createRequestLogRecorder, type GatewayRequestLogRow } from "../../gateway/src/request-log.js"
import { isGatewayUsageAccountable } from "../../gateway/src/usage-limits.js"
import { servedTrueFoundryModel } from "../src/llm/truefoundry-models.js"
import { getModelsDevCatalogProviders, type ModelsDevProvider } from "../src/llm/models-dev.js"
import { createTrueFoundryClient, planTrueFoundryCatalog as planCatalog } from "../src/llm/truefoundry.js"

async function planTrueFoundryCatalog(...args: Parameters<typeof planCatalog>) {
  return (await planCatalog(...args)).catalog
}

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
    manifest: { name, slug, type: "integration/model/virtual", routing_config: { type: "latency-based-routing", load_balance_targets: targets } },
  }
}

function fixture(models: unknown[], integrations: unknown[], integrationStatus: number | "timeout" = 200) {
  const calls: Array<[string, string | null]> = []
  const client = createTrueFoundryClient({ controlPlaneUrl, gatewayBaseUrl }, async (input, init) => {
    const url = String(input)
    calls.push([url, new Headers(init?.headers).get("authorization")])
    if (url === `${controlPlaneUrl}/api/svc/v1/users?limit=100&offset=0`) return Response.json({ data: [{ id: "fixture-user", email: "member@example.invalid" }] })
    if (url.startsWith(`${controlPlaneUrl}/api/svc/v1/personal-access-tokens/for-user?`)) return Response.json({ data: [], pagination: { total: 0 } })
    if (url === `${gatewayBaseUrl}/models`) return Response.json({ data: models })
    if (url === `${controlPlaneUrl}/api/svc/v1/provider-integrations?type=model&limit=1000`) {
      if (integrationStatus === "timeout") throw new DOMException("fixture timeout", "TimeoutError")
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
  const result = await client.listModelIntegrations("admin-test-key")
  assert.equal(result.status, "ok")
  const aliases = result.index
  assert.deepEqual(offsets, [0, 2])
  assert.deepEqual(aliases.get("routes/first")?.integration, { kind: "virtual", targets: ["openai/model-a"] })
  assert.deepEqual(aliases.get("routes/last")?.integration, { kind: "virtual", targets: ["openai/model-a"] })
  assert.equal(aliases.get("routes/duplicate")?.integration, null)
})

test("discards partial discovery when a later integration page fails or makes no progress", async () => {
  const page = { data: [integration("first", [{ target: "openai/model-a" }])], pagination: { total: 2, offset: 0 } }
  for (const second of [503, { data: [], pagination: { total: 2, offset: 1 } }, page]) {
    const { client, offsets } = pagedFixture([page, second])
    assert.equal((await client.listModelIntegrations("admin-test-key")).status, "unavailable")
    assert.deepEqual(offsets, [0, 1])
  }
})

const loadCatalog = async () => catalog

const realCatalog = JSON.parse(readFileSync(new URL("../../gateway/src/models/base.json", import.meta.url), "utf8")) as Record<string, {
  id: string
  models: Record<string, { id?: string; name: string; cost?: unknown }>
}>
const realProviders: ModelsDevProvider[] = Object.entries(realCatalog).map(([key, provider]) => ({
  ...catalog[0]!, id: provider.id ?? key,
  models: Object.entries(provider.models).map(([id, config]) => ({ id: config.id ?? id, name: config.name, config })),
}))

for (const [account, provider, nativeId] of [
  ["anthropic", "anthropic", "claude-sonnet-5-5"],
  ...["haiku", "sonnet", "opus"].map((family) => ["aws-bedrock", "amazon-bedrock", `eu.anthropic.claude-${family}-5-5`] as const),
  ["openai", "openai", "gpt-5.4"],
  ["google", "google", "gemini-2.5-pro"],
] as const) {
  test(`prices virtual ${account}/${nativeId} from the full catalog`, async () => {
    const target = `${account}/${nativeId}`
    const row = integration("chat", [{ target }])
    const { client } = fixture([virtualRow("routes/chat")], [row, concrete(account, account, { name: nativeId, model_id: nativeId })])
    const [model] = await planTrueFoundryCatalog(client, "admin-test-key", async () => realProviders)
    const expected = realCatalog[provider]?.models[nativeId]?.cost
    assert.ok(expected)
    assert.deepEqual(model?.config.cost, expected)
  })
}

for (const [type, options] of [
  ["weight-based-routing", { sticky_routing: { ttl_seconds: 1800, session_identifiers: [{ source: "headers", key: "x-session" }] } }],
  ["complexity-based-routing", { classification_strategy: { type: "heuristic" } }],
] as const) {
  test(`discovers serving targets for documented ${type} options`, async () => {
    const target = "openai/model-a"
    const row = integration("chat", [])
    const { client } = fixture([virtualRow("routes/chat")], [{
      ...row, manifest: { ...row.manifest, routing_config: { type, ...options, load_balance_targets: [{ target, ...(type === "weight-based-routing" ? { weight: 1 } : { tier: "simple" }) }] } },
    }, openAiTarget("model-a")])
    const [model] = await planTrueFoundryCatalog(client, "admin-test-key", loadCatalog)
    assert.deepEqual(model?.config.pricingTargets, [{ target, sources: [{ provider: "openai", model: "model-a" }], cost,
      pricingIdentity: identity("openai", "openai", "openai", "model-a") }])
  })
}

test("both virtual owner spellings trigger discovery regardless of case", async () => {
  for (const owned_by of ["virtual-model", "Virtual-Model", "VIRTUAL", "virtual"]) {
    const { client, calls } = fixture([{ ...virtualRow("routes/chat"), owned_by }], [integration("chat", [{ target: "openai/model-a" }]), openAiTarget("model-a")])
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
    concrete("bedrock", "bedrock", { name: regional, model_id: regional }),
  ])
  const [model] = await planTrueFoundryCatalog(client, "admin-test-key", async () => providers)
  assert.deepEqual(model?.config.cost, regionalCost)
  assert.deepEqual(model?.config.pricingTargets, [
    { target: `bedrock/${regional}`, sources: [{ provider: "amazon-bedrock", model: regional }], cost: regionalCost,
      pricingIdentity: identity("amazon-bedrock", "bedrock", "bedrock", regional) },
  ])
})

test("reads only documented serving lists and rejects unsupported strategies and overrides", async () => {
  const primary = { target: "openai/model-a", priority: 1 }
  const backup = { target: "openai/model-b", priority: 2, fallback_candidate: true, retry_config: { attempts: 1 } }
  const weighted = { type: "weight-based-routing", load_balance_targets: [{ target: primary.target, weight: 1 }] }
  const complexity = { type: "complexity-based-routing", load_balance_targets: [{ target: primary.target, tier: "simple" }] }
  const cases = [
    ["priority", { type: "priority-based-routing", load_balance_targets: [primary, backup] }, [primary.target, backup.target]],
    ["sticky-null", { ...weighted, sticky_routing: null }, [primary.target]],
    ["complexity-omitted", complexity, [primary.target]],
    ["complexity-null", { ...complexity, classification_strategy: null }, [primary.target]],
    ["llm-classifier", { ...complexity, classification_strategy: { type: "llm-classifier", model: "classifier/chat", fallback_strategy: { type: "heuristic" } } }, [primary.target]],
    ["decision-classifier", { ...complexity, classification_strategy: { type: "decision-classifier", model: "classifier/decision", fallback_strategy: { type: "heuristic" } } }, [primary.target]],
    ["custom", { ...complexity, classification_strategy: { type: "custom", url: "https://classifier.example.com", fallback_strategy: { type: "heuristic" } } }, [primary.target]],
    ...["routing_rules", "rules", "targets", "fallback_targets"].map((key) => [key, { ...weighted, [key]: [backup] }, []] as const),
    ["overridden-headers", { ...weighted, load_balance_targets: [{ ...backup, headers_override: { set: { example: "value" } } }] }, []],
    ["unknown-strategy", { ...weighted, type: "unknown" }, []],
    ["unknown-classifier", { ...complexity, classification_strategy: { type: "unknown" } }, []],
    ["missing-type", { load_balance_targets: [primary] }, []],
    ["malformed", { ...weighted, load_balance_targets: [null] }, []],
    ["unknown-field", { ...weighted, default_target: backup.target }, []],
    ["unknown-target-field", { ...weighted, load_balance_targets: [primary, { ...backup, serving_model: "other/model" }] }, []],
    ["unknown-retry-field", { ...weighted, load_balance_targets: [primary, { ...backup, retry_config: { target: "other/model" } }] }, []],
    ["unknown-sticky-field", { ...weighted, sticky_routing: { target: "other/model" } }, []],
    ["unknown-classifier-fallback-field", { ...complexity, classification_strategy: { type: "llm-classifier", model: "classifier/chat", fallback_strategy: { type: "heuristic", target: "other/model" } } }, []],
  ] as const
  const rows = cases.map(([name, routing_config]) => {
    const row = integration(name, [])
    return { ...row, manifest: { ...row.manifest, routing_config } }
  })
  const { client } = fixture([], rows)
  const result = await client.listModelIntegrations("admin-test-key")
  assert.equal(result.status, "ok")
  const aliases = result.index
  for (const [name, , expected] of cases) assert.deepEqual(aliases.get(`routes/${name}`)?.integration, { kind: "virtual", targets: expected }, name)
})

test("does not resolve a virtual target as a catalog model even if the names match", async () => {
  for (const listed of [true, false]) {
    const { client } = fixture([virtualRow("routes/outer"), ...(listed ? [virtualRow("routes/model-a")] : [])], [
      integration("outer", [{ target: "routes/model-a" }, { target: "openai/model-b" }]),
      integration("model-a", [{ target: "openai/model-a" }]),
      openAiTarget("model-a"), openAiTarget("model-b"),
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
  ], [concrete("openai", "openai", { name: "model-a", type: "integration/model/openai", model_id: "model-a" }), integration("production", [{ target: "openai/model-a" }], "prod"), integration("not-listed", [{ target: "openai/model-b" }])])
  const models = await planTrueFoundryCatalog(client, "admin-test-key", loadCatalog)
  assert.deepEqual(models.map(({ id, name }) => [id, name]), [
    ["openai/model-a", "Model A"], ["prod", "prod"], ["routes/production", "routes/production"],
  ])
  assert.deepEqual(models[0]?.config.cost, cost)
  assert.equal(models[0]?.config.pricingProvenance, "integration")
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
    openAiTarget("model-a"), openAiTarget("model-b"),
    integration("mixed", [{ target: "openai/model-a" }, { target: "openai/model-b" }]),
    integration("consistent", [{ target: "openai/model-a" }, { target: "openai-backup/model-a" }]),
    concrete("openai-backup", "openai", { name: "model-a", model_id: "model-a" }),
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

test("different target prices retain provenance and ignore conflicting reseller rates", async () => {
  const otherCost = { input: 4, output: 6 }
  const providers = [{
    ...catalog[0]!,
    models: [catalog[0]!.models[0]!, { ...catalog[0]!.models[1]!, config: { cost: otherCost } }],
  }]
  const { client } = fixture([virtualRow("routes/chat")], [
    integration("chat", [{ target: "first/model-a" }, { target: "second/model-b" }]),
    concrete("first", "openai", { name: "model-a", model_id: "model-a" }),
    concrete("second", "openai", { name: "model-b", model_id: "model-b" }),
  ])
  const [model] = await planTrueFoundryCatalog(client, "admin-test-key", async () => providers)
  assert.ok(model)
  assert.equal(model.config.cost, undefined)
  assert.deepEqual(model.config.pricingTargets, [
    { target: "first/model-a", sources: [{ provider: "openai", model: "model-a" }], cost, pricingIdentity: identity("openai", "openai", "first", "model-a") },
    { target: "second/model-b", sources: [{ provider: "openai", model: "model-b" }], cost: otherCost, pricingIdentity: identity("openai", "openai", "second", "model-b") },
  ])
  assert.equal(model.config.pricingProvenance, "integration")
  for (const enabled of [true, false]) {
    const served = servedTrueFoundryModel(model, enabled)
    assert.equal(served.config.pricingTargets, undefined)
    assert.equal(served.config.pricingProvenance, undefined)
  }
  const conflicting = { ...providers[0]!, id: "other", models: [{ ...providers[0]!.models[0]!, config: { cost: otherCost } }] }
  const [withReseller] = await planTrueFoundryCatalog(client, "admin-test-key", async () => [...providers, conflicting])
  assert.deepEqual(withReseller?.config.pricingTargets, model.config.pricingTargets)
})

test("keeps virtual models selectable without borrowing metadata from their name if discovery is denied", async () => {
  const { client } = fixture([virtualRow("routes/model-a")], [], 403)
  const [model] = await planTrueFoundryCatalog(client, "admin-test-key", loadCatalog)
  assert.equal(model?.id, "routes/model-a")
  assert.equal(model?.name, "routes/model-a")
  assert.equal(model?.config.limit, undefined)
  assert.equal(model?.config.reasoning, undefined)
})

test("requests integration metadata even without virtual owner markers", async () => {
  const { client, calls } = fixture([{ id: "openai/model-a" }], [])
  const [model] = await planTrueFoundryCatalog(client, "admin-test-key", loadCatalog)
  assert.deepEqual(model?.config.limit, limit)
  assert.deepEqual(model?.config.cost, cost)
  assert.equal(calls.length, 4)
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

test("virtual routes prioritize provider hints and preserve exact model IDs", async () => {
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
      assert.deepEqual(alias?.config.limit, account === "azure" ? undefined : limit, account)
      assert.equal(alias?.config.reasoning, account === "azure" ? undefined : true, account)
      assert.equal(alias?.config.tool_call, true, account)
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


test("joins provider-owned aliases and concrete display names without exposing management-only IDs", async () => {
  const regional = "eu.anthropic.claude-sonnet-5-5"
  const concrete = {
    providerAccount: { manifest: { name: "model-account", type: "provider-account/aws-bedrock" } },
    manifest: { name: "sonnet-5.5", type: "integration/model/bedrock", model_id: regional, alias: ["serving-id"] },
  }
  const row = integration("router", [{ target: "model-account/sonnet-5.5" }], "router-slug")
  const { client } = fixture([
    { id: "router-alias", owned_by: "model-account" }, { id: "router-slug" }, { id: "routes/router" }, { id: "serving-id" },
  ], [concrete, { ...row, manifest: { ...row.manifest, alias: ["router-alias"] } }])
  const models = await planTrueFoundryCatalog(client, "admin-test-key", async () => realProviders)
  const regionalCost = realCatalog["amazon-bedrock"]?.models[regional]?.cost
  assert.deepEqual(models.map(({ id }) => id), ["router-alias", "router-slug", "routes/router", "serving-id"])
  for (const { config } of models) {
    assert.deepEqual(config.cost, regionalCost)
    assert.ok(config.limit)
  }
  assert.deepEqual(models[0]?.config.pricingTargets, [{
    target: "model-account/sonnet-5.5", aliases: ["serving-id"], sources: [{ provider: "amazon-bedrock", model: regional }], cost: regionalCost,
    pricingIdentity: identity("amazon-bedrock", "bedrock", "model-account", regional),
  }])
  assert.equal(models[3]?.config.pricingTargets, undefined)
})

test("slug beats alias, equal-priority aliases fail closed, and nested aliases are rejected", async () => {
  const first = integration("first", [{ target: "openai/model-a" }], "shared")
  const second = integration("second", [{ target: "openai/model-b" }])
  const { client } = fixture([{ id: "shared" }, { id: "duplicate" }, { id: "routes/outer" }, { id: "routes/outer-ambiguous" }], [
    { ...first, manifest: { ...first.manifest, alias: ["duplicate"] } },
    { ...second, manifest: { ...second.manifest, alias: ["shared", "duplicate", "nested-only"] } },
    integration("outer", [{ target: "nested-only" }]),
    integration("outer-ambiguous", [{ target: "duplicate" }, { target: "openai/model-a" }]),
  ])
  const [duplicate, outer, outerAmbiguous, shared] = await planTrueFoundryCatalog(client, "admin-test-key", loadCatalog)
  for (const model of [duplicate, outer, outerAmbiguous]) {
    assert.deepEqual(model?.config.pricingTargets, [])
    assert.equal(model?.config.cost, undefined)
  }
  assert.deepEqual(shared?.config.limit, limit)
})

test("keeps known serving capabilities even when its catalog price is missing", async () => {
  const { client } = fixture([{ id: "routes/chat" }], [integration("chat", [{ target: "openai/model-a" }])])
  const [model] = await planTrueFoundryCatalog(client, "admin-test-key", async () => [{ ...catalog[0]!, models: [
    { id: "model-a", name: "Model A", config: { limit, reasoning: true, attachment: true, modalities: { input: ["text", "image"], output: ["text"] } } },
  ] }])
  assert.equal(model?.config.cost, undefined)
  assert.deepEqual(model?.config.limit, limit)
  assert.equal(model?.config.reasoning, true)
  assert.equal(model?.config.attachment, true)
  assert.deepEqual(model?.config.modalities, { input: ["text", "image"], output: ["text"] })
})


test("a failed management lookup warns without reclassifying a known virtual alias as a direct model", async () => {
  const id = "routes/model-a"
  const { client } = fixture([{ id }, { id: "openai/model-a" }], [])
  const [direct, virtual] = await planTrueFoundryCatalog({
    ...client, listModelIntegrations: async () => { throw new Error("fixture network failure") },
  }, "admin-test-key", loadCatalog, [{ id, name: id, config: { pricingTargets: [{ target: "openai/model-a", cost }], cost } }])
  assert.deepEqual(direct?.config.cost, cost)
  assert.deepEqual(direct?.config.limit, limit)
  assert.deepEqual(virtual?.config.pricingTargets, [])
  assert.equal(virtual?.config.cost, undefined)
})


function concrete(account: string, accountType: string, manifest: { name: string; type?: string; model_id?: string; foundation_model?: string; cost?: unknown }) {
  return { providerAccount: { manifest: { name: account, type: `provider-account/${accountType}` } }, manifest }
}

function openAiTarget(model: string) {
  return concrete("openai", "openai", { name: model, model_id: model })
}

function identity(provider: string, hint: string, account: string, manifestModelId: string, foundationModel: string | null = null) {
  return { provider, hint, account, manifestModelId, foundationModel, nativeId: foundationModel ?? manifestModelId }
}

for (const [accountType, type, deploymentId] of [
  ["azure-openai", "integration/model/azure-openai", "prod-eastus-01"],
  ["azure-openai", "integration/model/azure-openai", "gpt-4o"],
  ["microsoft-foundry", undefined, "gpt-4o"],
  ["openai", "integration/model/microsoft-foundry", "prod-eastus-01"],
] as const) {
  test(`prices ${accountType} ${type ?? "without a model discriminator"} deployment ${deploymentId} by its foundation model`, async () => {
    const id = "azure-prod/gpt-4o"
    const { client } = fixture([{ id }, { id: "routes/chat" }], [
      concrete("azure-prod", accountType, { name: "gpt-4o", type, model_id: deploymentId, foundation_model: "gpt-4o-mini" }),
      integration("chat", [{ target: id }]),
    ])
    const models = await planTrueFoundryCatalog(client, "admin-test-key", async () => realProviders)
    for (const model of models) {
      assert.deepEqual(model.config.cost, { input: 0.15, output: 0.60, cache_read: 0.075 })
      assert.deepEqual(model.config.modalities, { input: ["text", "image", "pdf"], output: ["text"] })
      assert.ok(model.config.limit)
    }
    assert.deepEqual(models[1]?.config.pricingTargets, [{ target: id, sources: [{ provider: "azure", model: "gpt-4o-mini" }], cost: models[0]?.config.cost,
      pricingIdentity: identity("azure", type?.split("/").at(-1) ?? accountType, "azure-prod", deploymentId, "gpt-4o-mini") }])
  })
}

for (const deploymentId of ["prod-eastus-01", "gpt-4o"]) {
  test(`Azure deployment ${deploymentId} without a foundation model cannot verify public pricing`, async () => {
    const id = "azure-prod/custom-deploy"
    const routeId = "routes/chat"
    const inventory = [{ id }, virtualRow(routeId)]
    const model = (manifestCost?: unknown) => concrete("azure-prod", "azure-openai", {
      name: "custom-deploy", type: "integration/model/azure-openai", model_id: deploymentId, foundation_model: " ", cost: manifestCost,
    })
    const route = integration("chat", [{ target: id }])
    const oldRate = { input: 2.50, output: 10, cache_read: 1.25 }
    const legacy = { id, name: id, config: { id, name: id, cost: oldRate } }
    const previous = { ...legacy, config: { ...legacy.config, pricingProvenance: "integration", pricingVerifiedAt: 1000,
      pricingIdentity: identity("azure", "azure-openai", "azure-prod", deploymentId) } }
    const healthy = fixture(inventory, [model(), route]).client
    const denied = fixture(inventory, [], 403).client
    for (const [client, load, prior] of [[healthy, async () => realProviders, [legacy]],
      [healthy, async () => [], [previous]], [denied, async () => [], [previous]]] as const) {
      const [direct, routed] = await planTrueFoundryCatalog(client, "admin-test-key", load, prior, () => 1001)
      for (const entry of [direct, routed]) {
        assert.equal(entry?.config.cost, undefined)
        assert.equal(entry?.config.pricingVerifiedAt, undefined)
      }
      if (client === healthy) assert.deepEqual(routed?.config.pricingTargets, [{ target: id, sources: [], cost: null }])
    }
    const [direct, routed] = await planTrueFoundryCatalog(fixture(inventory, [model({ metric: "per_1000_tokens", value: { input: 0.01, output: 0.02 } }), route]).client,
      "admin-test-key", async () => realProviders)
    assert.deepEqual(direct?.config.privatePricing, { cost: { input: 10, output: 20 } })
    assert.deepEqual(routed?.config.pricingTargets, [{ target: id, sources: [], pricingSource: "provider_manifest", privatePricing: direct?.config.privatePricing }])
  })
}

for (const [provider, model_id] of [
  ["vertex", "claude-sonnet-5-5"],
  ["bedrock", "arn:aws:bedrock:us-east-1:000000000000:inference-profile/example"],
  ["bedrock", undefined],
] as const) {
  test(`${provider} preserves capabilities without borrowing a rate for ${model_id ?? "a missing native ID"}`, async () => {
    const name = "claude-sonnet-5-5"
    const account = "anthropic-prod"
    const id = `${account}/${name}`
    const { client } = fixture([{ id }, { id: "routes/chat" }], [
      concrete(account, provider, { name, type: `integration/model/${provider}`, model_id }),
      integration("chat", [{ target: id }]),
    ])
    const [direct, route] = await planTrueFoundryCatalog(client, "admin-test-key", async () => realProviders)
    assert.ok(realCatalog.anthropic?.models[name]?.cost)
    for (const model of [direct, route]) {
      assert.equal(model?.config.cost, undefined)
      assert.deepEqual(model?.config.modalities, { input: ["text", "image", "pdf"], output: ["text"] })
      assert.ok(model?.config.limit)
    }
    assert.deepEqual(route?.config.pricingTargets, [{ target: id, sources: [], cost: null }])
  })
}

for (const failure of [403, "timeout"] as const) {
  test(`cold-start discovery ${failure} leaves unverified aliases selectable and unpriced`, async (t) => {
    const selectedModel = "routes/gpt-5.4"
    const markedVirtual = "routes/marked"
    const { client } = fixture([{ id: selectedModel, owned_by: "routes" }, virtualRow(markedVirtual)], [], failure)
    const warning = t.mock.method(console, "warn", () => {})
    const expected = failure === 403 ? { reason: "http_error", httpStatus: 403 } : { reason: "timeout" }
    assert.deepEqual(await client.listModelIntegrations("admin-test-key"), { status: "unavailable", ...expected })
    const models = await planTrueFoundryCatalog(client, "admin-test-key", async () => realProviders)
    assert.deepEqual(models.map(({ id }) => id), [selectedModel, markedVirtual])
    for (const { config } of models) assert.equal(config.cost, undefined)
    assert.deepEqual(models[0]?.config.modalities, { input: ["text", "image", "pdf"], output: ["text"] })
    assert.deepEqual(models[1]?.config.pricingTargets, [])
    assert.deepEqual(warning.mock.calls.map(({ arguments: [, detail] }) => detail), [{
      reason: "discovery_unavailable", detail: expected.reason, httpStatus: "httpStatus" in expected ? expected.httpStatus : undefined,
    }])
  })
}

test("duplicate direct IDs are unpriced and not classified as broken virtual routes", async (t) => {
  const id = "openai/gpt-4o"
  const entries = ["gpt-4o", "gpt-4o-mini"].map((model_id) => concrete("openai", "openai", {
    name: "gpt-4o", type: "integration/model/openai", model_id,
  }))
  const { client } = fixture([{ id }], entries)
  const warning = t.mock.method(console, "warn", () => {})
  const [model] = await planTrueFoundryCatalog(client, "admin-test-key", async () => realProviders)
  assert.equal(model?.id, id)
  assert.equal(model?.config.cost, undefined)
  assert.equal(model?.config.pricingTargets, undefined)
  assert.deepEqual(warning.mock.calls.map(({ arguments: [, detail] }) => detail), [{ reason: "duplicate_integration_id" }])
})


test("healthy integration discovery does not reuse a cached Azure deployment price when catalog pricing cannot be verified", async () => {
  const id = "azure-prod/gpt-4o"
  const { client } = fixture([{ id }], [concrete("azure-prod", "azure-openai", {
    name: "gpt-4o", type: "integration/model/azure-openai", model_id: "gpt-4o", foundation_model: "gpt-4o-mini",
  })])
  const modalities = { input: ["text", "image", "pdf"], output: ["text"] }
  const [model] = await planTrueFoundryCatalog(client, "admin-test-key", async () => [], [{
    id, name: id, config: { cost: { input: 2.50, output: 10 }, limit, modalities },
  }])
  assert.equal(model?.config.cost, undefined)
  assert.deepEqual(model?.config.limit, limit)
  assert.deepEqual(model?.config.modalities, modalities)
})


for (const status of [403, 200]) {
  test(`discovery HTTP ${status} cannot reuse an unverified cached price on an unjoined model`, async () => {
    const id = "routes/gpt-5.4"
    const { client } = fixture([{ id, owned_by: "routes" }], [], status)
    for (const previous of [[], [{ id, name: id, config: { cost, limit } }]]) {
      const [model] = await planTrueFoundryCatalog(client, "admin-test-key", async () => realProviders, previous)
      assert.equal(model?.id, id)
      assert.equal(model?.config.cost, undefined)
      assert.equal(model?.config.pricingProvenance, undefined)
      assert.ok(model?.config.limit)
    }
  })
}

test("an unavailable model integration lookup preserves verified cached pricing only", async () => {
  const directId = "model-account/sonnet"
  const virtualId = "routes/chat"
  const { client } = fixture([{ id: directId }, { id: virtualId }], [
    concrete("model-account", "anthropic", { name: "sonnet", type: "integration/model/anthropic", model_id: "claude-sonnet-5-5" }),
    integration("chat", [{ target: directId }]),
  ])
  const previous = await planTrueFoundryCatalog(client, "admin-test-key", async () => realProviders)
  assert.deepEqual(previous.map((model) => model.config.pricingProvenance), ["integration", "integration"])
  const failed = fixture([{ id: directId }, { id: virtualId }], [], 403)
  const now = Date.now()
  const within = await planTrueFoundryCatalog(failed.client, "admin-test-key", async () => [], previous, () => now)
  assert.deepEqual(within, previous.map((model) => ({ ...model, config: { ...model.config, pricingDegraded: true } })))
  const expired = await planTrueFoundryCatalog(failed.client, "admin-test-key", async () => [], previous, () => now + 86_400_000)
  assert.deepEqual(expired.map(({ config }) => config.cost), [undefined, undefined])
  assert.deepEqual(expired[1]?.config.pricingTargets, [])
})

test("degraded discovery prices only exact OpenAI and Anthropic first-party IDs", async () => {
  const ids = ["openai-main/gpt-4o", "anthropic-main/claude-sonnet-5-5", "openai-main/gpt-4o-1900-01-01", "routes/gpt-4o", "azure-openai/gpt-4o", "openai-azure/gpt-4o", "bedrock/claude-sonnet-5-5", "vertex/claude-sonnet-5-5", "openai-virtual/gpt-4o"]
  const { client } = fixture(ids.map((id) => id.startsWith("openai-virtual/") ? virtualRow(id) : { id }), [], 403)
  const { catalog, discoveryWarning } = await planCatalog(client, "admin-test-key", async () => realProviders)
  assert.deepEqual(catalog.filter(({ config }) => config.cost != null).map(({ id }) => id), ids.slice(0, 2).sort())
  assert.ok(catalog.every(({ config }) => config.pricingProvenance === (config.cost == null ? undefined : "first_party")))
  assert.equal(discoveryWarning, "TrueFoundry denied model integration reads (403). Ask your tenant admin to restore read access for this virtual account, then click Sync.")
})


for (const [label, rows] of [
  ["an empty integration list", []],
  ["integration rows without provider accounts", [
    { manifest: { name: "gpt-4o", type: "integration/model/openai", model_id: "gpt-4o" } },
    { manifest: { name: "gpt-5.4", type: "integration/model/virtual", routing_config: { type: "latency-based-routing", load_balance_targets: [{ target: "openai-main/gpt-4o" }] } } },
  ]],
] as const) {
  test(`healthy discovery with ${label} prices exact first-party IDs and warns about unjoined models`, async () => {
    const models = [{ id: "openai-main/gpt-4o" }, { id: "routes/gpt-5.4", owned_by: "routes" }]
    const healthy = fixture(models, [...rows])
    const denied = fixture(models, [], 403)
    const [available, unavailable] = await Promise.all([healthy, denied].map(({ client }) => planCatalog(client, "admin-test-key", async () => realProviders)))
    assert.deepEqual(available.catalog.map(({ id }) => id), models.map(({ id }) => id))
    assert.equal(available.catalog[1]?.config.cost, undefined)
    assert.deepEqual(available.catalog[0]?.config.cost, realCatalog.openai?.models["gpt-4o"]?.cost)
    assert.ok(available.catalog[0]?.config.cost)
    assert.deepEqual(available.catalog, unavailable.catalog)
    assert.equal(available.discoveryWarning, "2 models were not found in TrueFoundry's integration list. 1 model has no verified upfront price.")
  })
}

test("private manifest prices take precedence and never enter served model configs", async () => {
  const privateSchedule = { metric: "per_1000_tokens", value: { input: 0, output: 0.012, cache_read: 0.004, cache_write: 0.015 } }
  const rows = [
    concrete("azure", "azure-openai", { name: "deployment", model_id: "unlisted-deployment", cost: privateSchedule }),
    concrete("openai", "openai", { name: "private", model_id: "model-a", cost: privateSchedule }),
    concrete("openai", "openai", { name: "public", model_id: "model-a", cost: { metric: "public_cost" } }),
    concrete("openai", "openai", { name: "tiered", model_id: "model-a", cost: { ...privateSchedule, value: { ...privateSchedule.value, input_tiers: [{ input: 0.01 }] } } }),
    integration("private", [{ target: "openai/private" }, { target: "azure/deployment" }]),
  ]
  const { client } = fixture(["azure/deployment", "openai/private", "openai/public", "openai/tiered", "routes/private"].map((id) => ({ id })), rows)
  const { catalog: discovered } = await planCatalog(client, "admin-test-key", async () => catalog, [], () => 1000)
  const byId = new Map(discovered.map(({ id, config }) => [id, config]))
  const privatePricing = { cost: { input: 0, output: 12, cache_read: 4, cache_write: 15 } }
  assert.deepEqual(byId.get("azure/deployment")?.privatePricing, privatePricing)
  assert.deepEqual(byId.get("openai/private")?.privatePricing, privatePricing)
  assert.equal(byId.get("openai/private")?.pricingVerifiedAt, 1000)
  assert.equal(byId.get("openai/private")?.cost, undefined)
  assert.deepEqual(byId.get("openai/public")?.cost, cost)
  assert.equal(byId.get("openai/tiered")?.cost, undefined)
  assert.equal(byId.get("openai/tiered")?.privatePricing, undefined)
  assert.deepEqual(byId.get("routes/private")?.pricingTargets, [
    { target: "openai/private", sources: [{ provider: "openai", model: "model-a" }], privatePricing, pricingSource: "provider_manifest" },
    { target: "azure/deployment", sources: [], privatePricing, pricingSource: "provider_manifest" },
  ])
  for (const model of discovered) {
    for (const tracking of [true, false]) {
      const served = servedTrueFoundryModel(model, tracking).config
      assert.doesNotMatch(JSON.stringify(served), /privatePricing|pricingIdentity|pricingIdentities|pricingVerifiedAt|pricingTargets|pricingProvenance/)
      if (model.id !== "openai/public" || !tracking) assert.equal(served.cost, undefined)
    }
  }
})

test("unsafe or undocumented private schedules never fall back to the exact public model", async () => {
  const id = "openai/private"
  const route = "routes/private"
  const flat = (value: Record<string, unknown>) => ({ metric: "per_1000_tokens", value })
  for (const schedule of [
    flat({ input: 1e13, output: 0 }), flat({ input: Number.MAX_VALUE, output: 0 }),
    flat({ input: 0, output: 1e10 }), flat({ input: 0, output: 0, cache_read: 1e10 }),
    flat({ input: 0, output: 0, cache_write: 1e10 }), flat({ input: 0, output: -1 }),
    flat({ input: 0, output: "0" }), flat({ input: 0, output: Number.NaN }),
    flat({ input: 0, output: 1, input_tiers: [{ above: 1, input: 0 }] }),
    ...["per_1m_tokens", "per_million_tokens", "unknown"].map((metric) => ({ metric, value: { input: 0, output: 1 } })),
    { metric: "public_cost", value: { input: 1, output: 2 } },
  ]) {
    const { client } = fixture([{ id }, virtualRow(route)], [
      concrete("openai", "openai", { name: "private", model_id: "model-a", cost: schedule }),
      integration("private", [{ target: id }, { target: "openai/model-b" }]),
    ])
    const [direct, routed] = await planTrueFoundryCatalog(client, "admin-test-key", loadCatalog)
    assert.equal(direct?.config.pricingSource, "private_unsupported")
    for (const model of [direct, routed]) {
      assert.equal(model?.config.cost, undefined)
      assert.equal(model?.config.privatePricing, undefined)
      assert.equal(model && servedTrueFoundryModel(model, true).config.cost, undefined)
    }
  }
  const { client } = fixture([{ id }], [concrete("openai", "openai", { name: "private", model_id: "model-a", cost: flat({ input: 0, output: 0, input_tiers: [], cache_read: null }) })])
  const [free] = await planTrueFoundryCatalog(client, "admin-test-key", loadCatalog)
  assert.deepEqual(free?.config.privatePricing, { cost: { input: 0, output: 0 } })
})

const realCatalogV2: unknown = JSON.parse(readFileSync(new URL("../../gateway/src/models/base-v2.json", import.meta.url), "utf8"))
function catalogField(value: unknown, ...keys: string[]): unknown {
  let entry = value
  for (const key of keys) entry = typeof entry === "object" && entry !== null ? Object.getOwnPropertyDescriptor(entry, key)?.value : undefined
  return entry
}

for (const [nativeId, input, output] of [
  ["mistral.devstral-2-123b", 0.40, 2.00],
  ["minimax.minimax-m2.5", 0.30, 1.20],
  ["qwen.qwen3-235b-a22b-2507-v1:0", 0.22, 0.88],
  ["qwen.qwen3-32b-v1:0", 0.15, 0.60],
  ["qwen.qwen3-vl-235b-a22b", 0.53, 2.66],
] as const) {
  test(`pins the exact public Bedrock input/output rate for ${nativeId}`, async () => {
    const v1 = realCatalog["amazon-bedrock"]?.models[nativeId]?.cost
    assert.equal(catalogField(v1, "input"), input)
    assert.equal(catalogField(v1, "output"), output)
    for (const [direction, rate] of [["input", input], ["output", output]] as const) {
      assert.equal(catalogField(realCatalogV2, "amazon-bedrock", "models", nativeId, "cost", "text", direction, "price"), rate)
    }
    const model = "fixture/opaque-alias"
    const target = "routes/pinned"
    for (const [provider, native, expected] of [
      ["aws-bedrock", nativeId, v1], ["aws-bedrock", `eu.${nativeId}`, undefined],
      ["aws-bedrock", nativeId.toUpperCase(), undefined], ["openrouter", nativeId, undefined],
    ] as const) {
      const join = concrete("fixture", provider, { name: "opaque-alias", model_id: native })
      const { client } = fixture([{ id: model }, virtualRow(target)], [join, integration("pinned", [{ target: model }])])
      const planned = await planTrueFoundryCatalog(client, "admin-test-key", async () => realProviders)
      for (const row of planned) assert.deepEqual(row.config.cost, expected, `${row.id}: ${provider}/${native}`)
    }
  })
}

test("unjoined opaque and Bedrock targets cannot borrow an OpenRouter collision", async () => {
  const native = "qwen/qwen3-32b"
  assert.deepEqual(realCatalog.openrouter?.models[native]?.cost, { input: 0.08, output: 0.28 })
  const { client } = fixture([virtualRow("routes/pinned"), { id: "bedrock/qwen.qwen3-32b-v1:0" }], [
    integration("pinned", [{ target: `tenant-opaque/${native}` }, { target: `aws-bedrock/${native}` }]),
  ])
  const planned = await planTrueFoundryCatalog(client, "admin-test-key", async () => realProviders)
  assert.ok(planned.every(({ config }) => config.cost === undefined))
  assert.deepEqual(planned[1]?.config.pricingTargets, [
    { target: `tenant-opaque/${native}`, cost: null, sources: [] }, { target: `aws-bedrock/${native}`, cost: null, sources: [] },
  ])
})

function gatewayPricing(rows: Awaited<ReturnType<typeof planTrueFoundryCatalog>>, id: string, now: number) {
  return trueFoundryRequestPricing({ truefoundry: { upstream: reloadRows(rows), catalog: [] } }, id, { cost }, now)
}

function reloadRows(rows: Awaited<ReturnType<typeof planTrueFoundryCatalog>>): Awaited<ReturnType<typeof planTrueFoundryCatalog>> {
  return JSON.parse(JSON.stringify(rows))
}

function canAdmit(id: string, pricing: PricingCatalog) {
  return isGatewayUsageAccountable({ providerId: "truefoundry", modelId: id, protocol: "openai_chat",
    upstreamOrigin: gatewayBaseUrl, upstreamPath: "/chat/completions", deferred: false }, pricing)
}

async function receipt(id: string, pricing: PricingCatalog, reportedUsd: number | null, resolvedModel?: string) {
  const rows: GatewayRequestLogRow[] = []
  const recorder = createRequestLogRecorder({
    insertRequestLog: async () => {}, updateRequestLog: async (row) => { rows.push(row); return true },
    reporter: { request: () => {}, handledError: () => {} },
  })
  recorder.start({
    identity: { kind: "gateway", keySource: "member", gatewayKeyId: createDenTypeId("gatewayKey"), organizationId: createDenTypeId("organization"), orgMembershipId: createDenTypeId("member") },
    openworkRequestId: "fixture-pricing", route: "org_provider", protocol: "openai_chat", upstreamProviderId: "truefoundry",
    upstreamHost: "gateway.example.com", upstreamPath: "/chat/completions", method: "POST", requestedModel: id, upstreamModel: id,
    stream: false, pricing, spendTracking: true,
  })
  recorder.setUsage({ inputTokens: 1000, outputTokens: 200, upstreamModel: id, usageSource: "json", costUsd: reportedUsd })
  await recorder.finish({ status: 200, outcome: "ok", resolvedModel })
  return { cost: rows[0]?.cost_micro_usd, source: rows[0]?.metadata?.cost_source }
}

test("an exact-name route target requires a concrete join even when both catalogs publish the same native ID", async () => {
  const id = "routes/exact"
  const native = "qwen.qwen3-32b-v1:0"
  const target = `aws-bedrock/${native}`
  const bedrockRate = { input: 0.15, output: 0.6 }
  const publication = [
    { ...catalog[0]!, id: "amazon-bedrock", models: [{ id: native, name: native, config: { cost: bedrockRate } }] },
    { ...catalog[0]!, id: "openrouter", models: [{ id: native, name: native, config: { cost: { input: 0.08, output: 0.28 } } }] },
  ]
  const route = integration("exact", [{ target }])
  const inventory = [virtualRow(id)]
  const oldRoute = { id, name: id, config: { pricingProvenance: "integration", pricingVerifiedAt: 1000, cost: bedrockRate,
    pricingTargets: [{ target, sources: [{ provider: "amazon-bedrock", model: native }], cost: bedrockRate }] } }
  assert.equal(canAdmit(id, gatewayPricing([oldRoute], id, 1001)), false)
  const unjoined = await planTrueFoundryCatalog(fixture(inventory, [route]).client, "admin-test-key", async () => publication)
  assert.equal(unjoined[0]?.config.cost, undefined)
  assert.equal(canAdmit(id, gatewayPricing(unjoined, id, 1001)), false)
  const joined = await planTrueFoundryCatalog(fixture(inventory, [route, concrete("aws-bedrock", "aws-bedrock", { name: native, model_id: native })]).client,
    "admin-test-key", async () => publication)
  assert.deepEqual(joined[0]?.config.cost, bedrockRate)
  assert.deepEqual(await receipt(id, gatewayPricing(joined, id, 1001), null), { cost: 270, source: "catalog_estimate" })
})

for (const failure of [403, "timeout"] as const) {
  test(`management ${failure} removes retired or repriced route targets without admitting a partial route`, async () => {
    const id = "routes/cached"
    const routeRate = { ...cost, cache_read: 0.5 }
    const priced = { ...catalog[0]!, models: catalog[0]!.models.map((model) => ({ ...model, config: { ...model.config, cost: routeRate } })) }
    const inventory = [virtualRow(id)]
    const targets = ["openai/model-a", "openai/model-b"]
    const route = integration("cached", targets.map((target) => ({ target })))
    const complete = fixture(inventory, [route, openAiTarget("model-a"), openAiTarget("model-b")]).client
    const unavailable = fixture(inventory, [], failure).client
    const old = await planTrueFoundryCatalog(complete, "admin-test-key", async () => [priced], [], () => 1000)
    assert.deepEqual(old[0]?.config.cost, routeRate)
    for (const [publication, retained] of [
      [[priced], true],
      [[{ ...priced, models: priced.models.filter(({ id }) => id === "model-a") }], false],
      [[{ ...priced, models: priced.models.map((model) => model.id === "model-a" ? model : { ...model, config: { ...model.config, cost: { ...routeRate, cache_read: 0.9 } } }) }], false],
      [[{ ...priced, models: [priced.models[0]!, ...priced.models] }], false],
    ] as const) {
      const next = await planTrueFoundryCatalog(unavailable, "admin-test-key", async () => publication, reloadRows(old), () => 1001)
      assert.equal(next[0]?.config.pricingVerifiedAt, 1000)
      assert.deepEqual(next[0]?.config.cost, retained ? routeRate : undefined)
      const pricing = gatewayPricing(next, id, 1001)
      assert.equal(canAdmit(id, pricing), retained)
      const duplicated = publication[0].models.length === 3
      for (const target of duplicated ? [targets[0]!] : [targets[1]!]) {
        assert.equal((await receipt(id, pricing, null, target)).cost, retained ? 1400 : null)
      }
      if (!retained && !duplicated) assert.equal((await receipt(id, pricing, null, targets[0])).cost, 1400)
    }
  })
}

test("an explicit private route tariff suppresses the otherwise uniform public target and survives degraded syncs", async () => {
  const id = "routes/private-tariff"
  const directId = "openai/private-direct"
  const route = integration("private-tariff", [{ target: "openai/model-a" }, { target: "openai/model-b" }])
  const inventory = [virtualRow(id), { id: directId }]
  const joins = [openAiTarget("model-a"), openAiTarget("model-b")]
  for (const tariff of [{ metric: "per_million_tokens", value: { input: 7, output: 9 } }, { metric: "per_1000_tokens", value: { input: 0.1, output: 0.2 } }]) {
    const privateRoute = { ...route, manifest: { ...route.manifest, cost: tariff } }
    const direct = concrete("openai", "openai", { name: "private-direct", model_id: "model-a", cost: { metric: "per_million_tokens", value: { input: 7, output: 9 } } })
    const first = await planCatalog(fixture(inventory, [privateRoute, ...joins, direct]).client, "admin-test-key", loadCatalog, [], () => 1000)
    const denied = await planCatalog(fixture(inventory, [], 403).client, "admin-test-key", loadCatalog, reloadRows(first.catalog), () => 1001)
    const partial = await planCatalog(fixture(inventory, [route, ...joins]).client, "admin-test-key", loadCatalog, reloadRows(denied.catalog), () => 1002)
    for (const plan of [first, denied, partial]) {
      assert.match(plan.discoveryWarning ?? "", /unsupported private tariff/)
      for (const selected of [id, directId]) {
        const model = plan.catalog.find((entry) => entry.id === selected)!
        assert.equal(model.config.cost, undefined)
        assert.doesNotMatch(JSON.stringify(servedTrueFoundryModel(model, true)), /routePricingUnsupported|privatePricing|pricingTargets|pricingIdentity|"cost"/)
        const pricing = gatewayPricing(plan.catalog, selected, 1002)
        assert.equal(canAdmit(selected, pricing), false)
        const target = selected === id ? "openai/model-a" : undefined
        assert.deepEqual(await receipt(selected, pricing, null, target), { cost: null, source: "unknown" })
        assert.deepEqual(await receipt(selected, pricing, 0, target), { cost: 0, source: "upstream" })
      }
    }
    const publicRoute = { ...route, manifest: { ...route.manifest, cost: { metric: "public_cost" } } }
    const recovered = await planTrueFoundryCatalog(fixture(inventory, [publicRoute, ...joins]).client, "admin-test-key", loadCatalog, partial.catalog)
    assert.equal(canAdmit(id, gatewayPricing(recovered, id, 1003)), true)
  }
})

test("legacy private route targets stay unpriced before sync and through management failures until a live tariff check", async () => {
  const id = "routes/legacy-private"
  const target = "openai/model-a"
  const route = integration("legacy-private", [{ target }])
  const inventory = [virtualRow(id)]
  const privateTarget = concrete("openai", "openai", { name: "model-a", model_id: "model-a",
    cost: { metric: "per_1000_tokens", value: { input: 0.001, output: 0.002 } } })
  const unsupportedRoute = { ...route, manifest: { ...route.manifest, cost: { metric: "per_million_tokens", value: { input: 7, output: 9 } } } }
  const legacy = [{ id, name: id, config: { pricingProvenance: "integration", pricingVerifiedAt: 1000,
    pricingTargets: [{ target, pricingSource: "provider_manifest", privatePricing: { cost: { input: 1, output: 2 } } }] } }]
  const unavailableCatalog = async () => []

  async function assertBlocked(rows: typeof legacy | Awaited<ReturnType<typeof planTrueFoundryCatalog>>, now: number) {
    const pricing = gatewayPricing(rows, id, now)
    assert.equal(canAdmit(id, pricing), false)
    assert.deepEqual(await receipt(id, pricing, null, target), { cost: null, source: "unknown" })
    assert.deepEqual(await receipt(id, pricing, 0, target), { cost: 0, source: "upstream" })
  }

  await assertBlocked(legacy, 1000)
  for (const failure of ["timeout", 403] as const) {
    const unavailable = fixture(inventory, [], failure).client
    const afterFailure = await planTrueFoundryCatalog(unavailable, "admin-test-key", unavailableCatalog, reloadRows(legacy), () => 1001)
    await assertBlocked(afterFailure, 1002)
    assert.deepEqual(afterFailure[0]?.config.pricingTargets, [])
    assert.deepEqual(afterFailure[0]?.config.privateTargetHistory, [{ target, aliases: [], pricingSource: "provider_manifest" }])
    assert.equal(afterFailure[0]?.config.routeTariffCheckVersion, undefined)
    assert.doesNotMatch(JSON.stringify(afterFailure), /privatePricing/)

    const rejected = await planTrueFoundryCatalog(fixture(inventory, [unsupportedRoute, privateTarget]).client, "admin-test-key",
      unavailableCatalog, reloadRows(afterFailure), () => 1003)
    assert.equal(rejected[0]?.config.routePricingUnsupported, true)
    assert.equal(rejected[0]?.config.routeTariffCheckVersion, undefined)
    await assertBlocked(rejected, 1004)

    const publicRoute = { ...route, manifest: { ...route.manifest, cost: { metric: "public_cost" } } }
    const validated = await planTrueFoundryCatalog(fixture(inventory, [publicRoute, privateTarget]).client, "admin-test-key",
      unavailableCatalog, reloadRows(rejected), () => 1005)
    const model = validated[0]!
    assert.equal(model.config.routeTariffCheckVersion, TRUEFOUNDRY_ROUTE_TARIFF_CHECK_VERSION)
    assert.doesNotMatch(JSON.stringify(servedTrueFoundryModel(model, true)), /routeTariffCheckVersion|privatePricing|pricingTargets|"cost"/)
    const checked = gatewayPricing(validated, id, 1005)
    assert.equal(canAdmit(id, checked), true)
    assert.deepEqual(await receipt(id, checked, null, target), { cost: 1400, source: "provider_manifest" })

    const validatedCache = await planTrueFoundryCatalog(unavailable, "admin-test-key", unavailableCatalog, reloadRows(validated), () => 1006)
    assert.equal(validatedCache[0]?.config.routeTariffCheckVersion, TRUEFOUNDRY_ROUTE_TARIFF_CHECK_VERSION)
    assert.equal(validatedCache[0]?.config.pricingVerifiedAt, 1005)
    assert.equal(canAdmit(id, gatewayPricing(validatedCache, id, 1007)), true)
  }
})

test("a public catalog outage only keeps recent pricing for an identical live Azure foundation join", async () => {
  const id = "azure/deployment"
  const clientFor = (foundation_model: string, model_id = "deployment") => fixture([{ id }], [
    concrete("azure", "azure-openai", { name: "deployment", model_id, foundation_model }),
  ]).client
  const stamp = 1000
  const healthy = await planCatalog(clientFor("gpt-4o"), "admin-test-key", async () => realProviders, [], () => stamp)
  const unavailable = async () => { throw new DOMException("Catalog timed out", "TimeoutError") }
  const same = await planCatalog(clientFor("gpt-4o"), "admin-test-key", unavailable, healthy.catalog, () => stamp + 86_399_999)
  assert.deepEqual(same.catalog[0]?.config.cost, healthy.catalog[0]?.config.cost)
  assert.ok(same.catalog[0]?.config.cost)
  assert.equal(same.catalog[0]?.config.pricingProvenance, "integration")
  assert.equal(same.catalog[0]?.config.pricingVerifiedAt, stamp)
  assert.equal(same.catalog[0]?.config.pricingDegraded, true)
  assert.match(same.discoveryWarning ?? "", /Public model pricing could not be refreshed/)
  for (const [native, at] of [["gpt-4o-mini", stamp + 1], ["gpt-4o", stamp + 86_400_000]] as const) {
    const result = await planCatalog(clientFor(native), "admin-test-key", unavailable, healthy.catalog, () => at)
    assert.equal(result.catalog[0]?.config.cost, undefined)
  }
  const renamed = await planCatalog(clientFor("gpt-4o", "new-deployment"), "admin-test-key", unavailable, healthy.catalog, () => stamp + 1)
  assert.equal(renamed.catalog[0]?.config.cost, undefined)
  const empty = await planCatalog(clientFor("gpt-4o"), "admin-test-key", async () => [], healthy.catalog, () => stamp + 1)
  assert.deepEqual(empty.catalog[0]?.config.cost, healthy.catalog[0]?.config.cost)
  assert.equal(empty.catalog[0]?.config.pricingVerifiedAt, stamp)
  assert.equal(empty.catalog[0]?.config.pricingDegraded, true)
  assert.match(empty.discoveryWarning ?? "", /Public model pricing could not be refreshed/)
})

// Byte-identical upstream JSON emitted by the original direct writers for a
// Bedrock fixture with context 32768, output 8192 and cost 0.15/0.60. Generated
// by executing each pinned writer, not by stripping fields from a current row.
const historicalDirect = '[{"id":"aws-bedrock/qwen.qwen3-32b-v1:0","name":"Qwen3 32B","config":{"tool_call":true,"modalities":{"input":["text"],"output":["text"]},"limit":{"context":32768,"output":8192},"cost":{"input":0.15,"output":0.6},"id":"aws-bedrock/qwen.qwen3-32b-v1:0","name":"Qwen3 32B"}}]'
const historicalWriters = [
  ["v0.18.74", "92db608624ef94ce9f7e5eee76e1f138661775ac", "trueFoundryCatalogModels"],
  ["v0.18.79", "06b12b4e7d54f434e443ac61c998729b5784a846", "planTrueFoundryCatalog"],
] as const

for (const [version, sha, writer] of historicalWriters) {
  test(`${version} first sync (${writer} at ${sha.slice(0, 10)}) uses only corroborated historical pricing`, async (t) => {
    const id = "aws-bedrock/qwen.qwen3-32b-v1:0"
    const native = "qwen.qwen3-32b-v1:0"
    const publicRate = { input: 0.15, output: 0.6 }
    const original = (): Awaited<ReturnType<typeof planTrueFoundryCatalog>> => JSON.parse(historicalDirect)
    const full = concrete("aws-bedrock", "aws-bedrock", { name: native, model_id: native })
    const inventory = [{ id }]
    for (const [state, fetcher] of [
      ["rejected", async () => { throw new Error("fixture catalog rejection") }],
      ["empty-200", async () => []],
      ["healthy", async () => realProviders],
    ] as const) {
      for (const [delivery, client] of [
        ["complete", fixture(inventory, [full]).client], ["403", fixture(inventory, [], 403).client],
        ["timeout", fixture(inventory, [], "timeout").client],
        ["partial", fixture(inventory, [concrete("unrelated", "aws-bedrock", { name: native, model_id: native })]).client],
      ] as const) {
        await t.test(`${state} catalog × ${delivery} management`, async () => {
          const at = 1000
          const pristine = original()
          assert.equal(JSON.stringify(pristine), historicalDirect)
          assert.equal(canAdmit(id, gatewayPricing(pristine, id, at)), false)
          const first = await planTrueFoundryCatalog(client, "admin-test-key", fetcher, pristine, () => at)
          const saved = reloadRows(first)
          const second = await planTrueFoundryCatalog(client, "admin-test-key", fetcher, saved, () => at + 1)
          for (const [rows, now] of [[saved, at], [second, at + 1]] as const) {
            const row = rows[0]!
            const verified = state === "healthy"
            const pricing = gatewayPricing(rows, id, now)
            assert.equal(canAdmit(id, pricing), verified)
            assert.deepEqual(row.config.cost, verified ? publicRate : undefined)
            assert.equal(row.config.pricingProvenance, verified ? delivery === "complete" ? "integration" : "legacy_corroborated" : undefined)
            assert.equal(row.config.pricingVerifiedAt, verified && delivery === "complete" ? now : undefined)
            assert.deepEqual(fieldCost(row.config.legacyPricingEvidence), verified ? undefined : publicRate)
            assert.equal(servedTrueFoundryModel(row, true).config.legacyPricingEvidence, undefined)
            assert.deepEqual(await receipt(id, pricing, null), verified ? { cost: 270, source: "catalog_estimate" } : { cost: null, source: "unknown" })
          }
          const recovered = await planTrueFoundryCatalog(client, "admin-test-key", async () => realProviders, reloadRows(second), () => at + 2)
          assert.deepEqual(recovered[0]?.config.cost, publicRate)
          assert.equal(recovered[0]?.config.legacyPricingEvidence, undefined)
        })
      }
    }
  })
}

test("real catalog loader classifies degraded refreshes without renewing prices or its success cache", async (t) => {
  const id = "aws-bedrock/qwen.qwen3-32b-v1:0"
  const nativeId = id.split("/")[1]!
  const publicRate = { input: 0.15, output: 0.60 }
  const stamp = 1_000_000
  let now = stamp
  t.mock.method(Date, "now", () => now)
  const publication = (models: Record<string, unknown>) => Response.json({ "amazon-bedrock": { models } })
  const healthy = () => publication({ [nativeId]: { cost: publicRate } })
  let respond = healthy
  const fetcher = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://models.openworklabs.com/api.json")
    assert.ok(init.signal instanceof AbortSignal)
    return respond()
  })
  const join = concrete("aws-bedrock", "aws-bedrock", { name: nativeId, model_id: nativeId })
  const complete = fixture([{ id }], [join]).client
  const partial = fixture([{ id }], [concrete("other", "aws-bedrock", { name: nativeId, model_id: nativeId })]).client
  const denied = fixture([{ id }], [], 403).client
  const timedOut = fixture([{ id }], [], "timeout").client
  const changed = fixture([{ id }], [concrete("aws-bedrock", "aws-bedrock", { name: nativeId, model_id: `eu.${nativeId}` })]).client
  const sync = (client: typeof complete, previous: Parameters<typeof planCatalog>[3] = []) =>
    planCatalog(client, "admin-test-key", getModelsDevCatalogProviders, previous)
  const saved = (await sync(complete)).catalog
  assert.equal(saved[0]?.config.pricingVerifiedAt, stamp)
  assert.deepEqual(saved[0]?.config.cost, publicRate)
  // Both old direct writers used this shape; neither stored integration identity or time.
  const old = [{ id, name: "Qwen3 32B", config: { id, name: "Qwen3 32B", limit, tool_call: true, cost: publicRate } }]
  const reload = (rows: typeof saved): typeof saved => JSON.parse(JSON.stringify(rows))

  for (const broken of [
    () => new Response(null, { status: 503 }),
    () => { throw new DOMException("fixture timeout", "TimeoutError") },
    () => new Response("{invalid"),
    () => Response.json({}),
    () => publication({}),
    () => publication({ [nativeId]: { cost: { input: "invalid", output: 2 } } }),
  ]) {
    respond = broken
    now = stamp + 86_399_998
    for (const client of [complete, denied, timedOut, partial, changed]) {
      const allowReuse = client === complete || client === denied || client === timedOut
      const calls = fetcher.mock.callCount()
      const first = await sync(client, reload(saved))
      assert.match(first.discoveryWarning ?? "", /Public model pricing could not be refreshed/)
      assert.deepEqual(first.catalog[0]?.config.cost, allowReuse ? publicRate : undefined)
      assert.equal(first.catalog[0]?.config.pricingVerifiedAt, allowReuse ? stamp : undefined)
      const legacy = await sync(client, reload(old))
      const stored = reload(legacy.catalog)[0]!
      assert.equal(stored.config.cost, undefined)
      assert.equal(stored.config.pricingVerifiedAt, undefined)
      assert.deepEqual(fieldCost(stored.config.legacyPricingEvidence), publicRate)
      assert.equal(servedTrueFoundryModel(stored, true).config.legacyPricingEvidence, undefined)
      const repeat = await sync(client, reload(first.catalog))
      assert.equal(repeat.catalog[0]?.config.pricingVerifiedAt, allowReuse ? stamp : undefined)
      assert.equal(fetcher.mock.callCount(), calls + 3)
      now = stamp + 86_400_000
      assert.equal((await sync(client, repeat.catalog)).catalog[0]?.config.cost, undefined)
      now = stamp + 86_399_998
    }
  }

  const quarantined = (await sync(partial, old)).catalog
  const changedQuarantine = (await sync(changed, old)).catalog
  respond = healthy
  for (const client of [complete, denied, timedOut, partial]) {
    const recovered = (await sync(client, reload(quarantined))).catalog[0]
    assert.deepEqual(recovered?.config.cost, publicRate)
    assert.equal(recovered?.config.legacyPricingEvidence, undefined)
    assert.equal(recovered?.config.pricingProvenance, client === complete ? "integration" : "legacy_corroborated")
    assert.equal(recovered?.config.pricingVerifiedAt, client === complete ? now : undefined)
  }
  assert.equal((await sync(partial, reload(changedQuarantine))).catalog[0]?.config.cost, undefined)
  now += 600_000
  respond = () => publication({ "other-model": { cost: publicRate } })
  for (const client of [complete, denied, timedOut, partial]) {
    const removed = await sync(client, saved)
    assert.equal(removed.catalog[0]?.config.cost, undefined)
    assert.doesNotMatch(removed.discoveryWarning ?? "", /Public model pricing could not be refreshed/)
    assert.equal((await sync(partial, removed.catalog)).catalog[0]?.config.cost, undefined)
  }
})

function fieldCost(value: unknown): unknown {
  return typeof value === "object" && value !== null && "cost" in value ? value.cost : undefined
}

test("harmless route metadata preserves pricing while unverified joined routes warn", async () => {
  const route = (name: string, overrides: Record<string, unknown>) => {
    const row = integration(name, [{ target: "openai/model-a", name: "Primary", description: "Fixture target", tags: ["demo"], metadata: { note: "ignored" } }])
    return { ...row, manifest: { ...row.manifest, routing_config: { ...row.manifest.routing_config, ...overrides } } }
  }
  const { client } = fixture(["metadata", "override", "unknown"].map((name) => virtualRow(`routes/${name}`)), [
    openAiTarget("model-a"),
    route("metadata", { description: "Demo route", metadata: { category: "example" }, tags: ["demo"] }),
    route("override", { default_target: "openai/model-b" }),
    route("unknown", { type: "custom-strategy" }),
  ])
  const result = await planCatalog(client, "admin-test-key", async () => catalog)
  assert.deepEqual(result.catalog.find(({ id }) => id === "routes/metadata")?.config.cost, cost)
  assert.equal(result.catalog.filter(({ config }) => config.cost == null).length, 2)
  assert.match(result.discoveryWarning ?? "", /2 joined virtual routes have no verified upfront price/)
})

for (const status of [403, "timeout", 200] as const) {
  test(`legacy exact regional pricing requires independent catalog corroboration (${status})`, async () => {
    const id = "aws-bedrock/eu.anthropic.claude-sonnet-5-5"
    const key = id.slice(id.indexOf("/") + 1)
    const regional = realCatalog["amazon-bedrock"]?.models[key]?.cost
    assert.ok(regional)
    const opaque = "routes/gpt-5.4"
    const azure = "azure/gpt-4o"
    const { client } = fixture([id, opaque, azure].map((id) => ({ id })), [], status)
    const previous = [id, opaque, azure].map((id) => ({ id, name: id, config: { cost: regional, limit } }))
    const result = await planTrueFoundryCatalog(client, "admin-test-key", async () => realProviders, previous)
    assert.deepEqual(result.find((item) => item.id === id)?.config.cost, regional)
    assert.equal(result.find((item) => item.id === id)?.config.pricingProvenance, "legacy_corroborated")
    assert.equal(result.find((item) => item.id === opaque)?.config.cost, undefined)
    assert.equal(result.find((item) => item.id === azure)?.config.cost, undefined)
    const mismatch = previous.map((model) => ({ ...model, config: { ...model.config, cost: { input: 123, output: 456 } } }))
    const rejected = await planTrueFoundryCatalog(client, "admin-test-key", async () => realProviders, mismatch)
    assert.equal(rejected.find((item) => item.id === id)?.config.cost, undefined)
  })
}


test("legacy evidence cannot supply stale cache rates or revive a known ambiguous alias", async () => {
  const id = "openai/model-a"
  const old = [{ id, name: id, config: { id, name: id, cost } }]
  const changed = [{ ...catalog[0]!, models: [{ id: "model-a", name: id, config: { cost: { ...cost, cache_read: 0.5 } } }] }]
  const missingJoin = fixture([{ id }], []).client
  const noCacheMatch = await planTrueFoundryCatalog(missingJoin, "admin-test-key", async () => changed, old)
  assert.equal(noCacheMatch[0]?.config.cost, undefined)
  assert.deepEqual(fieldCost(noCacheMatch[0]?.config.legacyPricingEvidence), cost)
  const duplicates = ["first", "second"].map((account) => {
    const row = concrete(account, "openai", { name: "model-a", model_id: "model-a" })
    return { ...row, manifest: { ...row.manifest, alias: [id] } }
  })
  const ambiguous = await planTrueFoundryCatalog(fixture([{ id }], duplicates).client, "admin-test-key", loadCatalog, old)
  assert.equal(ambiguous[0]?.config.cost, undefined)
  assert.deepEqual(fieldCost(ambiguous[0]?.config.legacyPricingEvidence), cost)
  const later = await planTrueFoundryCatalog(missingJoin, "admin-test-key", loadCatalog, ambiguous)
  assert.equal(later[0]?.config.cost, undefined)
  const arn = "arn:aws:bedrock:us-east-1:000000000000:inference-profile/demo"
  const arnId = `aws-bedrock/${arn}`
  const arnCatalog = [{ ...catalog[0]!, id: "amazon-bedrock", models: [{ id: arn, name: arn, config: { cost } }] }]
  const [unverified] = await planTrueFoundryCatalog(fixture([{ id: arnId }], []).client, "admin-test-key", async () => arnCatalog,
    [{ id: arnId, name: arnId, config: { id: arnId, name: arnId, cost } }])
  assert.equal(unverified?.config.cost, undefined)
})

for (const metric of ["per_1000_tokens", "unsupported"]) {
  test(`degraded discovery never replaces a formerly ${metric} schedule with public pricing`, async () => {
    const id = "openai/model-a"
    const good = fixture([{ id }], [concrete("openai", "openai", {
      name: "model-a", model_id: "model-a", cost: { metric, value: { input: 0.004, output: 0.006 } },
    })]);
    const failed = fixture([{ id }], [], 403);
    const load = async () => catalog;
    const stamp = 1234;
    const previous = await planTrueFoundryCatalog(good.client, "admin-test-key", load, [], () => stamp);
    const expired = await planTrueFoundryCatalog(failed.client, "admin-test-key", load, previous, () => stamp + 86_400_000);
    const stillExpired = await planTrueFoundryCatalog(failed.client, "admin-test-key", load, expired, () => stamp + 86_400_001);
    for (const degraded of [expired, stillExpired]) {
      const model = degraded[0];
      assert.ok(model);
      assert.equal(model.config.cost, undefined);
      assert.equal(model.config.privatePricing, undefined);
      assert.equal(model.config.pricingSource, metric === "unsupported" ? "private_unsupported" : "provider_manifest");
      assert.equal(servedTrueFoundryModel(model, true).config.pricingSource, undefined);
    }
    const publicClient = fixture([{ id }], [concrete("openai", "openai", { name: "model-a", model_id: "model-a", cost: { metric: "public_cost" } })]);
    const recovered = await planTrueFoundryCatalog(publicClient.client, "admin-test-key", load, stillExpired);
    assert.deepEqual(recovered[0]?.config.cost, cost);
  });
}


for (const metric of ["per_1000_tokens", "unsupported"]) {
  test(`missing route targets retain ${metric} history across repeated degraded syncs`, async () => {
    const id = "openai/model-a"
    const route = "routes/auto"
    const inventory = [{ id }, { id: route, owned_by: "virtual" }]
    const serving = integration("auto", [{ target: id }])
    const concreteModel = concrete("openai", "openai", { name: "model-a", model_id: "model-a", cost: { metric, value: { input: 0.3, output: 0.4 } } })
    const sync = (rows: unknown[], at: number, previous: Awaited<ReturnType<typeof planTrueFoundryCatalog>> = [], status = 200) =>
      planTrueFoundryCatalog(fixture(inventory, rows, status).client, "admin-test-key", async () => catalog, previous, () => at)
    const stamp = 1234
    const healthy = await sync([serving, concreteModel], stamp)
    for (const startingPoint of [healthy, healthy.filter((model) => model.id === route), healthy.filter((model) => model.id === id)]) {
      const expired = await sync([], stamp + 86_400_000, startingPoint, 403)
      const partial = await sync([serving], stamp + 86_400_001, expired)
      const repeat = await sync([serving], stamp + 86_400_002, partial)
      for (const result of [partial, repeat]) {
        const direct = result.find((model) => model.id === id)
        const routed = result.find((model) => model.id === route)
        assert.ok(direct && routed)
        assert.equal(direct.config.cost, undefined)
        assert.equal(routed.config.cost, undefined)
        assert.equal(routed.config.pricingProvenance, undefined)
        assert.deepEqual(routed.config.pricingTargets, [{ target: id, sources: [], cost: null, pricingSource: metric === "unsupported" ? "private_unsupported" : "provider_manifest" }])
        assert.doesNotMatch(JSON.stringify(servedTrueFoundryModel(routed, true)), /pricingSource|privateTargetHistory/)
      }
      const publicModel = concrete("openai", "openai", { name: "model-a", model_id: "model-a", cost: { metric: "public_cost" } })
      const recovered = await sync([serving, publicModel], stamp + 86_400_003, repeat)
      assert.deepEqual(recovered.map(({ config }) => config.cost), [cost, cost])
    }
  })
}


test("a private target stays unpriced when a later degraded sync switches to its saved alias", async () => {
  const target = "openai/deployment"
  const alias = "openai/model-a"
  const route = "routes/auto"
  const inventory = [{ id: route, owned_by: "virtual" }]
  const prices: ModelsDevProvider[] = [{ ...catalog[0], models: [{ id: "model-a", name: "Public fallback", config: { cost: { input: 5, output: 15 } } }] }]
  const targetRow = concrete("openai", "openai", { name: "deployment", model_id: "model-a", cost: {
    metric: "per_1000_tokens", value: { input: 0.101, output: 0.202 },
  } })
  const withAlias = { ...targetRow, manifest: { ...targetRow.manifest, alias: [alias] } }
  const sync = (rows: unknown[], now: number, saved: Awaited<ReturnType<typeof planTrueFoundryCatalog>> = []) =>
    planTrueFoundryCatalog(fixture(inventory, rows).client, "fixture-admin-key", async () => prices, saved, () => now)
  const first = await sync([integration("auto", [{ target }]), withAlias], 1000)
  assert.deepEqual(first[0]?.config.pricingTargets, [{ target, aliases: [alias], sources: [{ provider: "openai", model: "model-a" }],
    privatePricing: { cost: { input: 101, output: 202 } }, pricingSource: "provider_manifest" }])
  const second = await sync([integration("auto", [{ target }])], 86_401_000, first)
  assert.deepEqual(second[0]?.config.pricingTargets, [{ target, aliases: [alias], sources: [], pricingSource: "provider_manifest", cost: null }])
  const third = await sync([integration("auto", [{ target: alias }])], 86_401_001, second)
  assert.deepEqual(third[0]?.config.pricingTargets, [{ target: alias, aliases: [target], sources: [], pricingSource: "provider_manifest", cost: null }])
  assert.equal(third[0]?.config.cost, undefined)
  assert.equal(third[0]?.config.pricingProvenance, undefined)
})
