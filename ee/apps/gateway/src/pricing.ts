import { isDeepStrictEqual } from "node:util"
import type { GatewayRequestProtocol } from "@openwork/types/den/gateway"
import { hasUncheckedTrueFoundryPrivateRoutePricing, isFreshTrueFoundryPricing, isTrueFoundryAzure, isTrueFoundryProviderId, readTrueFoundryPrivateRates, readTrueFoundryPublicIdentity, splitTrueFoundryModelId, TRUEFOUNDRY_MAX_TOKEN_COUNTER } from "@openwork-ee/gateway-catalog/truefoundry"
import { withBedrockMantleProvider, withMicrosoftFoundryProvider } from "@openwork-ee/gateway-catalog"
import { readProviderCatalog } from "./models/catalog.js"

export type ModelPrice = {
  input: number
  output: number
  cacheRead: number | null
  cacheWrite: number | null
  reasoning: number | null
  source?: "provider_manifest"
  contextTiers?: { above: number; price: ModelPrice }[]
}

type ResolvedModel = { kind: "target"; id: string; price: ModelPrice | null } | { kind: "echo" } | { kind: "unverified" }

export type PricingCatalog = {
  operatorRevision?: string
  kind?: "virtual_route"
  getModelPrice(providerId: string, modelId: string, responseModel?: string | null, resolvedModel?: string | null): ModelPrice | null
  resolveUpstreamModel?(model: string): ResolvedModel
}

export type CostEstimateInput = {
  providerId: string
  modelId: string
  responseModel?: string | null
  resolvedModel?: string | null
  protocol?: GatewayRequestProtocol
  inputTokens: number | null
  outputTokens: number | null
  cacheReadTokens: number | null
  cacheWriteTokens: number | null
  reasoningTokens: number | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readPrice(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null
}

export function readModelPrice(model: unknown): ModelPrice | null {
  if (!isRecord(model) || !isRecord(model.cost)) return null
  const input = readPrice(model.cost.input)
  const output = readPrice(model.cost.output)
  if (input === null || output === null) return null
  const contextTiers: { above: number; price: ModelPrice }[] = []
  if (Array.isArray(model.cost.tiers)) {
    for (const entry of model.cost.tiers) {
      if (!isRecord(entry) || !isRecord(entry.tier) || entry.tier.type !== "context") continue
      const above = readPrice(entry.tier.size)
      const price = readModelPrice({ cost: { ...model.cost, ...entry, tiers: undefined, context_over_200k: undefined } })
      if (above !== null && price) contextTiers.push({ above, price })
    }
  } else if (isRecord(model.cost.context_over_200k)) {
    const price = readModelPrice({ cost: { ...model.cost, ...model.cost.context_over_200k, context_over_200k: undefined } })
    if (price) contextTiers.push({ above: 200_000, price })
  }
  return {
    input,
    output,
    cacheRead: readPrice(model.cost.cache_read),
    cacheWrite: readPrice(model.cost.cache_write),
    reasoning: readPrice(model.cost.reasoning),
    contextTiers: contextTiers.sort((a, b) => a.above - b.above),
  }
}

export function createPricingCatalog(raw: unknown): PricingCatalog {
  const prices = new Map<string, ModelPrice>()
  if (isRecord(raw)) {
    for (const [providerId, provider] of Object.entries(raw)) {
      if (!isRecord(provider) || !isRecord(provider.models)) continue
      for (const [modelId, model] of Object.entries(provider.models)) {
        const price = readModelPrice(model)
        if (price) prices.set(`${providerId}\u001f${modelId}`, price)
      }
    }
  }
  return {
    getModelPrice(providerId, modelId) {
      return prices.get(`${providerId}\u001f${modelId}`) ?? null
    },
  }
}

export function fixedModelPricing(providerId: string, modelId: string, price: ModelPrice | null): PricingCatalog {
  const responseModelId = isTrueFoundryProviderId(providerId) ? splitTrueFoundryModelId(modelId).model : modelId
  return {
    getModelPrice(provider, model) {
      if (provider !== providerId) return null
      return model === modelId || (model !== "" && model === responseModelId) ? price : null
    },
  }
}

function priceAtContext(price: ModelPrice, applies: (threshold: number) => boolean): ModelPrice {
  let effective = price
  for (const tier of price.contextTiers ?? []) if (applies(tier.above)) effective = tier.price
  return effective
}

function trueFoundryCollisionKey(model: string): string {
  return model.replace(/^(?:(?:af|apac|au|ca|eu|global|jp|me|sa|us|ai21|amazon|anthropic|cohere|deepseek|google|meta|minimax|mistral|nvidia|openai|qwen|stability|twelvelabs|writer)\.)+/i, "")
}

const trueFoundrySnapshot = /(?:[-_@](\d{4}-\d{2}-\d{2}|\d{8})(?:-v\d+(?::\d+)?)?|-v\d+:\d+)$/i

function directQualifiers(id: string) {
  const { model } = splitTrueFoundryModelId(id)
  return {
    family: trueFoundryCollisionKey(model).replace(trueFoundrySnapshot, ""),
    date: trueFoundrySnapshot.exec(model)?.[1]?.replaceAll("-", ""),
    region: /^(af|apac|au|ca|eu|global|jp|me|sa|us)\./i.exec(model)?.[1]?.toLowerCase(),
  }
}

function trueFoundryPrice(config: unknown): ModelPrice | null {
  if (!isRecord(config) || config.pricingSource === "private_unsupported" || Object.hasOwn(config, "legacyPricingEvidence")) return null
  if (!Object.hasOwn(config, "privatePricing")) return config.pricingSource === "provider_manifest" ? null : readModelPrice(config)
  if (!isRecord(config.privatePricing)) return null
  const rates = readTrueFoundryPrivateRates(config.privatePricing.cost)
  return rates ? { input: rates.input, output: rates.output, cacheRead: rates.cache_read ?? null,
    cacheWrite: rates.cache_write ?? null, reasoning: null, contextTiers: [], source: "provider_manifest" } : null
}

export function trueFoundryRequestPricing(settings: unknown, modelId: string, config: unknown, now = Date.now()): PricingCatalog {
  const provider = isRecord(settings) && isRecord(settings.truefoundry) ? settings.truefoundry : null
  const upstream = provider?.upstream
  const model: unknown = Array.isArray(upstream) ? upstream.find((entry: unknown) => isRecord(entry) && entry.id === modelId) : null
  const saved = isRecord(model) && isRecord(model.config) ? model.config : null
  if ((!saved && (Array.isArray(upstream) || Array.isArray(provider?.catalog))) || saved?.routePricingUnsupported === true
    || (saved && hasUncheckedTrueFoundryPrivateRoutePricing(saved))
    || (saved?.pricingDegraded === true && !isFreshTrueFoundryPricing(saved.pricingVerifiedAt, now))) return { getModelPrice: () => null }
  const requiresEvidence = Array.isArray(provider?.catalog) || saved?.pricingDegraded === true
  if (!saved || !("pricingTargets" in saved)) {
    const isPrivate = saved && Object.hasOwn(saved, "privatePricing")
    const identity = saved?.pricingIdentity
    const azure = isTrueFoundryAzure(splitTrueFoundryModelId(modelId).account)
    const unverified = !isPrivate && ((azure || (requiresEvidence && saved?.pricingProvenance === "integration") || identity != null)
      ? !readTrueFoundryPublicIdentity(identity) : requiresEvidence && saved?.pricingProvenance == null)
    const price = unverified ? null : trueFoundryPrice(saved ?? config)
    const ids = [modelId, splitTrueFoundryModelId(modelId).model, ...(Array.isArray(saved?.pricingIdentities) ? saved.pricingIdentities.filter((entry): entry is string => typeof entry === "string") : [])]
    const identities = ids.map(directQualifiers)
    return {
      getModelPrice(provider, selected, response, resolved) {
        if (provider !== "truefoundry" || !ids.includes(selected)) return null
        for (const value of [response, resolved]) {
          if (!value) continue
          const actual = directQualifiers(value)
          const matches = identities.filter(({ family }) => family === actual.family)
          if (matches.some(({ date, region }) => (date && actual.date && date !== actual.date) || (region && actual.region && region !== actual.region))) return null
          if (price?.source === "provider_manifest" && !matches.length) return null
        }
        if (price?.source === "provider_manifest" && resolved && !ids.includes(resolved)) return null
        return price
      },
      resolveUpstreamModel: (id) => id === modelId ? { kind: "target", id, price } : { kind: "unverified" },
    }
  }
  const entries: unknown[] = Array.isArray(saved.pricingTargets) ? saved.pricingTargets : []
  const targets = entries.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.target !== "string" || !entry.target) return []
    const ids = [entry.target, ...(Array.isArray(entry.aliases) ? entry.aliases.filter((id): id is string => typeof id === "string") : [])]
    const models = ids.map((id) => splitTrueFoundryModelId(id).model)
    if (Array.isArray(entry.sources)) {
      for (const source of entry.sources) if (isRecord(source) && typeof source.model === "string") models.push(source.model)
    }
    const publicPrice = !Object.hasOwn(entry, "privatePricing")
    const identity = entry.pricingIdentity
    const needsIdentity = requiresEvidence || identity != null || isTrueFoundryAzure(splitTrueFoundryModelId(entry.target).account)
    return [{ ids, models, price: publicPrice && needsIdentity && !readTrueFoundryPublicIdentity(identity) ? null : trueFoundryPrice(entry) }]
  })
  const prices = targets.flatMap(({ price }) => price ? [price] : [])
  const firstPrice = prices[0]
  const allPriced = firstPrice !== undefined && prices.length === entries.length
  const rate = (price: ModelPrice) => { const { source: _source, ...rates } = price; return rates }
  const uniform = allPriced && prices.every((price) => isDeepStrictEqual(rate(price), rate(firstPrice)))
    ? prices.find(({ source }) => source === "provider_manifest") ?? firstPrice
    : null
  const alias = splitTrueFoundryModelId(modelId).model
  const isSelected = (provider: string, selected: string) => provider === "truefoundry" && selected === modelId
  const exactTargets = (id: string) => targets.filter(({ ids }) => ids.includes(id))
  const resolveUpstreamModel = (value: string): ResolvedModel => {
    if (value === modelId || value === alias) return { kind: "echo" }
    const exact = exactTargets(value)
    if (exact.length === 1 && exact[0]) return { kind: "target", id: value, price: exact[0].price }
    if (exact.length > 1) return { kind: "unverified" }
    const suffixes = targets.flatMap(({ ids, price }) => {
      const id = ids.find((id) => id.includes("/") && (value.endsWith(`/${id}`) || value.endsWith(`:${id}`)))
      return id ? [{ id, price }] : []
    })
    const [suffix] = suffixes
    return suffixes.length === 1 && suffix ? { kind: "target", ...suffix } : { kind: "unverified" }
  }
  return {
    kind: "virtual_route",
    resolveUpstreamModel,
    getModelPrice(provider, selected, response, resolvedModel) {
      if (!isSelected(provider, selected)) return null
      if (resolvedModel != null) {
        const resolved = resolveUpstreamModel(resolvedModel)
        if (resolved.kind === "target") return resolved.price
        if (resolved.kind === "unverified") return uniform
      }
      if (uniform) return uniform
      if (!response || response === selected) return null
      const exact = exactTargets(response)
      if (exact.length) return exact.length === 1 ? exact[0]?.price ?? null : null
      if (response === alias) return null
      const underlying = trueFoundryCollisionKey(response)
      const shortMatches = targets.filter(({ models }) => models.some((model) => model === response || trueFoundryCollisionKey(model).includes(underlying)))
      const [target] = shortMatches
      return shortMatches.length === 1 && target?.models.includes(response) ? target.price : null
    },
  }
}

let fileCatalog: PricingCatalog | null = null

export function loadPricingCatalogFromFile(): PricingCatalog {
  if (!fileCatalog) {
    const parsed: unknown = readProviderCatalog()
    fileCatalog = createPricingCatalog(isRecord(parsed) ? withMicrosoftFoundryProvider(withBedrockMantleProvider(parsed)) : parsed)
  }
  return fileCatalog
}

function tokens(value: number | null) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0
}

export function estimateCostMicroUsd(input: CostEstimateInput, catalog: PricingCatalog = loadPricingCatalogFromFile()): number | null {
  const basePrice = catalog.getModelPrice(input.providerId, input.modelId, input.responseModel, input.resolvedModel)
  if (!basePrice) return null
  if (input.inputTokens === null || input.outputTokens === null
    || Object.values(input).some((value) => typeof value === "number" && (!Number.isFinite(value) || value < 0))) return null
  if ((basePrice.source === "provider_manifest" || catalog.operatorRevision) && [input.inputTokens, input.outputTokens, input.cacheReadTokens, input.cacheWriteTokens, input.reasoningTokens]
    .some((count) => count !== null && (!Number.isSafeInteger(count) || count > TRUEFOUNDRY_MAX_TOKEN_COUNTER))) return null
  const disjointCache = input.protocol === "anthropic_messages" || input.protocol === "bedrock_converse"
    || (!input.protocol && (input.providerId === "anthropic" || input.providerId === "amazon-bedrock" || input.providerId === "google-vertex-anthropic" || input.providerId === "microsoft-foundry"))
  const cache = tokens(input.cacheReadTokens) + tokens(input.cacheWriteTokens)
  const contextTokens = input.inputTokens + (disjointCache ? cache : 0)
  const uncachedInput = input.inputTokens - (disjointCache ? 0 : cache)
  if (uncachedInput < 0) return null
  const price = priceAtContext(basePrice, (threshold) => contextTokens > threshold)
  const separateReasoning = input.protocol === "google_generate_content"
  const microUsd =
    uncachedInput * price.input +
    tokens(input.outputTokens) * price.output +
    tokens(input.cacheReadTokens) * (price.cacheRead ?? price.input) +
    tokens(input.cacheWriteTokens) * (price.cacheWrite ?? price.input) +
    (separateReasoning ? tokens(input.reasoningTokens) * (price.reasoning ?? price.output) : 0)
  return Number.isSafeInteger(Math.round(microUsd)) ? Math.round(microUsd) : null
}
