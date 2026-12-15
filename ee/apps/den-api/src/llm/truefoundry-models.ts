import { isDeepStrictEqual } from "node:util"
import { isTrueFoundryAzure, publicTrueFoundryModelConfig, readTrueFoundryPrivateRates, readTrueFoundryPublicIdentity, splitTrueFoundryModelId } from "@openwork-ee/gateway-catalog/truefoundry"
import { hasModelsDevPrice, type ModelsDevModel, type ModelsDevProvider } from "./models-dev.js"

type JsonRecord = Record<string, unknown>

export const TRUEFOUNDRY_PRIORITY_PROVIDERS: readonly string[] = [
  "openai", "anthropic", "google", "xai", "mistral", "deepseek", "groq", "cohere", "perplexity",
  "amazon-bedrock", "google-vertex", "google-vertex-anthropic", "azure", "togetherai", "fireworks-ai",
  "openrouter",
]

const ACCOUNT_HINTS: ReadonlyArray<[RegExp, readonly string[]]> = [
  [/azure/, ["azure", "openai"]],
  [/openai|gpt/, ["openai"]],
  [/bedrock|aws/, ["amazon-bedrock", "anthropic"]],
  [/anthropic|claude/, ["anthropic"]],
  [/vertex/, ["google-vertex", "google-vertex-anthropic", "google"]],
  [/google|gemini/, ["google", "google-vertex"]],
  [/mistral/, ["mistral"]],
  [/xai|grok/, ["xai"]],
  [/deepseek/, ["deepseek"]],
  [/groq/, ["groq"]],
  [/together/, ["togetherai"]],
  [/fireworks/, ["fireworks-ai"]],
  [/cohere/, ["cohere"]],
  [/perplexity|sonar/, ["perplexity"]],
]

const COPIED_FACTS = ["attachment", "reasoning", "reasoning_options", "tool_call", "structured_output", "temperature", "modalities", "limit"] as const
const PRICE_FACTS = ["cost"] as const

export type TrueFoundryModelMatch = { providerId: string; modelId: string }

function lastSegment(id: string) {
  return id.slice(id.lastIndexOf("/") + 1)
}

function loose(value: string) {
  return value.toLowerCase().replace(/[-_.:]/g, "")
}

function withoutDate(value: string) {
  return value.replace(/[-_@](?:\d{4}-\d{2}-\d{2}|\d{8})$/, "")
}

function hintedProviders(account: string | null, known: ReadonlySet<string>): string[] {
  if (!account) return []
  const name = account.toLowerCase()
  return [...(known.has(name) ? [name] : []), ...ACCOUNT_HINTS.flatMap(([pattern, ids]) => pattern.test(name) ? ids : [])]
}

const EXACT_PROVIDER_ALIASES: Readonly<Record<string, readonly string[]>> = {
  "aws-bedrock": ["amazon-bedrock"],
  bedrock: ["amazon-bedrock"],
  "bedrock-mantle": ["amazon-bedrock-mantle"],
  "aws-claude-platform": ["amazon-bedrock-mantle"],
  "azure-openai": ["azure"],
  "azure-foundry": ["microsoft-foundry", "azure", "azure-cognitive-services"],
  "microsoft-foundry": ["microsoft-foundry", "azure", "azure-cognitive-services"],
  vertex: ["google-vertex", "google-vertex-anthropic"],
  "google-vertex": ["google-vertex", "google-vertex-anthropic"],
  gemini: ["google"],
  "mistral-ai": ["mistral"],
  "perplexity-ai": ["perplexity"],
  "together-ai": ["togetherai"],
}

export function exactTrueFoundryProviderIds(account: string): readonly string[] {
  const key = account.toLowerCase()
  return Object.hasOwn(EXACT_PROVIDER_ALIASES, key) ? EXACT_PROVIDER_ALIASES[key] ?? [] : [key]
}

function exactProviderHints(account: string | null, providerHint: string | null, known: ReadonlySet<string>): readonly string[] {
  if (providerHint) {
    const hint = providerHint.toLowerCase()
    return Object.hasOwn(EXACT_PROVIDER_ALIASES, hint) ? EXACT_PROVIDER_ALIASES[hint] ?? [] : [hint]
  }
  if (!account) return []
  const name = account.toLowerCase()
  if (known.has(name) || Object.hasOwn(EXACT_PROVIDER_ALIASES, name)) return exactTrueFoundryProviderIds(name)
  if (isTrueFoundryAzure(name)) return name.includes("foundry") ? EXACT_PROVIDER_ALIASES["microsoft-foundry"] ?? [] : ["azure"]
  if (name.includes("vertex")) return EXACT_PROVIDER_ALIASES.vertex ?? []
  if (/bedrock|aws/.test(name)) return ["amazon-bedrock"]
  return ACCOUNT_HINTS.find(([pattern]) => pattern.test(name))?.[1].slice(0, 1) ?? []
}

export function trueFoundrySearchOrder(account: string | null, providers: readonly Pick<ModelsDevProvider, "id">[]): string[] {
  const known = new Set(providers.map((provider) => provider.id))
  const order = new Set([...hintedProviders(account, known), ...TRUEFOUNDRY_PRIORITY_PROVIDERS, ...[...known].sort()])
  return [...order].filter((id) => known.has(id))
}

export function matchInProvider(name: string, models: readonly ModelsDevModel[]): ModelsDevModel | null {
  const steps: Array<(model: ModelsDevModel) => boolean> = [
    (model) => model.id === name,
    (model) => lastSegment(model.id) === lastSegment(name),
    (model) => loose(lastSegment(model.id)) === loose(lastSegment(name)),
    (model) => loose(withoutDate(lastSegment(model.id))) === loose(withoutDate(lastSegment(name))),
  ]
  for (const step of steps) {
    const found = models.filter(step)
    if (found.length === 1) return found[0] ?? null
    if (found.length > 1) return null
  }
  return null
}

export function matchTrueFoundryModel(id: string, providers: readonly ModelsDevProvider[]): { provider: ModelsDevProvider; model: ModelsDevModel } | null {
  const { account, model } = splitTrueFoundryModelId(id)
  if (!model) return null
  const byId = new Map(providers.map((provider) => [provider.id, provider]))
  for (const providerId of trueFoundrySearchOrder(account, providers)) {
    const provider = byId.get(providerId)
    if (!provider) continue
    const found = matchInProvider(model, provider.models) ?? (account ? provider.models.find((entry) => entry.id === id) ?? null : null)
    if (found) return { provider, model: found }
  }
  return null
}

export function matchLegacyTrueFoundryCost(id: string, providers: readonly ModelsDevProvider[], savedCost: unknown) {
  const { account, model } = splitTrueFoundryModelId(id)
  if (!account || !model || isTrueFoundryAzure(account) || /^arn:/i.test(model)) return null
  const ids = exactTrueFoundryProviderIds(account)
  const matches = providers.flatMap((provider) => ids.includes(provider.id)
    ? provider.models.filter((entry) => entry.id === model).map((entry) => ({ provider, model: entry }))
    : [])
  const match = matches.length === 1 ? matches[0] : undefined
  return match && hasModelsDevPrice(match.model.config.cost) && isDeepStrictEqual(savedCost, match.model.config.cost) ? match : null
}

export function trueFoundryModelConfig(id: string, match: ReturnType<typeof matchTrueFoundryModel>, includeCost = true): JsonRecord {
  if (!match) return { id, name: id, tool_call: true, modalities: { input: ["text"], output: ["text"] } }
  const facts = Object.fromEntries([...COPIED_FACTS, ...(includeCost && hasModelsDevPrice(match.model.config.cost) ? PRICE_FACTS : [])].flatMap((key) => match.model.config[key] === undefined ? [] : [[key, match.model.config[key]]]))
  return { tool_call: true, modalities: { input: ["text"], output: ["text"] }, ...facts, id, name: match.model.name }
}

export function matchTrueFoundryFirstPartyDirect(id: string, providers: readonly ModelsDevProvider[]): ReturnType<typeof matchTrueFoundryModel> {
  const { account, model } = splitTrueFoundryModelId(id)
  if (!account || !model) return null
  const name = account.toLowerCase()
  if (/(?:^|[-_])(?:azure|foundry|bedrock|vertex|aws|route|virtual|proxy|custom)/.test(name)) return null
  const providerId = /^(openai|anthropic)(?:$|[-_])/.exec(name)?.[1]
  const provider = providers.find((entry) => entry.id === providerId)
  const exact = provider?.models.find((entry) => entry.id === model)
  return provider && exact && hasModelsDevPrice(exact.config.cost) ? { provider, model: exact } : null
}

export type TrueFoundryPrivateSource = "provider_manifest" | "private_unsupported"

export function trueFoundryPrivateSource(config: JsonRecord | undefined): TrueFoundryPrivateSource | undefined {
  const source = config?.pricingSource
  return source === "provider_manifest" || source === "private_unsupported" ? source : config?.privatePricing ? "provider_manifest" : undefined
}

export function trueFoundryPrivateTargetHistory(config: JsonRecord) {
  const entries: unknown[] = [
    ...(Array.isArray(config.privateTargetHistory) ? config.privateTargetHistory : []),
    ...(Array.isArray(config.pricingTargets) ? config.pricingTargets : []),
  ]
  return [...new Map(entries.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.target !== "string") return []
    const pricingSource = trueFoundryPrivateSource(entry)
    if (!pricingSource) return []
    const aliases = Array.isArray(entry.aliases) ? entry.aliases.filter((alias): alias is string => typeof alias === "string") : []
    return [[entry.target, { target: entry.target, aliases, pricingSource }] as const]
  })).values()]
}

export function withoutTrueFoundryPricing(config: JsonRecord): JsonRecord {
  const { cost: _cost, ...facts } = publicTrueFoundryModelConfig(config)
  if (!("pricingTargets" in config)) return facts
  const privateTargetHistory = trueFoundryPrivateTargetHistory(config)
  return { ...facts, pricingTargets: [], ...(privateTargetHistory.length ? { privateTargetHistory } : {}) }
}

export type TrueFoundryConcreteModel = { modelId: string | null; account: string | null; providerHint: string | null; foundationModel?: string | null; manifestModelId?: string | null; manifestCost?: unknown }

export function matchTrueFoundryConcreteModel(
  id: string,
  providers: readonly ModelsDevProvider[],
  integration?: TrueFoundryConcreteModel,
) {
  const { account, model } = splitTrueFoundryModelId(id)
  const accountName = integration?.account ?? account
  const azure = isTrueFoundryAzure(integration?.providerHint ?? accountName)
  const nativeId = integration ? integration.modelId : azure ? null : model
  const byId = new Map(providers.map((provider) => [provider.id, provider]))
  const hints = exactProviderHints(accountName, integration?.providerHint ?? null, new Set(byId.keys()))
  const order = hints.length ? hints : TRUEFOUNDRY_PRIORITY_PROVIDERS
  const matches = (ids: readonly string[]) => !nativeId || /^arn:/i.test(nativeId) ? [] : ids.flatMap((providerId) => {
    const provider = byId.get(providerId)
    return provider?.models.filter((entry) => entry.id === nativeId).map((model) => ({ provider, model })) ?? []
  })
  // Names and account prefixes alone do not establish serving identity.
  const exact = integration && (!azure || (integration.foundationModel && integration.foundationModel === nativeId))
    ? matches(hints) : []
  // For a named foundation model, keep the ordered Azure/Foundry mapping.
  const match = exact.length === 1 || azure ? exact[0] ?? null : null
  const nativeCapabilities = !match && integration && nativeId && !/^arn:/i.test(nativeId) ? matchTrueFoundryModel(nativeId, providers) : null
  const capabilities = match ?? matches(order)[0] ?? nativeCapabilities ?? (integration && !azure ? matchTrueFoundryModel(id, providers) : null)
  return { match, capabilities }
}

function readPrivatePricing(schedule: unknown): JsonRecord | null {
  if (!isRecord(schedule) || schedule.metric !== "per_1000_tokens" || !isRecord(schedule.value)) return null
  const rates = schedule.value
  const keys = ["input", "output", "cache_read", "cache_write"]
  if (Object.keys(schedule).some((key) => key !== "metric" && key !== "value")) return null
  if (Object.keys(rates).some((key) => !keys.includes(key)
    && !(keys.some((rate) => `${rate}_tiers` === key) && Array.isArray(rates[key]) && rates[key].length === 0))) return null
  const normalized: JsonRecord = {}
  for (const key of keys) {
    const rate = rates[key]
    if (rate == null && key.startsWith("cache_")) continue
    if (typeof rate !== "number") return null
    normalized[key] = rate * 1000
  }
  return readTrueFoundryPrivateRates(normalized)
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function integrationPricing(config: JsonRecord, manifestCost: unknown): JsonRecord {
  if (isPublicTrueFoundryPricing(manifestCost)) return config
  const { cost: _cost, ...facts } = config
  const cost = readPrivatePricing(manifestCost)
  return cost ? { ...facts, privatePricing: { cost } } : facts
}

export function isPublicTrueFoundryPricing(schedule: unknown): boolean {
  return schedule == null || (isRecord(schedule) && schedule.metric === "public_cost" && schedule.value == null
    && Object.keys(schedule).every((key) => key === "metric" || key === "value"))
}

function publicPricingIdentity(match: NonNullable<ReturnType<typeof matchTrueFoundryConcreteModel>["match"]>, integration: TrueFoundryConcreteModel) {
  return { provider: match.provider.id, nativeId: match.model.id, hint: integration.providerHint, account: integration.account,
    foundationModel: integration.foundationModel, manifestModelId: integration.manifestModelId }
}

/** Revalidate the entire published rate, including cache and tier fields. */
export function canReuseTrueFoundryPublicPrice(config: JsonRecord, catalog: readonly ModelsDevProvider[] | null): boolean {
  const identity = readTrueFoundryPublicIdentity(config.pricingIdentity)
  if (!identity || !hasModelsDevPrice(config.cost)) return false
  if (catalog === null) return true
  const matches = catalog.flatMap(({ id, models }) => id === identity.provider ? models.filter((model) => model.id === identity.nativeId) : [])
  return matches.length === 1 && isDeepStrictEqual(matches[0]?.config.cost, config.cost)
}

export function trueFoundryIntegratedModelConfig(id: string, providers: readonly ModelsDevProvider[], integration: TrueFoundryConcreteModel, aliases: readonly string[] = []): JsonRecord {
  const { match, capabilities } = matchTrueFoundryConcreteModel(id, providers, integration)
  const config = integrationPricing(trueFoundryModelConfig(id, capabilities, match !== null), integration.manifestCost)
  const pricingSource = isPublicTrueFoundryPricing(integration.manifestCost) ? {}
    : { pricingSource: config.privatePricing ? "provider_manifest" : "private_unsupported" }
  return { ...config, ...pricingSource, ...(aliases.length ? { pricingAliases: aliases } : {}), ...(match ? { pricingIdentity: publicPricingIdentity(match, integration) } : {}), pricingIdentities: [...new Set([integration.modelId, match?.model.id, ...aliases].filter((value): value is string => Boolean(value)))] }
}

export function hasTrueFoundryUpfrontPrice({ config }: { config: JsonRecord }): boolean {
  const price = (entry: unknown) => {
    if (!isRecord(entry) || entry.pricingSource === "private_unsupported" || Object.hasOwn(entry, "legacyPricingEvidence")) return null
    if (Object.hasOwn(entry, "privatePricing")) return isRecord(entry.privatePricing) ? readTrueFoundryPrivateRates(entry.privatePricing.cost) : null
    return entry.pricingSource !== "provider_manifest" && hasModelsDevPrice(entry.cost) ? entry.cost : null
  }
  if (config.routePricingUnsupported === true) return false
  if (!Array.isArray(config.pricingTargets)) return price(config) != null
  const costs = config.pricingTargets.map(price)
  return costs[0] != null && costs.every((cost) => isDeepStrictEqual(cost, costs[0]))
}

export type TrueFoundryServingTarget = { target: string; integration?: TrueFoundryConcreteModel; aliases?: readonly string[]; priorPrivateSource?: TrueFoundryPrivateSource }

export function trueFoundryVirtualModelConfig(id: string, targets: readonly TrueFoundryServingTarget[], providers: readonly ModelsDevProvider[], routePricingUnsupported: boolean): JsonRecord {
  const base = trueFoundryModelConfig(id, null)
  const matches = targets.map(({ target, integration, aliases, priorPrivateSource }) => ({
    target, aliases, integration, priorPrivateSource, ...matchTrueFoundryConcreteModel(target, providers, integration),
  }))
  const configs = matches.flatMap(({ capabilities }) => capabilities ? [capabilities.model.config] : [])
  const first = configs.length === matches.length ? configs[0] : undefined
  const common = Object.fromEntries(COPIED_FACTS.flatMap((key) => {
    const value = first?.[key]
    return value !== undefined && configs.every((config) => isDeepStrictEqual(config[key], value)) ? [[key, value]] : []
  }))
  const pricingTargets = matches.map(({ target, aliases, integration, match, priorPrivateSource }): JsonRecord => {
    const candidateCost = match?.model.config.cost
    const cost = hasModelsDevPrice(candidateCost) ? candidateCost : null
    const retainPrivateSource = priorPrivateSource && (!integration || (isPublicTrueFoundryPricing(integration.manifestCost) && cost === null))
    const pricing: JsonRecord = retainPrivateSource ? { pricingSource: priorPrivateSource, cost: null }
      : integrationPricing({ cost }, integration?.manifestCost)
    const source = integration && !isPublicTrueFoundryPricing(integration.manifestCost)
      ? { pricingSource: pricing.privatePricing ? "provider_manifest" : "private_unsupported" } : {}
    return {
      target,
      ...(aliases?.length ? { aliases } : {}),
      sources: match && !retainPrivateSource ? [{ provider: match.provider.id, model: match.model.id }] : [],
      ...(routePricingUnsupported ? { cost: null, ...(retainPrivateSource ? { pricingSource: priorPrivateSource } : {}) } : pricing),
      ...source,
      ...(!routePricingUnsupported && pricing.cost != null && integration && match ? { pricingIdentity: publicPricingIdentity(match, integration) } : {}),
    }
  })
  const cost = pricingTargets[0]?.cost
  const uniform = cost != null && pricingTargets.every((entry) => isDeepStrictEqual(entry.cost, cost))
  return { ...base, ...common, ...(uniform ? { cost } : {}), ...(routePricingUnsupported ? { routePricingUnsupported: true } : {}),
    pricingTargets, tool_call: !configs.some((config) => config.tool_call === false) }
}

export function servedTrueFoundryModel<T extends { config: JsonRecord }>(model: T, trackUsageCosts: boolean): T {
  const served = publicTrueFoundryModelConfig(model.config)
  const config = trackUsageCosts ? served : Object.fromEntries(Object.entries(served).filter(([key]) => key !== "cost"))
  return { ...model, config }
}
