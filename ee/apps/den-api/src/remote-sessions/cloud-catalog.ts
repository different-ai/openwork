import { parseGatewayModelAlias, type GatewayModelSelection } from "@openwork-ee/gateway-catalog"
import { cloudChatModelIdSchema, cloudChatVariantIdSchema, type CloudChatModel } from "@openwork/types/den/remote-sessions"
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
  return {
    limit: { context: tokenLimit(limit.context), output: tokenLimit(limit.output) },
    capabilities: {
      tools: capability(config.tool_call), reasoning: capability(config.reasoning), attachment: capability(config.attachment),
      temperature: capability(config.temperature), input: modalityList(media.input), output: modalityList(media.output, true),
    },
    variants: catalogVariants(protocol, config, upstreamId),
  }
}

type CatalogModel = Omit<CloudChatModel, "variants"> & ReturnType<typeof modelMetadata>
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

export function createCloudChatCatalog({ configuredModelId, gatewayModels, gatewayModelConfigs }: {
  configuredModelId: () => string | undefined
  gatewayModels: typeof cloudAgentGatewayCatalogModels
  gatewayModelConfigs: LoadModelConfigs
}) {
  return async (scope: CloudAgentGatewayActor): Promise<{ modelId: string; models: CatalogModel[] }> => {
    const selection = cloudChatModelIdSchema.safeParse(configuredModelId()?.trim())
    if (!selection.success) throw new Error("cloud_model_not_configured")
    const configured = selection.data
    if (!configured.startsWith("gwm_")) {
      return { modelId: configured, models: [{ id: configured, name: configured, protocol: "openai", ...modelMetadata("openai") }] }
    }

    const target = parseGatewayModelAlias(configured)
    if (!target) throw new Error("cloud_model_not_configured")
    const rows: { model: GatewayModel; alias: GatewayModelSelection }[] = []
    for (const model of await gatewayModels(scope)) {
      const alias = parseGatewayModelAlias(model.id)
      if (alias) rows.push({ model, alias })
    }
    let modelId = configured
    if (!rows.some(({ model }) => model.id === configured)) {
      const matches = rows.filter(({ alias }) => alias.modelGroupId === target.modelGroupId && alias.gatewayProviderModelId === target.gatewayProviderModelId)
      const [match] = matches
      if (matches.length !== 1 || !match) throw new Error("cloud_model_unavailable")
      modelId = match.model.id
    }
    const configs = await gatewayModelConfigs(scope, [...new Set(rows.map(({ alias }) => alias.gatewayProviderModelId))])
    const models = rows.map(({ model: { id, name, provider, protocol, upstreamModelId }, alias }) => ({
      id, name, provider, protocol, ...modelMetadata(protocol, configs.get(alias.gatewayProviderModelId), upstreamModelId),
    }))
    return { modelId, models }
  }
}

export const cloudChatCatalog = createCloudChatCatalog({
  configuredModelId: () => process.env.OPENWORK_CHAT_MODEL_ID,
  gatewayModels: cloudAgentGatewayCatalogModels,
  gatewayModelConfigs: loadGatewayModelConfigs,
})
