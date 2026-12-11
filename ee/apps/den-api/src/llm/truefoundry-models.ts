import { isDeepStrictEqual } from "node:util"
import { splitTrueFoundryModelId } from "@openwork-ee/gateway-catalog/truefoundry"
import type { ModelsDevModel, ModelsDevProvider } from "./models-dev.js"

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

export function isTrueFoundryAzure(value: string | null): boolean {
  return value !== null && /(?:^|[-_/])(?:azure|foundry)(?:$|[-_/])/i.test(value)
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

function exactProviderHints(account: string | null, providerHint: string | null, known: ReadonlySet<string>): readonly string[] {
  if (providerHint) {
    const hint = providerHint.toLowerCase()
    return Object.hasOwn(EXACT_PROVIDER_ALIASES, hint) ? EXACT_PROVIDER_ALIASES[hint] ?? [] : [hint]
  }
  if (!account) return []
  const name = account.toLowerCase()
  if (known.has(name)) return [name]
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

export function trueFoundryModelConfig(id: string, match: ReturnType<typeof matchTrueFoundryModel>, includeCost = true): JsonRecord {
  if (!match) return { id, name: id, tool_call: true, modalities: { input: ["text"], output: ["text"] } }
  const facts = Object.fromEntries([...COPIED_FACTS, ...(includeCost ? PRICE_FACTS : [])].flatMap((key) => match.model.config[key] === undefined ? [] : [[key, match.model.config[key]]]))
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
  return provider && exact ? { provider, model: exact } : null
}

export function withoutTrueFoundryPricing(config: JsonRecord): JsonRecord {
  const { cost: _cost, pricingProvenance: _provenance, pricingTargets, ...facts } = config
  return pricingTargets === undefined ? facts : { ...facts, pricingTargets: [] }
}

export type TrueFoundryConcreteModel = { modelId: string | null; account: string | null; providerHint: string | null }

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
  const match = !nativeId || /^arn:/i.test(nativeId) ? null : order.flatMap((providerId) => {
    const provider = byId.get(providerId)
    const model = provider?.models.find((entry) => entry.id === nativeId)
    return provider && model ? [{ provider, model }] : []
  })[0] ?? null
  const nativeCapabilities = !match && integration && nativeId && !/^arn:/i.test(nativeId) ? matchTrueFoundryModel(nativeId, providers) : null
  const capabilities = match ?? nativeCapabilities ?? (integration && !azure ? matchTrueFoundryModel(id, providers) : null)
  return { match, capabilities }
}

export type TrueFoundryServingTarget = { target: string; integration?: TrueFoundryConcreteModel; aliases?: readonly string[] }

export function trueFoundryVirtualModelConfig(id: string, targets: readonly TrueFoundryServingTarget[], providers: readonly ModelsDevProvider[]): JsonRecord {
  const base = trueFoundryModelConfig(id, null)
  const matches = targets.map(({ target, integration, aliases }) => ({
    target, aliases, ...matchTrueFoundryConcreteModel(target, providers, integration),
  }))
  const configs = matches.flatMap(({ capabilities }) => capabilities ? [capabilities.model.config] : [])
  const first = configs.length === matches.length ? configs[0] : undefined
  const common = Object.fromEntries(COPIED_FACTS.flatMap((key) => {
    const value = first?.[key]
    return value !== undefined && configs.every((config) => isDeepStrictEqual(config[key], value)) ? [[key, value]] : []
  }))
  const pricingTargets = matches.map(({ target, aliases, match }) => ({
    target,
    ...(aliases?.length ? { aliases } : {}),
    sources: match ? [{ provider: match.provider.id, model: match.model.id }] : [],
    cost: match?.model.config.cost ?? null,
  }))
  const cost = pricingTargets[0]?.cost
  const uniform = cost != null && pricingTargets.every((entry) => isDeepStrictEqual(entry.cost, cost))
  return { ...base, ...common, ...(uniform ? { cost } : {}), pricingTargets, tool_call: !configs.some((config) => config.tool_call === false) }
}

export function servedTrueFoundryModel<T extends { config: JsonRecord }>(model: T, trackUsageCosts: boolean): T {
  const { pricingTargets: _targets, pricingProvenance: _provenance, ...served } = model.config
  const config = trackUsageCosts ? served : Object.fromEntries(Object.entries(served).filter(([key]) => key !== "cost"))
  return { ...model, config }
}
