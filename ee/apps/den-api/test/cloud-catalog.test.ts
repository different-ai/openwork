import assert from "node:assert/strict"
import { test } from "node:test"
import type { RequestBehavior } from "@openwork-ee/den-db/persistent-approval"
import { createGatewayModelAlias, parseGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { cloudChatComposerSchema } from "@openwork/types/den/remote-sessions"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { catalogModelVariants, nativeModelVariants } from "@openwork/types/cloud-model-fast"
import { buildManagedProviderConfig } from "@openwork/types/managed-provider-config"
import { modelCompatibility } from "@openwork/agent-rules/models/compatibility"
import { createCloudChatCatalog } from "../src/remote-sessions/cloud-catalog.js"
import { CloudAgentGatewayAccessError, createCloudAgentGatewayModelService, type CloudAgentGatewaySummary } from "../src/workbot/gateway-model.js"

const actor = { organizationId: "fixture-organization", userId: "fixture-user" }
const group = createDenTypeId("gatewayModelGroup")
const model = createDenTypeId("inferenceProviderModel")

function fixtureModel(name: string, modelGroupId = group, gatewayProviderModelId = model) {
  const credentialSetId = createDenTypeId("gatewayCredentialSet")
  return {
    id: createGatewayModelAlias({ modelGroupId, gatewayProviderModelId, credentialSetId }),
    name, modelGroupId, credentialSetId, config: {}, upstreamModelId: "fixture-upstream",
    modelGroupName: "Fixture models", credentialSetName: "Fixture credentials",
  }
}

function provider(providerId: string, npm: string, models: CloudAgentGatewaySummary["models"]): CloudAgentGatewaySummary {
  return { id: createDenTypeId("inferenceProvider"), providerId, status: "active", providerConfig: { npm }, models }
}

function fixture(configured: string | undefined, summaries: CloudAgentGatewaySummary[], persistent?: ReadonlyMap<string, { pin: string; variant: string }>, behaviors?: RequestBehavior[]) {
  const reads: { scope: typeof actor; readOnly: boolean }[] = []
  const service = createCloudAgentGatewayModelService({
    snapshot: async (scope, options) => {
      reads.push({ scope, readOnly: Boolean(options?.readOnly) })
      return { memberId: "fixture-member", gatewayBaseUrl: "https://gateway.example.com", summaries, persistent, behaviors }
    },
    memberKey: async () => { assert.fail("Catalog reads must not issue model keys") },
  })
  const configReads: string[][] = []
  const configs = new Map(summaries.flatMap(({ models }) => models.flatMap(({ id, config }) => {
    const alias = parseGatewayModelAlias(id)
    return alias ? [[alias.gatewayProviderModelId, config]] : []
  })))
  const catalog = createCloudChatCatalog({
    configuredModelId: () => configured,
    gatewayModels: service.catalogModels,
    gatewayModelConfigs: async (scope, ids) => {
      assert.deepEqual(scope, actor)
      configReads.push(ids)
      return new Map(ids.flatMap(id => {
        const config = configs.get(id)
        return config ? [[id, config]] : []
      }))
    },
  })
  return { reads, configReads, service, catalog }
}

const unknownMetadata = {
  limit: { context: null, output: null },
  capabilities: { tools: null, reasoning: null, attachment: null, temperature: null, input: null, output: null },
  variants: [],
}

function responses(config: Record<string, unknown>) {
  const variants = catalogModelVariants(config, "@ai-sdk/openai")
  return nativeModelVariants(variants ?? config.variants, "@opencode/ai/providers/openai")
}

test("opaque Responses models expose declared efforts without requiring Fast mode", () => {
  const v1 = { reasoning: true, reasoning_options: [{ type: "effort", values: [null, "low", "high", "high", "null"] }] }
  const v2 = { capabilities: { reasoning: { supported: true, effort: ["default", "low", "high"] } } }
  for (const metadata of [v1, v2]) {
    const variants = responses({ ...metadata, variants: { low: { disabled: true }, quick: { reasoningEffort: "medium" } } })
    assert.deepEqual(variants.map(({ id, settings }) => [id, settings.reasoningEffort]), [["quick", "medium"], ["high", "high"]])
    assert.deepEqual(responses({ ...metadata, provider: { npm: "@ai-sdk/other" } }), [])
  }
  assert.deepEqual(responses({ ...v1, reasoning: false }), [])
  assert.deepEqual(responses({ capabilities: { reasoning: { supported: false, effort: ["low"] } } }), [])
  assert.deepEqual(responses({ reasoning: true }), [])
  assert.deepEqual(catalogModelVariants({ reasoning_options: [{ type: "effort", values: [null, "default"] }] }, "@ai-sdk/openai"), {})
})

test("Desktop and cloud offer custom model behaviors only for effective Responses variants", async () => {
  const pin = "brief:1:" + "a".repeat(64)
  const behaviors: RequestBehavior[] = ([undefined, "low", "high"] as const).map((effort, index) => {
    const id = "brief" + index
    return { pin, variant: "ow_behavior_" + String(index).repeat(24), behaviorId: id, label: id,
      plan: { id, label: id, protocol: "openai.responses", maxOutputTokens: 128, effort } }
  })
  const configured = { ...fixtureModel("Configured"), config: {
    capabilities: { reasoning: { supported: true, effort: ["default", "low", "high"] } },
    variants: { low: { disabled: true }, high: { disabled: true }, quick: { reasoningEffort: "low" } },
  } }
  const plain = { ...fixtureModel("Plain", group, createDenTypeId("inferenceProviderModel")), config: { reasoning: false } }
  const { catalog, service } = fixture(configured.id, [provider("openai", "@ai-sdk/openai", [configured, plain])], undefined, behaviors)
  const cloud = await catalog(actor)
  assert.deepEqual(cloud.models[0]?.variants, [{ id: "quick", effort: "low" }])
  for (const models of [await service.catalogModels(actor), cloud.models]) {
    assert.deepEqual(models.map(row => row.behaviors?.map(item => item.behaviorId)), [["brief0", "brief1"], ["brief0"]])
  }
})

test("only a live approved OpenAI Responses alias carries a persistent grant and catalog settings cannot forge it", async () => {
  const pin = "clock:2:" + "a".repeat(64)
  const variant = "ow_persist_" + "b".repeat(24)
  const settings = { openworkPersistent: pin, reasoningEffort: "high" }
  const config = { id: "astra", openworkPersistent: pin, variants: { [variant]: settings, high: settings } }
  const allowed = { ...fixtureModel("Astra"), upstreamModelId: "gpt-6.3-astra", config }
  const other = { ...fixtureModel("Other", group, createDenTypeId("inferenceProviderModel")), config }
  const profile = { ...allowed, ...fixtureModel("Profile"), config, modelProfile: true as const, upstreamModelId: allowed.upstreamModelId }
  const proxy = { ...fixtureModel("Compatible", group, createDenTypeId("inferenceProviderModel")), config, upstreamModelId: allowed.upstreamModelId }
  const approved = new Map([allowed, other, profile, proxy].map(row => [row.id, { pin, variant }]))
  const catalog = fixture(allowed.id, [
    provider("openai", "@ai-sdk/openai", [allowed, other, profile]),
    provider("proxy", "@ai-sdk/openai-compatible", [proxy]),
  ], approved)
  const { models } = await catalog.catalog(actor)
  assert.deepEqual(models.filter(row => row.persistent).map(row => [row.id, row.persistent]), [[allowed.id, { pin, variant }]])
  assert.deepEqual(models.find(row => row.id === allowed.id)?.variants, [{ id: "high", effort: "high" }])
  const publicCatalog = cloudChatComposerSchema.parse({ modelId: allowed.id, models, agents: ["build", "plan"] })
  assert.deepEqual(publicCatalog.models?.find(row => row.id === allowed.id)?.persistent, { pin, variant })
  approved.clear()
  assert.equal((await catalog.catalog(actor)).models.some(row => row.persistent), false)
})

test("profile aliases are selectable but never substitute for an unavailable cloud default", async () => {
  const missing = fixtureModel("Missing")
  const profile = { ...fixtureModel("A profile", createDenTypeId("gatewayModelGroup")), modelProfile: true as const }
  const ordinary = fixtureModel("Base", createDenTypeId("gatewayModelGroup"))
  const both = provider("openai", "@ai-sdk/openai", [profile, ordinary])
  const fallback = await fixture(missing.id, [both]).catalog(actor)
  assert.equal(fallback.modelId, ordinary.id)
  assert.equal(fallback.models.length, 2)
  assert.equal((await fixture(profile.id, [both]).catalog(actor)).modelId, profile.id)
  await assert.rejects(fixture(missing.id, [{ ...both, models: [profile] }]).catalog(actor), /no_models_available/)
})

test("Free Auto fills an empty catalog but does not displace configured models or mask a gateway outage", async () => {
  const configured = fixtureModel("Configured")
  const fallback = createCloudChatCatalog({
    configuredModelId: () => configured.id,
    gatewayModels: async () => [],
    gatewayModelConfigs: async () => assert.fail("no gateway metadata needed"),
    freeAvailable: async scope => { assert.deepEqual(scope, actor); return true },
  })
  const free = await fallback(actor)
  assert.equal(free.modelId, "openwork-free-auto")
  assert.equal(free.models[0]?.protocol, "openai-responses")
  assert.equal(free.models[0]?.gatewayProviderId, undefined)
  const { service } = fixture(configured.id, [provider("openai", "@ai-sdk/openai", [configured])])
  const options = { configuredModelId: () => configured.id, gatewayModels: service.catalogModels, gatewayModelConfigs: async () => new Map() }
  const both = await createCloudChatCatalog({ ...options, freeAvailable: async () => true })(actor)
  assert.equal(both.modelId, configured.id)
  assert.deepEqual(both.models.map(m => m.id), [configured.id, free.modelId])
  const ordinary = await createCloudChatCatalog({ ...options, freeAvailable: async () => { throw new Error("unavailable") } })(actor)
  assert.deepEqual(ordinary.models.map(m => m.id), [configured.id])
  await assert.rejects(createCloudChatCatalog({ ...options, gatewayModels: async () => { throw new Error("outage") }, freeAvailable: async () => true })(actor), /cloud_catalog_unavailable/)
})

test("Cloud skips warned automatic choices, retains a warned lock, and never substitutes another model for a spend refusal", async () => {
  const bad = { ...fixtureModel("Rejected"), problem: "key_rejected" as const, credentialOwner: "org" as const }
  const good = fixtureModel("Available")
  const models = provider("openai", "@ai-sdk/openai", [bad, good])
  const { service } = fixture(bad.id, [models])
  const options = { configuredModelId: () => bad.id, gatewayModels: service.catalogModels, gatewayModelConfigs: async () => new Map() }
  const model = { providerId: models.id, modelId: bad.id }
  const automatic = await createCloudChatCatalog({ ...options, policy: async () => ({
    locked: false, candidates: [{ model, source: "personal" }, { model: { ...model, modelId: good.id }, source: "team" }],
  }) })(actor)
  assert.equal(automatic.modelId, good.id)
  assert.deepEqual(automatic.start, { source: "team", skipped: "personal" })
  assert.equal(automatic.models.find(item => item.id === bad.id)?.problem, "key_rejected")
  const locked = await createCloudChatCatalog({ ...options, policy: async () => ({
    locked: true, candidates: [{ model, source: "organization" }],
  }) })(actor)
  assert.equal(locked.modelId, bad.id)
  assert.deepEqual(locked.start, { source: "organization", locked: true })
  const blocked = await createCloudChatCatalog({ ...options, freeAvailable: async () => true, policy: async () => ({
    locked: false, candidates: [{ model: { ...model, modelId: good.id }, source: "team", ordered: true }], checkSpend: async () => false,
  }) })(actor)
  assert.equal(blocked.modelId, good.id)
  assert.deepEqual(blocked.start, { source: "team", unavailable: true })
  assert.equal(blocked.models.find(item => item.id === "openwork-free-auto")?.name, "OpenWork Free")
  const onlyRejected = fixture(bad.id, [{ ...models, models: [bad] }])
  assert.deepEqual((await onlyRejected.catalog(actor)).start, { source: "deployment", unavailable: true })
})

test("purchasing models preserves Free and respects paid choices, locks and withdrawals", async () => {
  const configured = fixtureModel("Configured")
  const options = {
    configuredModelId: () => configured.id, gatewayModels: async () => [], gatewayModelConfigs: async () => new Map(),
    freeAvailable: async () => true, paidAvailable: async () => true,
  }
  const free = "openwork-free-auto"
  const legacy = await createCloudChatCatalog(options)(actor)
  assert.equal(legacy.modelId, free)
  assert.equal(legacy.start, undefined)
  const paid = legacy.models.find(model => model.id !== free)!.id
  const policy = (modelId: string, locked = false) => async () => ({
    locked, candidates: [{ model: { providerId: "openwork", modelId }, source: locked ? "organization" as const : "personal" as const }],
  })
  for (const modelId of [paid, free]) {
    const selected = await createCloudChatCatalog({ ...options, policy: policy(modelId) })(actor)
    assert.equal(selected.modelId, modelId)
    assert.deepEqual(selected.start, { source: "personal" })
  }
  const paidOnly = await createCloudChatCatalog({ ...options, freeAvailable: async () => false, policy: policy(free) })(actor)
  assert.equal(paidOnly.modelId, paid)
  assert.deepEqual(paidOnly.start, { source: "fallback", skipped: "personal" })
  const withdrawn = { ...options, paidAvailable: async () => false }
  const skipped = await createCloudChatCatalog({ ...withdrawn, policy: policy(paid) })(actor)
  assert.equal(skipped.modelId, free)
  assert.deepEqual(skipped.start, { source: "fallback", skipped: "personal" })
  const locked = await createCloudChatCatalog({ ...withdrawn, policy: policy(paid, true) })(actor)
  assert.deepEqual(locked.start, { source: "organization", locked: true, unavailable: true })
})

test("an empty catalog distinguishes a failed allowance check from a confirmed refusal", async () => {
  const configured = fixtureModel("Configured")
  const options = { configuredModelId: () => configured.id, gatewayModels: async () => [], gatewayModelConfigs: async () => new Map() }
  const outage = async () => { throw new Error("free_accounting_unavailable") }
  const refused = async () => { throw new Error("funded_model_account_suspended") }
  for (const source of ["freeAvailable", "paidAvailable"]) {
    await assert.rejects(createCloudChatCatalog({ ...options, [source]: outage })(actor), /cloud_catalog_unavailable/)
    await assert.rejects(createCloudChatCatalog({ ...options, [source]: refused })(actor), /no_models_available/)
  }
  const free = await createCloudChatCatalog({ ...options, freeAvailable: async () => true, paidAvailable: outage })(actor)
  assert.equal(free.modelId, "openwork-free-auto")
})

test("local model fixtures mark model facts unknown without reading gateway state", async () => {
  const { reads, configReads, catalog } = fixture(" local-test ", [])
  assert.deepEqual(await catalog(actor), {
    modelId: "local-test", models: [{ id: "local-test", name: "local-test", protocol: "openai", ...unknownMetadata }],
  })
  assert.deepEqual(reads, [])
  assert.deepEqual(configReads, [])
})

test("managed catalog lists only usable member aliases and keeps protocol metadata off Workbot's catalog", async () => {
  const configured = fixtureModel("Completions")
  const memberDefault = fixtureModel("Completions")
  const anthropic = fixtureModel("Anthropic", createDenTypeId("gatewayModelGroup"), createDenTypeId("inferenceProviderModel"))
  const responses = fixtureModel("Responses", createDenTypeId("gatewayModelGroup"), createDenTypeId("inferenceProviderModel"))
  const gemini = fixtureModel("Gemini", createDenTypeId("gatewayModelGroup"), createDenTypeId("inferenceProviderModel"))
  const pending = fixtureModel("Needs authentication", group, createDenTypeId("inferenceProviderModel"))
  const completions = provider("litellm", "@ai-sdk/openai-compatible", [memberDefault])
  const anthropicProvider = provider("anthropic", "@ai-sdk/anthropic", [anthropic])
  const openaiProvider = provider("openai", "@ai-sdk/openai", [responses])
  const googleProvider = provider("google-vertex", "@ai-sdk/google", [gemini])
  const { reads, configReads, service, catalog } = fixture(configured.id, [
    { ...completions, authorizationRequests: [{ credentialSetId: pending.credentialSetId, name: pending.name, authUrl: "https://gateway.example.com/connect", models: [pending] }] },
    anthropicProvider,
    openaiProvider,
    googleProvider,
    provider("unsupported", "@ai-sdk/unknown", [fixtureModel("Unsupported protocol")]),
    { ...provider("disabled", "@ai-sdk/google", [fixtureModel("Disabled provider")]), status: "disabled" },
  ])
  const models = [
    { id: anthropic.id, name: anthropic.name, provider: "anthropic", gatewayProviderId: anthropicProvider.id, protocol: "anthropic" },
    { id: memberDefault.id, name: memberDefault.name, provider: "litellm", gatewayProviderId: completions.id, protocol: "openai" },
    { id: gemini.id, name: gemini.name, provider: "google-vertex", gatewayProviderId: googleProvider.id, protocol: "google" },
    { id: responses.id, name: responses.name, provider: "openai", gatewayProviderId: openaiProvider.id, protocol: "openai-responses" },
  ]
  assert.deepEqual(await catalog(actor), { modelId: memberDefault.id, models: models.map(model => ({ ...model, ...unknownMetadata })) })
  assert.deepEqual(reads, [{ scope: actor, readOnly: true }])
  assert.deepEqual(configReads, [models.map(({ id }) => parseGatewayModelAlias(id)?.gatewayProviderModelId)])
  assert.deepEqual((await service.catalog(actor)).models, models
    .filter(({ protocol }) => protocol !== "google").map(({ protocol: _protocol, gatewayProviderId: _gatewayProviderId, ...model }) => model))
  assert.deepEqual(reads[1], { scope: actor, readOnly: false })
})

test("projects only catalog facts and allowlisted effort variants; composer receives just variant IDs", async () => {
  const configured = fixtureModel("Anthropic")
  const model = {
    ...configured,
    upstreamModelId: "claude-sonnet-4-6",
    config: {
      id: "untrusted-upstream-id", api: "https://upstream.example", headers: { authorization: "fixture-private" },
      reasoning: true, tool_call: false, attachment: true, temperature: false,
      modalities: { input: ["text", "pdf", "image", "text", "unknown"], output: ["text"] },
      limit: { context: 200_000, output: 0 },
      reasoning_options: [{ type: "effort", values: ["low", "high", "high", "max", "none", "https://upstream.example"] }],
      variants: { low: { disabled: true }, custom: { effort: "medium", headers: { authorization: "fixture-private" } }, "bad/id": { effort: "high" } },
    },
  }
  const anthropicProvider = provider("anthropic", "@ai-sdk/anthropic", [model])
  const { catalog } = fixture(model.id, [anthropicProvider])
  const result = await catalog(actor)
  assert.deepEqual(result, { modelId: model.id, models: [{
    id: model.id, name: model.name, provider: "anthropic", gatewayProviderId: anthropicProvider.id, protocol: "anthropic",
    limit: { context: 200_000, output: null },
    capabilities: { tools: false, reasoning: true, attachment: true, temperature: false, input: ["text", "pdf", "image"], output: ["text"] },
    variants: [{ id: "high", effort: "high" }, { id: "max", effort: "max" }, { id: "none", effort: "none" }, { id: "custom", effort: "medium" }],
  }] })
  const composer = cloudChatComposerSchema.parse({ ...result, agents: ["build", "plan"] })
  assert.deepEqual(composer.models, [{ id: model.id, name: model.name, provider: "anthropic", gatewayProviderId: anthropicProvider.id, protocol: "anthropic",
    variants: [{ id: "high" }, { id: "max" }, { id: "none" }, { id: "custom" }] }])

  for (const candidate of [
    { ...model, upstreamModelId: "claude-sonnet-4-5" },
    { ...model, config: { ...model.config, reasoning: false } },
  ]) {
    const { catalog } = fixture(model.id, [provider("anthropic", "@ai-sdk/anthropic", [candidate])])
    assert.deepEqual((await catalog(actor)).models[0]?.variants, [])
  }
})

test("Anthropic catalog aliases match the managed thinking block binding rule", async () => {
  const sdkPackage = "@opencode/ai/providers/anthropic"
  const npm = "@ai-sdk/anthropic"
  const supported = [
    "claude-fable-5-2", "claude-mythos-5-1", "claude-mythos-5-2", "claude-fable-5-1",
    "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-6",
    "global.anthropic.claude-opus-5-5", "us.anthropic.claude-fable-5-2",
    "claude-fable-5-2@20261101", "anthropic/CLAUDE-MYTHOS-5.1:0",
    "claude-opus-5-1-20260724", "global.anthropic.claude-opus-5-5-20260901-v1:0",
  ]
  const unsupported = [
    "claude-opus-5", "claude-opus-5-0", "claude-sonnet-4-6", "claude-opus-4-6", "gpt-6", "gemini-3.5-flash",
    "not-claude-opus-5-5", "claude-opus-5-123", "claude-opus-5-20260724", "anthropic.claude-opus-5-20260724-v1:0",
  ]
  const cases = [
    ...supported.map(upstreamModelId => ({ upstreamModelId, config: {}, expected: true })),
    ...unsupported.map(upstreamModelId => ({ upstreamModelId, config: {}, expected: undefined })),
    { upstreamModelId: "claude-fable-5-2", config: { compatibility: { supportsThinkingBlockBinding: false, requireReasoning: true } }, expected: false },
    { upstreamModelId: "claude-opus-5", config: { compatibility: { supportsThinkingBlockBinding: true } }, expected: true },
    { upstreamModelId: "claude-opus-5", config: { canonical_model_id: "claude-fable-5-2" }, expected: undefined },
    { upstreamModelId: "", config: { canonical_model_id: "claude-fable-5-2" }, expected: true },
    { upstreamModelId: "", config: { id: "claude-fable-5-2" }, expected: true },
  ]
  for (const { upstreamModelId, config, expected } of cases) {
    const model = { ...fixtureModel("Binding fixture"), upstreamModelId, config }
    const { catalog } = fixture(model.id, [provider("anthropic", npm, [model])])
    const desktop = buildManagedProviderConfig({ providerId: "ipr_binding", name: "Fixture", source: "cloud",
      providerConfig: { npm, options: { baseURL: "https://gateway.example/v1", apiKey: "fixture" } }, models: [model] })
    assert.equal(modelCompatibility(desktop.models?.[model.id] ?? {}, model.id, sdkPackage)?.supportsThinkingBlockBinding, expected, upstreamModelId)
    assert.deepEqual((await catalog(actor)).models[0]?.compatibility,
      expected === undefined ? undefined : { supportsThinkingBlockBinding: expected }, upstreamModelId)
  }
  const notAnthropic = { ...fixtureModel("OpenAI fixture"), upstreamModelId: "claude-fable-5-2" }
  const { catalog } = fixture(notAnthropic.id, [provider("litellm", "@ai-sdk/openai-compatible", [notAnthropic])])
  assert.equal((await catalog(actor)).models[0]?.compatibility, undefined)
})

test("Gemini execution requires a current grant in the requesting member's organization", async () => {
  const gemini = fixtureModel("Gemini")
  const google = provider("google", "@ai-sdk/google", [gemini])
  const pending = fixtureModel("Pending Gemini")
  const gatewayBaseUrl = "https://gateway.example.com"
  const memberId = "fixture-member"
  const snapshots: typeof actor[] = []
  const issued: { scope: typeof actor; memberId: string }[] = []
  let granted = true
  const service = createCloudAgentGatewayModelService({
    snapshot: async (scope) => {
      snapshots.push(scope)
      const visible = scope.organizationId === actor.organizationId && scope.userId === actor.userId
      const authorizationRequests = visible ? [{ credentialSetId: pending.credentialSetId, name: pending.name, authUrl: `${gatewayBaseUrl}/connect`, models: [pending] }] : []
      return { memberId, gatewayBaseUrl, summaries: [{ ...google, models: granted && visible ? google.models : [], authorizationRequests }] }
    },
    memberKey: async (scope, memberId) => {
      issued.push({ scope, memberId })
      return "fixture-member-key"
    },
    missingModelReason: async () => "gateway_member_access_missing",
  })

  assert.deepEqual(await service.cloudChatAccess(actor, gemini.id), {
    apiKey: "fixture-member-key", protocol: "google", baseUrl: `${gatewayBaseUrl}/api/v1/providers/${google.id}`,
  })
  await assert.rejects(service.access(actor, gemini.id), CloudAgentGatewayAccessError)
  await assert.rejects(service.cloudChatAccess(actor, pending.id), error =>
    error instanceof CloudAgentGatewayAccessError && error.reason === "gateway_authentication_required")
  const otherUser = { ...actor, userId: "other-fixture-user" }
  const otherOrganization = { ...actor, organizationId: "other-fixture-organization" }
  for (const scope of [otherUser, otherOrganization]) {
    await assert.rejects(service.cloudChatAccess(scope, gemini.id), error =>
      error instanceof CloudAgentGatewayAccessError && error.reason === "gateway_member_access_missing")
  }
  granted = false
  await assert.rejects(service.cloudChatAccess(actor, gemini.id), CloudAgentGatewayAccessError)
  assert.deepEqual(issued, [{ scope: actor, memberId }])
  assert.deepEqual(snapshots, [actor, actor, actor, otherUser, otherOrganization, actor])
})

test("the exact configured alias wins over alternative member credential sets", async () => {
  const configured = fixtureModel("Configured model")
  const { catalog } = fixture(configured.id, [provider("litellm", "@ai-sdk/openai-compatible", [fixtureModel("Another set"), configured])])
  assert.equal((await catalog(actor)).modelId, configured.id)
})

test("when the default is unavailable, the first granted model in its group wins, then the first across groups", async () => {
  const configured = fixtureModel("Configured model")
  const otherGroup = createDenTypeId("gatewayModelGroup")
  const first = fixtureModel("A different group", otherGroup)
  const sameGroup = fixtureModel("B same group", group, createDenTypeId("inferenceProviderModel"))
  const memberSetA = fixtureModel("C member set")
  const memberSetB = fixtureModel("D member set")
  const last = fixtureModel("E different group", otherGroup)
  for (const [models, expected] of [
    [[first, sameGroup], sameGroup],
    [[first, sameGroup, memberSetA, memberSetB], sameGroup],
    [[first, last], first],
  ] as const) {
    const { catalog } = fixture(configured.id, [provider("litellm", "@ai-sdk/openai-compatible", [...models].reverse())])
    const result = await catalog(actor)
    assert.equal(result.modelId, expected.id)
    assert.deepEqual(result.models.map(({ id }) => id), models.map(({ id }) => id))
  }
})

test("malformed model metadata is skipped before selecting a default", async () => {
  const configured = fixtureModel("\u0000Malformed label")
  const brokenConfig = {
    ...fixtureModel("Broken config", group, createDenTypeId("inferenceProviderModel")),
    config: { get limit(): never { throw new Error("fixture metadata failure") } },
  }
  const healthy = fixtureModel("Healthy model", createDenTypeId("gatewayModelGroup"))
  const { catalog } = fixture(configured.id, [provider("litellm", "@ai-sdk/openai-compatible", [configured, brokenConfig, healthy])])
  const result = await catalog(actor)
  assert.equal(result.modelId, healthy.id)
  assert.deepEqual(result.models.map(({ id }) => id), [healthy.id])
})

test("empty and fully filtered catalogs fail with no_models_available", async () => {
  const configured = fixtureModel("Configured model")
  for (const models of [[], [fixtureModel(" ")]]) {
    const { catalog } = fixture(configured.id, [provider("litellm", "@ai-sdk/openai-compatible", models)])
    await assert.rejects(catalog(actor), { code: "no_models_available" })
  }
})

test("missing or invalid configured models fail before reading gateway state", async () => {
  for (const configuredId of [undefined, "  ", "gwm_invalid", "https://gateway.example.com/model"]) {
    const { catalog, reads } = fixture(configuredId, [])
    await assert.rejects(catalog(actor), { code: "cloud_model_not_configured" })
    assert.deepEqual(reads, [])
  }
})

test("gateway read failures include the original cause in the catalog error", async () => {
  const configured = fixtureModel("Configured model")
  const { service } = fixture(configured.id, [provider("litellm", "@ai-sdk/openai-compatible", [configured])])
  const cause = new Error("fixture read failure")
  const fail = async (): Promise<never> => { throw cause }
  for (const [gatewayModels, gatewayModelConfigs] of [
    [fail, async () => assert.fail("Config read must not run when the gateway read fails")],
    [service.catalogModels, fail],
  ] as const) {
    const catalog = createCloudChatCatalog({ configuredModelId: () => configured.id, gatewayModels, gatewayModelConfigs })
    await assert.rejects(catalog(actor), error =>
      error instanceof Error && "code" in error && error.code === "cloud_catalog_unavailable" && error.cause === cause
        && "status" in error && error.status === 503 && "retryable" in error && error.retryable === true)
  }
})
