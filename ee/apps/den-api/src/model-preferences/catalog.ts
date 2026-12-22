import { parseGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import type { Candidate, Experience, PreferenceChoice, PreferenceMember } from "@openwork/types/den/model-preferences"
import { gatewayModelConfigurationError } from "../llm/inference-provider-config.js"
import { gatewayPreferenceSupports, readGatewayPreferenceProviders } from "../workbot/gateway-model.js"

async function organizationGatewayModels(organizationId: string): Promise<PreferenceChoice[]> {
  const [{ and, eq }, { GatewayProviderTable: provider, GatewayProviderModelTable: model }, { normalizeDenTypeId }, { db }, { env }] = await Promise.all([
    import("@openwork-ee/den-db/drizzle"), import("@openwork-ee/den-db/schema"), import("@openwork-ee/utils/typeid"), import("../db.js"), import("../env.js"),
  ])
  if (!env.gatewayEnabled) throw new Error("gateway_not_enabled")
  const rows = await db.$primary.select({
    providerId: provider.id, modelId: model.model_id, modelIds: provider.model_ids,
    providerConfig: provider.provider_config, modelConfig: model.model_config,
  }).from(model).innerJoin(provider, eq(provider.id, model.gateway_provider_id)).where(and(
    eq(provider.organization_id, normalizeDenTypeId("organization", organizationId)), eq(provider.status, "active"),
  ))
  return rows.filter((row) => (!row.modelIds.length || row.modelIds.includes(row.modelId))
    && !gatewayModelConfigurationError(row.providerConfig, [row.modelConfig]))
    .map(({ providerId, modelId }) => ({ providerId, modelId }))
}

export async function resolveChoices(
  organizationId: string,
  models: string[],
  readModels: typeof organizationGatewayModels = organizationGatewayModels,
): Promise<PreferenceChoice[]> {
  if (!models.length) return []
  const choices = await readModels(organizationId).catch((cause: unknown) => {
    throw new Error("model_source_unavailable", { cause })
  })
  return models.map((model) => {
    const separator = model.indexOf("/")
    const providerId = separator < 0 ? null : model.slice(0, separator)
    const qualified = isDenTypeId("inferenceProvider", providerId)
    const modelId = qualified ? model.slice(separator + 1) : model
    if (parseGatewayModelAlias(modelId)) throw new Error("unknown_model")
    const matches = choices.filter((choice) => choice.modelId === modelId && (!qualified || choice.providerId === providerId))
    if (matches.length > 1) throw new Error("ambiguous_model")
    if (!matches[0]) throw new Error("unknown_model")
    return matches[0]
  })
}

export async function preferenceCandidates(
  member: PreferenceMember,
  experience: Experience,
  models: PreferenceChoice[],
  readProviders: typeof readGatewayPreferenceProviders = readGatewayPreferenceProviders,
): Promise<Candidate[]> {
  if (!models.length) return []
  const { organizationId, userId, memberId } = member
  const providers = await readProviders({ organizationId, userId, memberId }, models)
  return models.map((model) => {
    const provider = providers.find(({ summary }) => summary.id === model.providerId && summary.status === "active")
    if (!provider) return { ...model, alias: null, reason: "gateway_provider_missing" }
    const reason = provider.unavailable.get(model.modelId)
    if (reason === "gateway_member_access_missing") return { ...model, alias: null, reason }
    if (!gatewayPreferenceSupports(provider.summary.providerConfig, experience === "desktop")) {
      return { ...model, alias: null, reason: "gateway_protocol_unsupported" }
    }
    const ready = provider.summary.models.find((entry) => !entry.modelProfile && entry.upstreamModelId === model.modelId && parseGatewayModelAlias(entry.id))
    return ready
      ? { ...model, alias: ready.id }
      : { ...model, alias: null, reason: reason ?? "gateway_model_unavailable" }
  })
}
