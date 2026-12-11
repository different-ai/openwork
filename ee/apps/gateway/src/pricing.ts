import { isDeepStrictEqual } from "node:util"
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
  kind?: "virtual_route"
  getModelPrice(providerId: string, modelId: string, responseModel?: string | null): ModelPrice | null
  getRouteUpperBoundPrice?(providerId: string, modelId: string): ModelPrice | null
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

function maximumRates(prices: readonly ModelPrice[]): ModelPrice {
  const max = (rate: (price: ModelPrice) => number) => prices.reduce((highest, price) => Math.max(highest, rate(price)), 0)
  return {
    input: max((price) => price.input),
    output: max((price) => price.output),
    cacheRead: max((price) => price.cacheRead ?? price.input),
    cacheWrite: max((price) => price.cacheWrite ?? price.input),
    reasoning: max((price) => price.reasoning ?? price.output),
  }
}

function priceAtContext(price: ModelPrice, applies: (threshold: number) => boolean): ModelPrice {
  let effective = price
  for (const tier of price.contextTiers ?? []) if (applies(tier.above)) effective = tier.price
  return effective
}

function upperBoundPrice(prices: readonly ModelPrice[]): ModelPrice {
  const thresholds = [...new Set(prices.flatMap((price) => price.contextTiers?.map(({ above }) => above) ?? []))].sort((a, b) => a - b)
  return {
    ...maximumRates(prices),
    contextTiers: thresholds.map((above) => ({
      above,
      price: maximumRates(prices.map((price) => priceAtContext(price, (threshold) => threshold <= above))),
    })),
  }
}

function trueFoundryCollisionKey(model: string): string {
  return model.replace(/^(?:(?:af|apac|ca|eu|global|me|sa|us|ai21|amazon|anthropic|cohere|deepseek|google|meta|minimax|mistral|nvidia|openai|qwen|stability|twelvelabs|writer)\.)+/i, "")
}

export function trueFoundryRequestPricing(settings: unknown, modelId: string, config: unknown): PricingCatalog {
  const upstream = isRecord(settings) && isRecord(settings.truefoundry) ? settings.truefoundry.upstream : null
  const model: unknown = Array.isArray(upstream) ? upstream.find((entry: unknown) => isRecord(entry) && entry.id === modelId) : null
  if (!isRecord(model) || !isRecord(model.config) || !("pricingTargets" in model.config)) {
    return fixedModelPricing("truefoundry", modelId, readModelPrice(config))
  }
  const entries: unknown[] = Array.isArray(model.config.pricingTargets) ? model.config.pricingTargets : []
  const targets = entries.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.target !== "string" || !entry.target) return []
    const { model } = splitTrueFoundryModelId(entry.target)
    return [{ id: entry.target, model, underlying: trueFoundryCollisionKey(model), price: readModelPrice(entry) }]
  })
  const prices = targets.flatMap(({ price }) => price ? [price] : [])
  const firstPrice = prices[0]
  const allPriced = firstPrice !== undefined && prices.length === entries.length
  const uniform = allPriced && prices.every((price) => isDeepStrictEqual(price, firstPrice)) ? firstPrice : null
  const upperBound = allPriced && !uniform ? upperBoundPrice(prices) : null
  const alias = splitTrueFoundryModelId(modelId).model
  const isSelected = (provider: string, selected: string) => provider === "truefoundry" && selected === modelId
  return {
    kind: "virtual_route",
    getModelPrice(provider, selected, response) {
      if (!isSelected(provider, selected)) return null
      if (uniform) return uniform
      if (!response) return null
      const exact = targets.filter(({ id }) => id === response)
      if (exact.length) return exact.length === 1 ? exact[0]?.price ?? null : null
      if (response === selected || response === alias) return null
      const underlying = trueFoundryCollisionKey(response)
      const matches = targets.filter((target) => target.underlying === underlying || target.model.endsWith(`.${underlying}`))
      const [target] = matches
      return matches.length === 1 && target?.model === response ? target.price : null
    },
    getRouteUpperBoundPrice(provider, selected) {
      return isSelected(provider, selected) ? upperBound : null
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
  const basePrice = catalog.getModelPrice(input.providerId, input.modelId, input.responseModel)
  if (!basePrice) return null
  if (input.inputTokens === null || input.outputTokens === null
    || Object.values(input).some((value) => typeof value === "number" && (!Number.isFinite(value) || value < 0))) return null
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
