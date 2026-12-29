import { parseGatewayModelAlias, type GatewayModelSelection } from "@openwork-ee/gateway-catalog"
import { catalogThinkingBlockBinding } from "@openwork/agent-rules/models/compatibility"
import { cloudChatModelIdSchema, cloudChatModelSchema, cloudChatVariantIdSchema, persistentModelSchema, type CloudChatModel } from "@openwork/types/den/remote-sessions"
import { CLOUD_FREE_MODEL_ID } from "./cloud-free-id.js"
import { cloudAgentGatewayCatalogModels, type CloudAgentGatewayActor } from "../workbot/gateway-model.js"

const modalities = new Set(["text", "image", "audio", "video", "pdf"])
const efforts = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"])
const maxTokens = 100_000_000
const maxVariants = 40

type ModelConfig = Record<string, unknown>
type ModelRowId = GatewayModelSelection["gatewayProviderModelId"]
type GatewayModel = Awaited<ReturnType<typeof cloudAgentGatewayCatalogModels>>[number]

function record(value: unknown): ModelConfig {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {}
}

function tokenLimit(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= maxTokens ? value : null
}

function capability(value: unknown) {
  return typeof value === "boolean" ? value : null
}

function modalityList(value: unknown, output = false) {
  if (!Array.isArray(value) || !value.length) return null
  const known = new Set<string>()
  for (const entry of value) {
    if (typeof entry === "string" && (modalities.has(entry) || (output && entry === "reasoning"))) known.add(entry)
  }
  return known.size ? [...known] : null
}

function manualClaude(upstreamId: string | undefined) {
  const id = upstreamId ?? ""
  const familyFirst = /(?:claude-)?(opus|sonnet|haiku)-(\d+)(?:[.-](\d+))?/i.exec(id)
  const versionFirst = /claude-(\d+)(?:[.-](\d+))?-(opus|sonnet|haiku)/i.exec(id)
  const major = Number(familyFirst?.[2] ?? versionFirst?.[1])
  const minor = Number(familyFirst?.[3] ?? versionFirst?.[2] ?? 0)
  return (major === 3 && minor === 7) || (major === 4 && minor < 6)
}

function catalogVariants(protocol: CloudChatModel["protocol"], config: ModelConfig, upstreamId?: string) {
  if (config.reasoning === false || (protocol === "anthropic" && manualClaude(upstreamId))) return []
  const variants = new Map<string, string>()
  const explicit = record(config.variants)
  const add = (id: string, effort: unknown) => {
    if (id.startsWith("ow_persist_") || id.startsWith("ow_behavior_")) return
    if (cloudChatVariantIdSchema.safeParse(id).success && typeof effort === "string" && efforts.has(effort) && (protocol !== "anthropic" || effort !== "minimal")) {
      variants.set(id, effort)
    }
  }
  if (Array.isArray(config.reasoning_options)) for (const value of config.reasoning_options) {
    const option = record(value)
    if (option.type !== "effort" || !Array.isArray(option.values)) continue
    for (const effort of option.values) if (typeof effort === "string" && !Object.hasOwn(explicit, effort)) add(effort, effort)
  }
  for (const [id, value] of Object.entries(explicit)) {
    const settings = record(value)
    if (settings.disabled === true) continue
    if (protocol === "anthropic") add(id, record(settings.thinking).type === "disabled" ? "none" : settings.effort)
    else if (protocol === "google") add(id, record(settings.thinkingConfig).thinkingLevel)
    else add(id, settings.reasoningEffort)
  }
  return [...variants].slice(0, maxVariants).map(([id, effort]) => ({ id, effort }))
}

function modelMetadata(protocol: CloudChatModel["protocol"], config: ModelConfig = {}, upstreamId?: string) {
  const limit = record(config.limit)
  const media = record(config.modalities)
  const supportsThinkingBlockBinding = catalogThinkingBlockBinding(config, protocol, upstreamId)
  return {
    ...(supportsThinkingBlockBinding !== undefined ? { compatibility: { supportsThinkingBlockBinding } } : {}),
    limit: { context: tokenLimit(limit.context), output: tokenLimit(limit.output) },
    capabilities: {
      tools: capability(config.tool_call), reasoning: capability(config.reasoning), attachment: capability(config.attachment),
      temperature: capability(config.temperature), input: modalityList(media.input), output: modalityList(media.output, true),
    },
    variants: catalogVariants(protocol, config, upstreamId),
  }
}

type CatalogModel = Omit<CloudChatModel, "variants" | "behaviors" | "persistent"> & {
  gatewayProviderId?: string; behaviors?: GatewayModel["behaviors"]; persistent?: GatewayModel["persistent"]
} & ReturnType<typeof modelMetadata>
type LoadModelConfigs = (scope: CloudAgentGatewayActor, ids: ModelRowId[]) => Promise<ReadonlyMap<ModelRowId, ModelConfig>>

async function loadGatewayModelConfigs(scope: CloudAgentGatewayActor, ids: ModelRowId[]) {
  const [{ and, eq, inArray }, { GatewayProviderModelTable: Model, GatewayProviderTable: Provider }, { normalizeDenTypeId }, { db }] = await Promise.all([
    import("@openwork-ee/den-db/drizzle"), import("@openwork-ee/den-db/schema"), import("@openwork-ee/utils/typeid"), import("../db.js"),
  ])
  const rows = await db.select({ id: Model.id, config: Model.model_config }).from(Model)
    .innerJoin(Provider, eq(Model.gateway_provider_id, Provider.id))
    .where(and(inArray(Model.id, ids), eq(Provider.organization_id, normalizeDenTypeId("organization", scope.organizationId)), eq(Provider.status, "active")))
  return new Map(rows.map(({ id, config }) => [id, config]))
}

class CloudChatCatalogError extends Error {
  constructor(readonly code: "cloud_model_not_configured" | "no_models_available" | "cloud_catalog_unavailable", options?: ErrorOptions) {
    super(code, options)
  }
}

const gatewayProviderIdPattern = /^ipr_[0-9a-z]{26}$/

// Pass the approved plan to the private runner. Public discovery only needs
// the member-scoped identity and display fields of each behavior.
export function publicCatalogModel({ behaviors, persistent, ...model }: CatalogModel) {
  return { ...model, ...(persistent && { persistent: { pin: persistent.pin, variant: persistent.variant } }), ...(behaviors?.length ? {
    behaviors: behaviors.map(({ pin, variant, behaviorId, label, description }) =>
      ({ pin, variant, behaviorId, label, ...(description && { description }) })),
  } : {}) }
}

function projectCatalogModel(row: GatewayModel, config?: ModelConfig): CatalogModel | undefined {
  if (config !== undefined && (!config || typeof config !== "object" || Array.isArray(config))) return undefined
  try {
    const { id, name, provider, protocol, upstreamModelId, gatewayProviderId } = row
    const { scheduled, ...approval } = row.persistent ?? {}
    const persistent = persistentModelSchema.safeParse(approval)
    const model: CatalogModel = {
      id, name, provider, protocol,
      ...(typeof gatewayProviderId === "string" && gatewayProviderIdPattern.test(gatewayProviderId) ? { gatewayProviderId } : {}),
      ...(persistent.success && !row.modelProfile && protocol === "openai-responses" && provider === "openai"
        && gatewayProviderIdPattern.test(gatewayProviderId) && upstreamModelId === "gpt-6.3-astra"
        ? { persistent: { ...persistent.data, ...(scheduled && { scheduled }) } } : {}),
      ...(row.behaviors?.length && !row.modelProfile && protocol === "openai-responses" && provider === "openai"
        && gatewayProviderIdPattern.test(gatewayProviderId) && config?.reasoning !== false && config?.tool_call !== false
        ? { behaviors: row.behaviors } : {}),
      ...modelMetadata(protocol, config, upstreamModelId),
    }
    return cloudChatModelSchema.safeParse(publicCatalogModel(model)).success ? model : undefined
  } catch {
    return undefined
  }
}

export function createCloudChatCatalog({ configuredModelId, gatewayModels, gatewayModelConfigs, freeAvailable }: {
  freeAvailable?: (scope: CloudAgentGatewayActor) => Promise<boolean>
  configuredModelId: () => string | undefined
  gatewayModels: typeof cloudAgentGatewayCatalogModels
  gatewayModelConfigs: LoadModelConfigs
}) {
  return async (scope: CloudAgentGatewayActor): Promise<{ modelId: string; models: CatalogModel[] }> => {
    try {
      const raw = configuredModelId()
      const selection = cloudChatModelIdSchema.safeParse(typeof raw === "string" ? raw.trim() : raw)
      if (!selection.success) throw new CloudChatCatalogError("cloud_model_not_configured")
      const configured = selection.data
      if (!configured.startsWith("gwm_")) {
        return { modelId: configured, models: [{ id: configured, name: configured, protocol: "openai", ...modelMetadata("openai") }] }
      }

      const target = parseGatewayModelAlias(configured)
      if (!target) throw new CloudChatCatalogError("cloud_model_not_configured")
      const rows = (await gatewayModels(scope)).flatMap(model => {
        const alias = parseGatewayModelAlias(model?.id)
        return alias ? [{ model, alias }] : []
      })
      const [free, configs] = await Promise.all([
        freeAvailable?.(scope).catch(() => false),
        rows.length ? gatewayModelConfigs(scope, [...new Set(rows.map(({ alias }) => alias.gatewayProviderModelId))]) : undefined,
      ])
      const available = rows.flatMap(({ model, alias }) => {
        const projected = projectCatalogModel(model, model.profileConfig ?? configs?.get(alias.gatewayProviderModelId))
        return projected ? [{ model: projected, alias, profile: model.modelProfile }] : []
      })
      const exact = available.find(({ model }) => model.id === configured)
      const ordinary = available.filter(({ profile }) => !profile)
      const sameGroup = ordinary.filter(({ alias }) => alias.modelGroupId === target.modelGroupId)
      const matches = sameGroup.filter(({ alias }) => alias.gatewayProviderModelId === target.gatewayProviderModelId)
      const selected = exact ?? (matches.length === 1 ? matches[0] : undefined) ?? sameGroup[0] ?? ordinary[0]
      const models = available.map(({ model }) => model)
      if (free) models.push({
        id: CLOUD_FREE_MODEL_ID, name: "Free Auto", provider: "OpenWork", protocol: "openai-responses",
        ...modelMetadata("openai-responses", { tool_call: true }),
      })
      if (!selected && !free) throw new CloudChatCatalogError("no_models_available")
      return { modelId: selected?.model.id ?? CLOUD_FREE_MODEL_ID, models }
    } catch (cause) {
      if (cause instanceof CloudChatCatalogError) throw cause
      throw new CloudChatCatalogError("cloud_catalog_unavailable", { cause })
    }
  }
}

export const cloudChatCatalog = createCloudChatCatalog({
  configuredModelId: () => process.env.OPENWORK_CHAT_MODEL_ID,
  gatewayModels: cloudAgentGatewayCatalogModels,
  freeAvailable: async scope => (await import("./cloud-free.js")).cloudFreeAvailable(scope),
  gatewayModelConfigs: loadGatewayModelConfigs,
})
