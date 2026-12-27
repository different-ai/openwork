import {
  createGatewayUsageLimits,
  gatewayProviderUsageLimitsEnabled,
  safeUsageDatabaseCode,
  type GatewayUsageScope,
  type GatewayUsageSnapshot,
} from "@openwork-ee/den-db/gateway-usage-limits"
import {
  gatewayAccountingUnavailableResponse,
  gatewayUsageLimitResponse,
} from "@openwork/types/den/gateway-usage-limits"
import type { GatewayRequestProtocol } from "@openwork/types/den/gateway"
import type { ProtocolFamily } from "@openwork-ee/gateway-upstreams"
import { loadPricingCatalogFromFile, type PricingCatalog } from "./pricing.js"
import type { GatewayTranscription } from "./transcription.js"

export type GatewayUsagePreflight = {
  organizationId?: string
  protocol: GatewayRequestProtocol
  providerId: string
  modelId: string | null
  upstreamOrigin: string
  upstreamPath: string
  deferred: boolean
  priced?: boolean
  tokenCount?: boolean
  inferenceProviderId?: string
  transcription?: GatewayTranscription
}

export function isFreeTokenCount(family: ProtocolFamily, upstreamPath: string): boolean {
  switch (family) {
    case "google":
    case "google_vertex":
      return upstreamPath.endsWith(":countTokens")
    case "anthropic":
    case "microsoft_foundry":
      return upstreamPath.endsWith("/messages/count_tokens")
    default:
      return false
  }
}

export function isGatewayUsageAccountable(
  input: GatewayUsagePreflight,
  pricing: PricingCatalog | null,
): boolean {
  if (input.tokenCount) return true
  if (input.deferred || input.modelId === null) return false
  if (input.protocol === "passthrough") {
    const binding = input.transcription
    return !!binding && input.providerId === "openwork-custom" && input.inferenceProviderId === binding.inferenceProviderId
      && input.organizationId === binding.organizationId && input.priced === true
      && input.modelId === binding.modelId && input.upstreamPath.endsWith("/audio/transcriptions")
      && Number.isSafeInteger(binding.priceMicroUsd) && binding.priceMicroUsd > 0
  }

  const reportsCost =
    input.providerId === "openrouter" &&
    input.protocol === "openai_chat" &&
    input.upstreamOrigin === "https://openrouter.ai" &&
    input.upstreamPath === "/api/v1/chat/completions"

  return reportsCost || (input.priced ?? (pricing?.getModelPrice(input.providerId, input.modelId) != null))
}

export type CheckGatewayUsage = (
  input: GatewayUsageScope & GatewayUsagePreflight & {
    requestId: string
    startedAt?: Date
    onAdmission?: (snapshot: GatewayUsageSnapshot) => void
  },
) => Promise<Response | null>

const FEATURE_CACHE_MS = 10_000
const providerLimitsCache = new Map<string, { enabled: boolean; expiresAt: number }>()

async function providerLimitsEnabled(
  database: Parameters<typeof gatewayProviderUsageLimitsEnabled>[0],
  organizationId: string,
): Promise<boolean> {
  const now = Date.now()
  const cached = providerLimitsCache.get(organizationId)
  if (cached && cached.expiresAt > now) return cached.enabled
  const enabled = await gatewayProviderUsageLimitsEnabled(database, organizationId)
  if (providerLimitsCache.size > 10_000) providerLimitsCache.clear()
  providerLimitsCache.set(organizationId, { enabled, expiresAt: now + FEATURE_CACHE_MS })
  return enabled
}

export const checkGatewayUsage: CheckGatewayUsage = async (input) => {
  const started = performance.now()
  try {
    const { db } = await import("./db.js")
    let pricing: PricingCatalog | null = null
    try {
      pricing = loadPricingCatalogFromFile()
    } catch {
      console.warn("[gateway-usage]", { stage: "pricing_catalog", code: "CATALOG_UNAVAILABLE" })
    }

    const scope = { organizationId: input.organizationId, memberId: input.memberId }
    const accountable = isGatewayUsageAccountable(input, pricing)
    let providerLimits = false
    if (input.inferenceProviderId) {
      try {
        providerLimits = await providerLimitsEnabled(db, input.organizationId)
      } catch (error) {
        console.warn("[gateway-usage]", { stage: "provider_limits_flag", code: safeUsageDatabaseCode(error) })
      }
    }
    const admission = await createGatewayUsageLimits(db).admit(scope, input.requestId, accountable, input.startedAt, {
      providerId: input.inferenceProviderId ?? null,
      providerLimits,
    })
    input.onAdmission?.(admission.snapshot)
    if (admission.accountingUnavailable) return gatewayAccountingUnavailableResponse()
    return gatewayUsageLimitResponse(admission.usage, admission.provider)
  } catch (error) {
    console.warn("[gateway-usage]", { stage: "admission", durationMs: Math.round(performance.now() - started), code: safeUsageDatabaseCode(error) })
    return gatewayAccountingUnavailableResponse()
  }
}
