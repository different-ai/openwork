import { parseGatewayModelAlias, type GatewayModelSelection } from "@openwork-ee/gateway-catalog"
import { catalogThinkingBlockBinding } from "@openwork/agent-rules/models/compatibility"
import { catalogReasoning, catalogEffortVariants } from "@openwork/types/cloud-model-fast"
import { cloudChatModelIdSchema, cloudChatModelSchema, persistentModelSchema, type ChatModelStart, type CloudChatModel } from "@openwork/types/den/remote-sessions"
import type { ChatModelPolicy } from "@openwork/types/den/default-model"
import { INFERENCE_MODEL_ALIASES } from "@openwork/types/den/inference"
import { isModelAccessRefusal } from "../headless-runner/model-access-refusal.js"
import { CLOUD_FREE_MODEL_ID } from "./cloud-free-id.js"
import { cloudAgentGatewayCatalogModels, type CloudAgentGatewayActor } from "../workbot/gateway-model.js"

const modalities = new Set(["text", "image", "audio", "video", "pdf"])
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

function modelMetadata(protocol: CloudChatModel["protocol"], config: ModelConfig = {}, upstreamId?: string) {
  const limit = record(config.limit)
  const media = record(config.modalities)
  const supportsThinkingBlockBinding = catalogThinkingBlockBinding(config, protocol, upstreamId)
  return {
    ...(supportsThinkingBlockBinding !== undefined ? { compatibility: { supportsThinkingBlockBinding } } : {}),
    limit: { context: tokenLimit(limit.context), output: tokenLimit(limit.output) },
    capabilities: {
      tools: capability(config.tool_call), reasoning: capability(catalogReasoning(config).supported), attachment: capability(config.attachment),
      temperature: capability(config.temperature), input: modalityList(media.input), output: modalityList(media.output, true),
    },
    variants: protocol === "anthropic" && manualClaude(upstreamId) ? [] : catalogEffortVariants(config, protocol).slice(0, maxVariants),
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
  readonly status: 409 | 503
  readonly retryable: boolean

  constructor(readonly code: "cloud_model_not_configured" | "no_models_available" | "cloud_catalog_unavailable", options?: ErrorOptions) {
    super(code, options)
    this.status = code === "no_models_available" ? 409 : 503
    this.retryable = code === "cloud_catalog_unavailable"
  }
}

const gatewayProviderIdPattern = /^ipr_[0-9a-z]{26}$/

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
    const metadata = modelMetadata(protocol, config, upstreamModelId)
    const label = cloudChatModelSchema.shape.providerName.safeParse(row.providerName)
    const behaviors = row.behaviors?.filter(({ plan }) => !plan.effort || metadata.variants.some(v => v.effort === plan.effort))
    const model: CatalogModel = {
      id, name, provider, protocol,
      ...(label.success && label.data ? { providerName: label.data } : {}),
      ...(row.problem ? { problem: row.problem, credentialOwner: row.credentialOwner } : {}),
      ...(typeof gatewayProviderId === "string" && gatewayProviderIdPattern.test(gatewayProviderId) ? { gatewayProviderId } : {}),
      ...(persistent.success && !row.modelProfile && protocol === "openai-responses" && provider === "openai"
        && gatewayProviderIdPattern.test(gatewayProviderId) && upstreamModelId === "gpt-6.3-astra"
        ? { persistent: { ...persistent.data, ...(scheduled && { scheduled }) } } : {}),
      ...(behaviors?.length && !row.modelProfile && protocol === "openai-responses" && provider === "openai"
        && gatewayProviderIdPattern.test(gatewayProviderId) ? { behaviors } : {}),
      ...metadata,
    }
    return cloudChatModelSchema.safeParse(publicCatalogModel(model)).success ? model : undefined
  } catch {
    return undefined
  }
}

type Catalog = { modelId: string; models: CatalogModel[]; start?: ChatModelStart }

function availabilityFailure(error: unknown) {
  return isModelAccessRefusal(error) ? false : null
}

export function createCloudChatCatalog({ configuredModelId, gatewayModels, gatewayModelConfigs, freeAvailable, paidAvailable, policy }: {
  policy?: (scope: CloudAgentGatewayActor) => Promise<(ChatModelPolicy & {
    checkSpend?: (choice: ChatModelPolicy["candidates"][number]) => Promise<boolean>
  }) | null>
  freeAvailable?: (scope: CloudAgentGatewayActor) => Promise<boolean>
  paidAvailable?: (scope: CloudAgentGatewayActor) => Promise<boolean>
  configuredModelId: () => string | undefined
  gatewayModels: typeof cloudAgentGatewayCatalogModels
  gatewayModelConfigs: LoadModelConfigs
}) {
  return async (scope: CloudAgentGatewayActor): Promise<Catalog> => {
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
      const [gateway, preferences] = await Promise.all([gatewayModels(scope), policy?.(scope)])
      const rows = gateway.flatMap(model => {
        const alias = parseGatewayModelAlias(model?.id)
        return alias ? [{ model, alias }] : []
      })
      const [free, paid, configs] = await Promise.all([
        freeAvailable?.(scope).catch(availabilityFailure),
        paidAvailable?.(scope).catch(availabilityFailure),
        rows.length ? gatewayModelConfigs(scope, [...new Set(rows.map(({ alias }) => alias.gatewayProviderModelId))]) : undefined,
      ])
      const available = rows.flatMap(({ model, alias }) => {
        const projected = projectCatalogModel(model, model.profileConfig ?? configs?.get(alias.gatewayProviderModelId))
        return projected ? [{ model: projected, alias, profile: model.modelProfile, upstreamId: model.upstreamModelId }] : []
      })
      const exact = available.find(({ model }) => model.id === configured)
      const ordinary = available.filter(({ profile }) => !profile)
      const sameGroup = ordinary.filter(({ alias }) => alias.modelGroupId === target.modelGroupId)
      const matches = sameGroup.filter(({ alias }) => alias.gatewayProviderModelId === target.gatewayProviderModelId)
      const deployment = exact ?? (matches.length === 1 ? matches[0] : undefined)
      const managed: CatalogModel[] = []
      if (free) managed.push({
        id: CLOUD_FREE_MODEL_ID, name: preferences ? "OpenWork Free" : "Free Auto", provider: "OpenWork", protocol: "openai-responses",
        ...modelMetadata("openai-responses", { tool_call: true }),
      })
      if (paid) for (const [id, model] of Object.entries(INFERENCE_MODEL_ALIASES)) {
        if (model.enabled) managed.push({
          id, name: model.displayName, provider: "OpenWork Models", protocol: "openai",
          ...modelMetadata("openai", { tool_call: true }),
        })
      }
      const models = [...available.map(({ model }) => model), ...managed]
      const emptyCatalog = () => new CloudChatCatalogError(free === null || paid === null ? "cloud_catalog_unavailable" : "no_models_available")
      if (!preferences && !models.some(model => model.problem)) {
        const selected = (deployment ?? sameGroup[0] ?? ordinary[0])?.model ?? managed[0]
        if (!selected) throw emptyCatalog()
        return { modelId: selected.id, models: models.map(({ providerName, ...model }) => model) }
      }
      const stable = (a: CatalogModel, b: CatalogModel) => Number(Boolean(a.problem)) - Number(Boolean(b.problem))
        || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      let skipped: ChatModelStart["skipped"]
      const choose = (modelId: string, start: ChatModelStart): Catalog => ({
        modelId, models, start: { ...start, ...(skipped ? { skipped } : {}) },
      })
      for (const choice of preferences?.candidates ?? []) {
        const { providerId, modelId } = choice.model
        const match = providerId === "openwork"
          ? managed.find(model => model.id === modelId)
          : available.filter(entry => entry.model.gatewayProviderId === providerId
            && (entry.model.id === modelId || (!entry.profile && entry.upstreamId === modelId)))
            .map(entry => entry.model).sort(stable)[0]
        if (match && (!match.problem || preferences?.locked)) {
          if (choice.ordered && preferences?.checkSpend && !await preferences.checkSpend(choice)) {
            return choose(match.id, { source: choice.source, unavailable: true })
          }
          return choose(match.id, { source: choice.source, ...(preferences?.locked ? { locked: true } : {}) })
        }
        skipped ??= choice.source
      }
      const fallback = ordinary.map(entry => entry.model).sort(stable)
      const automatic = deployment && !deployment.model.problem ? deployment.model
        : fallback.find(model => !model.problem) ?? managed[0]
      const selected = automatic ?? deployment?.model ?? fallback[0] ?? models[0]
      if (!selected) throw emptyCatalog()
      if (preferences?.locked) return { modelId: selected.id, models, start: { source: "organization", locked: true, unavailable: true } }
      if (selected !== deployment?.model) skipped ??= "deployment"
      return choose(selected.id, { source: selected === deployment?.model ? "deployment" : "fallback",
        ...(!automatic ? { unavailable: true } : {}) })
    } catch (cause) {
      if (cause instanceof CloudChatCatalogError) throw cause
      throw new CloudChatCatalogError("cloud_catalog_unavailable", { cause })
    }
  }
}

export const cloudChatCatalog = createCloudChatCatalog({
  policy: async scope => {
    const [{ organizationFeatureEnabled }, { normalizeDenTypeId }] = await Promise.all([
      import("../features.js"), import("@openwork-ee/utils/typeid"),
    ])
    const enabled = await organizationFeatureEnabled(normalizeDenTypeId("organization", scope.organizationId), "chatModelDefaults", {
      userId: normalizeDenTypeId("user", scope.userId),
    })
    return enabled ? (await import("../default-model.js")).readChatModelPolicy(scope) : null
  },
  configuredModelId: () => process.env.OPENWORK_CHAT_MODEL_ID,
  gatewayModels: cloudAgentGatewayCatalogModels,
  freeAvailable: async scope => (await import("./cloud-free.js")).cloudFreeAvailable(scope),
  paidAvailable: async scope => Boolean(await (await import("./cloud-paid.js")).cloudPaidMember(scope)),
  gatewayModelConfigs: loadGatewayModelConfigs,
})
