import type { GatewayRequestProtocol } from "@openwork/types/den/gateway"
import { isTrueFoundryProviderId, splitTrueFoundryModelId } from "@openwork-ee/gateway-catalog/truefoundry"
import { withBedrockMantleProvider, withMicrosoftFoundryProvider } from "@openwork-ee/gateway-catalog"
import { readProviderCatalog } from "./models/catalog.js"

export type ModelPrice = {
  input: number
  output: number
  cacheRead: number | null
  cacheWrite: number | null
  reasoning: number | null
  contextTiers?: { above: number; price: ModelPrice }[]
}

export type PricingCatalog = {
  getModelPrice(providerId: string, modelId: string, responseModel?: string | null): ModelPrice | null
}

export type CostEstimateInput = {
  providerId: string
  modelId: string
  responseModel?: string | null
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

export function trueFoundryRequestPricing(settings: unknown, modelId: string, config: unknown): PricingCatalog {
  const price = readModelPrice(config)
  const fixed = fixedModelPricing("truefoundry", modelId, price)
  if (price) return fixed
  const upstream = isRecord(settings) && isRecord(settings.truefoundry) ? settings.truefoundry.upstream : null
  const model: unknown = Array.isArray(upstream) ? upstream.find((entry: unknown) => isRecord(entry) && entry.id === modelId) : null
  if (!isRecord(model) || !isRecord(model.config) || !Array.isArray(model.config.pricingTargets)) return fixed
  const targets: unknown[] = model.config.pricingTargets

  return {
    getModelPrice(provider, selected, response) {
      if (provider !== "truefoundry" || selected !== modelId || !response || response === selected) return null
      const matches = targets.filter((entry: unknown) => isRecord(entry) && typeof entry.target === "string" &&
        (entry.target === response || splitTrueFoundryModelId(entry.target).model === response))
      return matches.length === 1 ? readModelPrice(matches[0]) : null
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
  let price = catalog.getModelPrice(input.providerId, input.modelId, input.responseModel)
  if (!price) return null
  if (input.inputTokens === null || input.outputTokens === null
    || Object.values(input).some((value) => typeof value === "number" && (!Number.isFinite(value) || value < 0))) return null
  const disjointCache = input.protocol === "anthropic_messages" || input.protocol === "bedrock_converse"
    || (!input.protocol && (input.providerId === "anthropic" || input.providerId === "amazon-bedrock" || input.providerId === "google-vertex-anthropic" || input.providerId === "microsoft-foundry"))
  const cache = tokens(input.cacheReadTokens) + tokens(input.cacheWriteTokens)
  const contextTokens = input.inputTokens + (disjointCache ? cache : 0)
  const uncachedInput = input.inputTokens - (disjointCache ? 0 : cache)
  if (uncachedInput < 0) return null
  for (const tier of price.contextTiers ?? []) if (contextTokens > tier.above) price = tier.price
  const separateReasoning = input.protocol === "google_generate_content"
  const microUsd =
    uncachedInput * price.input +
    tokens(input.outputTokens) * price.output +
    tokens(input.cacheReadTokens) * (price.cacheRead ?? price.input) +
    tokens(input.cacheWriteTokens) * (price.cacheWrite ?? price.input) +
    (separateReasoning ? tokens(input.reasoningTokens) * (price.reasoning ?? price.output) : 0)
  return Number.isSafeInteger(Math.round(microUsd)) ? Math.round(microUsd) : null
}
