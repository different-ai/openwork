import type { BudgetAuthority } from "@openwork/types/den/inference"

/**
 * TrueFoundry is a customer-run AI gateway, not a models.dev provider. Den and
 * the gateway both see one synthetic `truefoundry` catalog provider with no
 * models: each organization's models come from syncing its own TrueFoundry
 * tenant, and the upstream URL always comes from the provider's
 * `settings.upstreamBaseUrl` (the tenant's OpenAI-compatible `/api/llm` base).
 *
 * Every person calls TrueFoundry with their own personal access token, which
 * OpenWork creates with the organization's TrueFoundry admin key. TrueFoundry
 * budgets and logs those tokens; OpenWork prices and limits them only when the
 * provider tracks usage costs in OpenWork, for models with public pricing.
 */

export const TRUEFOUNDRY_PROVIDER_ID = "truefoundry"
export const TRUEFOUNDRY_PROVIDER_NAME = "TrueFoundry"
export const TRUEFOUNDRY_NPM = "@ai-sdk/openai-compatible"
export const TRUEFOUNDRY_ENV = ["TRUEFOUNDRY_API_KEY"] as const
export const TRUEFOUNDRY_DOC_URL = "https://www.truefoundry.com/docs/ai-gateway"

/**
 * Subject of the TrueFoundry admin key row inside the provider's member
 * credential set. The gateway only reads the caller's member id in member
 * sets, so this row is used for syncing and creating tokens, never for inference.
 */
export const TRUEFOUNDRY_ADMIN_CREDENTIAL_SUBJECT = "truefoundry_admin"

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function isTrueFoundryProviderId(providerId: string): boolean {
  return providerId === TRUEFOUNDRY_PROVIDER_ID
}

export function splitTrueFoundryModelId(id: string): { account: string | null; model: string } {
  const slash = id.indexOf("/")
  return slash > 0 ? { account: id.slice(0, slash), model: id.slice(slash + 1) } : { account: null, model: id }
}

/**
 * "Track usage costs in OpenWork" on a TrueFoundry provider's settings
 * (settings.truefoundry.trackUsageCosts). Off unless explicitly on.
 */
export function trueFoundryTracksUsageCosts(settings: unknown): boolean {
  return isRecord(settings) && isRecord(settings.truefoundry) && settings.truefoundry.trackUsageCosts === true
}

/** The models.dev-shaped provider entry, without models. */
export function trueFoundryCatalogEntry(): JsonRecord {
  return { id: TRUEFOUNDRY_PROVIDER_ID, name: TRUEFOUNDRY_PROVIDER_NAME, npm: TRUEFOUNDRY_NPM, env: [...TRUEFOUNDRY_ENV], doc: TRUEFOUNDRY_DOC_URL, models: {} }
}

/** Adds the synthetic provider to a models.dev payload. A real upstream entry wins. */
export function withTrueFoundryProvider(raw: unknown): JsonRecord {
  const catalog = isRecord(raw) ? raw : {}
  if (isRecord(catalog[TRUEFOUNDRY_PROVIDER_ID])) return catalog
  return { ...catalog, [TRUEFOUNDRY_PROVIDER_ID]: trueFoundryCatalogEntry() }
}

export function trueFoundryBudgetAuthority(settings: unknown): BudgetAuthority {
  return isRecord(settings) && isRecord(settings.truefoundry) && settings.truefoundry.budgetAuthority === "provider" ? "provider" : "openwork"
}

export const TRUEFOUNDRY_PRICING_CACHE_TTL_MS = 24 * 60 * 60 * 1000

export const TRUEFOUNDRY_MAX_TOKEN_COUNTER = 2 ** 31 - 1
const MAX_PRIVATE_RATE_USD_PER_MILLION = Math.floor(Number.MAX_SAFE_INTEGER / (5 * TRUEFOUNDRY_MAX_TOKEN_COUNTER))

export function readTrueFoundryPrivateRates(cost: unknown) {
  if (!isRecord(cost) || Object.keys(cost).some((key) => !["input", "output", "cache_read", "cache_write"].includes(key))) return null
  const { input, output, cache_read, cache_write } = cost
  const valid = (rate: unknown): rate is number => typeof rate === "number" && Number.isFinite(rate)
    && rate >= 0 && rate <= MAX_PRIVATE_RATE_USD_PER_MILLION
  if (!valid(input) || !valid(output) || (cache_read != null && !valid(cache_read)) || (cache_write != null && !valid(cache_write))) return null
  return { input, output, ...(cache_read == null ? {} : { cache_read }), ...(cache_write == null ? {} : { cache_write }) }
}

export function isFreshTrueFoundryPricing(value: unknown, now: number): boolean {
  return typeof value === "number" && value <= now && now - value < TRUEFOUNDRY_PRICING_CACHE_TTL_MS
}

export function isTrueFoundryAzure(value: string | null): boolean {
  return value !== null && /(?:^|[-_/])(?:azure|foundry)(?:$|[-_/])/i.test(value)
}

export function readTrueFoundryPublicIdentity(value: unknown) {
  if (!isRecord(value) || typeof value.provider !== "string" || !value.provider
    || typeof value.hint !== "string" || !value.hint || typeof value.nativeId !== "string" || !value.nativeId || /^arn:/i.test(value.nativeId)) return null
  if ([value.provider, value.hint, value.account].some((part) => typeof part === "string" && isTrueFoundryAzure(part))
    && value.foundationModel !== value.nativeId) return null
  return { provider: value.provider, nativeId: value.nativeId }
}

export const TRUEFOUNDRY_ROUTE_TARIFF_CHECK_VERSION = 1

export function hasUncheckedTrueFoundryPrivateRoutePricing(config: JsonRecord): boolean {
  return config.routeTariffCheckVersion !== TRUEFOUNDRY_ROUTE_TARIFF_CHECK_VERSION && Array.isArray(config.pricingTargets)
    && config.pricingTargets.some((target: unknown) => isRecord(target) && Object.hasOwn(target, "privatePricing"))
}

export function publicTrueFoundryModelConfig(config: JsonRecord): JsonRecord {
  const { routeTariffCheckVersion: _tariffCheck, pricingTargets: _targets, pricingProvenance: _provenance, privatePricing: _private, pricingVerifiedAt: _verifiedAt, pricingDegraded: _degraded, pricingIdentities: _identities, pricingAliases: _aliases, pricingIdentity: _identity, pricingSource: _source, privateTargetHistory: _targetHistory, legacyPricingEvidence: _legacy, routePricingUnsupported: _routePricingUnsupported, ...publicConfig } = config
  return publicConfig
}
