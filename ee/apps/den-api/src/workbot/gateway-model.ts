import type { RequestBehavior } from "@openwork-ee/den-db/persistent-approval"
import type { HeadlessModelAccess, HeadlessModelCatalog } from "@openwork-ee/headless-protocol"
import { isLiteLlmProviderId, isSupportedGatewayNpm, parseGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { WORKBOT_DEFAULT_MODEL_ID } from "@openwork/types/den/workbot-settings"
import { catalogEffortVariants } from "@openwork/types/cloud-model-fast"
import type { WorkbotAccessReason } from "@openwork/types/den/workbot-settings"
import type { GatewayProviderSummary } from "@openwork/types/den/gateway"
import type { PersistentModel } from "@openwork/types/den/remote-sessions"
import { gatewayModelConfigurationError, gatewayProviderUrl, readProviderConfigNpm } from "../llm/inference-provider-config.js"

export type CloudAgentGatewayActor = { organizationId: string; userId: string }
export type CloudAgentGatewayProtocol = HeadlessModelAccess["protocol"]
export type CloudAgentGatewayAccess = HeadlessModelAccess
export type CloudChatGatewayProtocol = CloudAgentGatewayProtocol | "google"
export type CloudChatGatewayAccess = Omit<CloudAgentGatewayAccess, "protocol"> & { protocol: CloudChatGatewayProtocol }
export type CloudAgentGatewaySummary = Pick<GatewayProviderSummary, "id" | "providerId" | "status" | "providerConfig" | "models"> & Partial<Pick<GatewayProviderSummary, "name" | "authorizationRequests">>
export class CloudAgentGatewayAccessError extends Error {
  constructor(readonly reason: WorkbotAccessReason) {
    super("cloud_agent_gateway_model_unavailable")
  }
}
type GatewayModel<Protocol extends CloudChatGatewayProtocol> = {
  id: string
  modelProfile?: true
  profileConfig?: Record<string, unknown>
  name: string
  upstreamModelId: string
  provider: string
  providerName?: string
  problem?: "key_rejected" | "out_of_credit" | "sign_in_required"
  credentialOwner?: "member" | "org"
  gatewayProviderId: string
  baseUrl: string
  protocol: Protocol
  persistent?: PersistentModel & { scheduled?: RequestBehavior["plan"] }
  behaviors?: RequestBehavior[]
}
export type CloudAgentGatewayModel = GatewayModel<CloudAgentGatewayProtocol>
type CloudChatGatewayModel = GatewayModel<CloudChatGatewayProtocol>

export function cloudAgentGatewayProtocol(config: Record<string, unknown>): CloudAgentGatewayProtocol | null {
  switch (readProviderConfigNpm(config)) {
    case "@ai-sdk/anthropic": return "anthropic"
    case "@ai-sdk/openai": return "openai-responses"
    case "@ai-sdk/openai-compatible":
    case "@openrouter/ai-sdk-provider":
    case "@ai-sdk/amazon-bedrock/mantle": return "openai"
    default: return null
  }
}

function cloudChatGatewayProtocol(config: Record<string, unknown>): CloudChatGatewayProtocol | null {
  return readProviderConfigNpm(config) === "@ai-sdk/google" ? "google" : cloudAgentGatewayProtocol(config)
}

function projectGatewayModels<Protocol extends CloudChatGatewayProtocol>(
  summaries: CloudAgentGatewaySummary[], gatewayBaseUrl: string, protocolFor: (config: Record<string, unknown>) => Protocol | null,
  approvals?: Pick<CloudAgentGatewaySnapshot, "persistent" | "behaviors">,
): GatewayModel<Protocol>[] {
  const models = new Map<string, GatewayModel<Protocol>>()
  for (const summary of summaries) {
    if (summary.status !== "active") continue
    const protocol = protocolFor(summary.providerConfig)
    if (!protocol) continue
    const baseUrl = gatewayProviderUrl(gatewayBaseUrl, summary.id)
    for (const model of summary.models) {
      if (!parseGatewayModelAlias(model.id)) continue
      const row: GatewayModel<Protocol> = { id: model.id, name: model.name, upstreamModelId: model.upstreamModelId,
        ...(summary.name ? { providerName: summary.name } : {}),
        ...(model.problem ? { problem: model.problem, credentialOwner: model.credentialOwner } : {}),
        provider: summary.providerId, gatewayProviderId: summary.id, baseUrl, protocol }
      if (model.modelProfile) {
        row.modelProfile = true
        row.profileConfig = model.config
      } else if (approvals && summary.providerId === "openai" && protocol === "openai-responses") {
        const persistent = approvals.persistent?.get(model.id)
        if (persistent) row.persistent = persistent
        if (approvals.behaviors?.length) {
          const variants = catalogEffortVariants(model.config, "openai-responses")
          const behaviors = approvals.behaviors.filter(({ plan }) => !plan.effort || variants.some(v => v.effort === plan.effort))
          if (behaviors.length) row.behaviors = behaviors
        }
      }
      models.set(model.id, row)
    }
  }
  return [...models.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

export function projectCloudAgentGatewayModels(summaries: CloudAgentGatewaySummary[], gatewayBaseUrl: string): CloudAgentGatewayModel[] {
  return projectGatewayModels(summaries, gatewayBaseUrl, cloudAgentGatewayProtocol)
}

export function cloudAgentGatewayCatalogProjection(models: CloudAgentGatewayModel[]): HeadlessModelCatalog {
  const luna = models.filter((model) => !model.modelProfile && model.upstreamModelId === "gpt-6-luna")
  return {
    defaultModel: luna.length === 1 ? luna[0]?.id ?? WORKBOT_DEFAULT_MODEL_ID : WORKBOT_DEFAULT_MODEL_ID,
    models: models.map(({ id, name, provider }) => ({ id, name, provider })),
    verified: true,
  }
}

function memberLiteLlmModel<Model extends CloudChatGatewayModel>(models: Model[], model: string): Model | undefined {
  const requested = parseGatewayModelAlias(model)
  if (!requested) return undefined
  const matches = models.filter(entry => {
    if (!isLiteLlmProviderId(entry.provider)) return false
    const candidate = parseGatewayModelAlias(entry.id)
    return candidate?.modelGroupId === requested.modelGroupId
      && candidate.gatewayProviderModelId === requested.gatewayProviderModelId
  })
  return matches.length === 1 ? matches[0] : undefined
}

export type CloudAgentGatewaySnapshot = {
  memberId: string
  gatewayBaseUrl: string
  summaries: CloudAgentGatewaySummary[]
  memberModelAliases?: boolean
  persistent?: ReadonlyMap<string, NonNullable<CloudChatGatewayModel["persistent"]>>
  behaviors?: RequestBehavior[]
}
export type CloudAgentGatewayDeps = {
  snapshot: (actor: CloudAgentGatewayActor, options?: { readOnly: true }) => Promise<CloudAgentGatewaySnapshot>
  memberKey: (actor: CloudAgentGatewayActor, memberId: string) => Promise<string>
  missingModelReason?: (actor: CloudAgentGatewayActor, memberId: string, model: string) => Promise<WorkbotAccessReason>
}

export function createCloudAgentGatewayModelService(deps: CloudAgentGatewayDeps) {
  async function accessModel<Protocol extends CloudChatGatewayProtocol>(actor: CloudAgentGatewayActor, model: string, protocolFor: (config: Record<string, unknown>) => Protocol | null) {
    const snapshot = await deps.snapshot(actor)
    const models = projectGatewayModels(snapshot.summaries, snapshot.gatewayBaseUrl, protocolFor)
    const selected = models.find((entry) => entry.id === model)
      ?? (snapshot.memberModelAliases ? memberLiteLlmModel(models, model) : undefined)
    if (!selected) {
      const reason = !snapshot.summaries.some(provider => provider.status === "active") ? "gateway_provider_missing"
        : !parseGatewayModelAlias(model) ? "gateway_model_unavailable"
        : snapshot.summaries.some(provider => provider.authorizationRequests?.some(request => request.models?.some(entry => entry.id === model))) ? "gateway_authentication_required"
        : await deps.missingModelReason?.(actor, snapshot.memberId, model) ?? "gateway_model_unavailable"
      throw new CloudAgentGatewayAccessError(reason)
    }
    const apiKey = await deps.memberKey(actor, snapshot.memberId)
    return { baseUrl: selected.baseUrl, apiKey, protocol: selected.protocol, ...(selected.id !== model ? { model: selected.id } : {}) }
  }
  return {
    async catalog(actor: CloudAgentGatewayActor): Promise<HeadlessModelCatalog> {
      const snapshot = await deps.snapshot(actor)
      return cloudAgentGatewayCatalogProjection(projectCloudAgentGatewayModels(snapshot.summaries, snapshot.gatewayBaseUrl))
    },
    async catalogModels(actor: CloudAgentGatewayActor): Promise<CloudChatGatewayModel[]> {
      const snapshot = await deps.snapshot(actor, { readOnly: true })
      return projectGatewayModels(snapshot.summaries, snapshot.gatewayBaseUrl, cloudChatGatewayProtocol, snapshot)
    },
    access(actor: CloudAgentGatewayActor, model: string): Promise<CloudAgentGatewayAccess> {
      return accessModel(actor, model, cloudAgentGatewayProtocol)
    },
    cloudChatAccess(actor: CloudAgentGatewayActor, model: string): Promise<CloudChatGatewayAccess> {
      return accessModel(actor, model, cloudChatGatewayProtocol)
    },
  }
}

const databaseDeps: CloudAgentGatewayDeps = {
  async snapshot(actor, options) {
    const [{ and, asc, eq, isNull }, { AuthUserTable, GatewayProviderTable, MemberTable, OrganizationTable }, { normalizeDenTypeId }, { db }, { env }, { gatewaySummary, readGatewaySummaries }, { scheduleLiteLlmProvisioning }, { isLiteLlmProviderId, isTrueFoundryProviderId }, { scheduleTrueFoundryProvisioning }] = await Promise.all([
      import("@openwork-ee/den-db/drizzle"), import("@openwork-ee/den-db/schema"), import("@openwork-ee/utils/typeid"),
      import("../db.js"), import("../env.js"), import("../llm/gateway-matrix.js"), import("../llm/litellm-issued.js"), import("@openwork-ee/gateway-catalog"),
      import("../llm/truefoundry-sync.js"),
    ])
    if (!env.gatewayEnabled) throw new CloudAgentGatewayAccessError("gateway_not_configured")
    const organizationId = normalizeDenTypeId("organization", actor.organizationId)
    const { standardProcessingAllowed } = await import("../restricted-processing.js")
    if (!await standardProcessingAllowed(organizationId)) throw new CloudAgentGatewayAccessError("gateway_not_configured")
    const userId = normalizeDenTypeId("user", actor.userId)
    const primary = Boolean(options?.readOnly)
    const reader = primary ? db.$primary : db
    const [member] = await reader.select({ id: MemberTable.id }).from(MemberTable)
      .innerJoin(OrganizationTable, eq(OrganizationTable.id, MemberTable.organizationId))
      .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
      .where(and(eq(MemberTable.organizationId, organizationId), eq(MemberTable.userId, userId), isNull(MemberTable.removedAt)))
      .limit(1)
    if (!member) throw new Error("cloud_agent_gateway_member_not_found")
    const providers = await reader.select().from(GatewayProviderTable)
      .where(and(eq(GatewayProviderTable.organization_id, organizationId), eq(GatewayProviderTable.status, "active")))
      .orderBy(asc(GatewayProviderTable.id))
    const summaries: CloudAgentGatewaySummary[] = []
    const persistent = new Map<string, NonNullable<CloudChatGatewayModel["persistent"]>>()
    const approval = primary && providers.some(provider => provider.provider_id === "openai")
      ? await import("@openwork-ee/den-db/persistent-approval").then(({ persistentApproval }) =>
        persistentApproval(db, env.features, { organizationId, userId, orgMembershipId: member.id }))
      : undefined
    const behaviors = primary && providers.some(provider => provider.provider_id === "openai")
      ? await import("@openwork-ee/den-db/persistent-approval").then(({ requestBehaviorApprovals }) =>
        requestBehaviorApprovals(db, env.features, { organizationId, userId, orgMembershipId: member.id }))
      : []
    const native = primary && providers.some(provider => provider.provider_id === "openai" && provider.settings.persistentReasoning === "enabled")
    const reads = approval || native
      ? await readGatewaySummaries({ identities: false, manage: false, memberId: member.id, organizationId, providers, primary: true })
      : undefined
    for (const provider of providers) {
      const summary = await gatewaySummary(provider, member.id, env.gatewayPublicBaseUrl, false, { primary }, reads)
      const rows = reads?.providers.get(provider.id)
      if (rows && provider.provider_id === "openai") {
        const { gatewayPersistentEndpoint, gatewayPersistentModel, supportsGatewayPersistentResponses } = await import("@openwork-ee/gateway-upstreams/upstream")
        const { persistentGatewayRoute, nativePersistentApproval } = await import("@openwork-ee/den-db/persistent-approval")
        const endpoint = gatewayPersistentEndpoint(provider)
        for (const usable of summary.models) {
          if (!endpoint || usable.modelProfile || usable.upstreamModelId !== gatewayPersistentModel) continue
          const alias = parseGatewayModelAlias(usable.id)
          if (!alias || alias.modelGroupId !== usable.modelGroupId || alias.credentialSetId !== usable.credentialSetId) continue
          const model = rows.catalogModels.find(row => row.id === alias.gatewayProviderModelId)
          const group = rows.groups.find(row => row.id === alias.modelGroupId && row.status === "active")
          if (!model || !group || !supportsGatewayPersistentResponses({ provider, model, profile: group.profile }, endpoint)) continue
          const route = { organizationId, orgMembershipId: member.id, gatewayProviderId: provider.id,
            modelGroupId: alias.modelGroupId, credentialSetId: alias.credentialSetId, modelId: model.model_id, endpoint }
          const effort = provider.settings.persistentReasoning === "enabled" ? await nativePersistentApproval(db, route, route) : undefined
          if (effort) persistent.set(usable.id, effort)
          else if (approval && await persistentGatewayRoute(route, approval.modelRoute)) {
            persistent.set(usable.id, { pin: approval.pin, variant: approval.variant, ...(approval.scheduled && { scheduled: approval.scheduled }) })
          }
        }
      }
      if (!options?.readOnly && (summary.models.length || summary.authorizationRequests.length)) {
        if (isLiteLlmProviderId(provider.provider_id)) scheduleLiteLlmProvisioning(provider, member.id)
        if (isTrueFoundryProviderId(provider.provider_id)) scheduleTrueFoundryProvisioning(provider, member.id)
      }
      summaries.push(summary)
    }
    if (options?.readOnly) return { memberId: member.id, gatewayBaseUrl: env.gatewayPublicBaseUrl, summaries, persistent, behaviors }
    const { organizationFeatureEnabled } = await import("../features.js")
    const memberModelAliases = await organizationFeatureEnabled(organizationId, "workbotLitellmMemberModel", { userId })
    return { memberId: member.id, gatewayBaseUrl: env.gatewayPublicBaseUrl, summaries, memberModelAliases }
  },
  async missingModelReason(actor, memberId, model) {
    const selection = parseGatewayModelAlias(model)
    if (!selection) return "gateway_model_unavailable"
    const [{ and, eq }, { GatewayProviderTable: Provider, GatewayProviderModelTable: Model, GatewayModelGroupTable: Group, GatewayModelGroupModelTable: Link, GatewayCredentialSetTable: Set, GatewayProviderAccessTable: Access }, { normalizeDenTypeId }, { db }, { memberGatewayTeams, effectiveGatewayGrants }] = await Promise.all([
      import("@openwork-ee/den-db/drizzle"), import("@openwork-ee/den-db/schema"), import("@openwork-ee/utils/typeid"), import("../db.js"), import("../llm/inference-provider-lifecycle.js"),
    ])
    const [row] = await db.select({ providerId: Provider.id, mode: Set.credential_mode }).from(Model)
      .innerJoin(Provider, and(eq(Provider.id, Model.gateway_provider_id), eq(Provider.organization_id, normalizeDenTypeId("organization", actor.organizationId)), eq(Provider.status, "active")))
      .innerJoin(Group, and(eq(Group.id, selection.modelGroupId), eq(Group.gateway_provider_id, Provider.id), eq(Group.status, "active")))
      .innerJoin(Link, and(eq(Link.model_group_id, Group.id), eq(Link.gateway_provider_model_id, Model.id)))
      .innerJoin(Set, and(eq(Set.id, selection.credentialSetId), eq(Set.gateway_provider_id, Provider.id), eq(Set.status, "active")))
      .where(eq(Model.id, selection.gatewayProviderModelId)).limit(1)
    if (!row) return "gateway_model_unavailable"
    const member = normalizeDenTypeId("member", memberId)
    const [grants, teams] = await Promise.all([
      db.select().from(Access).where(and(eq(Access.gateway_provider_id, row.providerId), eq(Access.model_group_id, selection.modelGroupId), eq(Access.credential_set_id, selection.credentialSetId))),
      memberGatewayTeams(db, normalizeDenTypeId("organization", actor.organizationId), member),
    ])
    if (!effectiveGatewayGrants(grants, member, teams.map(team => team.id)).length) return "gateway_member_access_missing"
    return row.mode === "member" ? "gateway_authentication_required" : "gateway_credentials_unavailable"
  },
  async memberKey(actor, memberId) {
    const [{ ensureMemberGatewayKey }, { normalizeDenTypeId }] = await Promise.all([
      import("../gateway-keys.js"), import("@openwork-ee/utils/typeid"),
    ])
    return ensureMemberGatewayKey({ organizationId: normalizeDenTypeId("organization", actor.organizationId), memberId: normalizeDenTypeId("member", memberId) })
  },
}

type GatewayPreferenceModelBlock = "gateway_member_access_missing" | "gateway_authentication_required" | "gateway_credentials_unavailable" | "gateway_model_unavailable"

export type GatewayPreferenceProvider = {
  summary: CloudAgentGatewaySummary
  unavailable: ReadonlyMap<string, GatewayPreferenceModelBlock>
}

export function gatewayPreferenceSupports(config: Record<string, unknown>, desktop: boolean): boolean {
  return desktop ? isSupportedGatewayNpm(readProviderConfigNpm(config)) : cloudAgentGatewayProtocol(config) !== null
}

export async function readGatewayPreferenceProviders(
  actor: CloudAgentGatewayActor & { memberId: string },
  choices: readonly { providerId: string; modelId: string }[],
): Promise<GatewayPreferenceProvider[]> {
  const [{ and, eq, inArray, isNull }, { GatewayProviderTable, MemberTable }, { isDenTypeId, normalizeDenTypeId }, { db }, { env }, { gatewaySummary, readGatewaySummaries }, { providerMemberSignInMethod }, { effectiveGatewayGrants }] = await Promise.all([
    import("@openwork-ee/den-db/drizzle"), import("@openwork-ee/den-db/schema"), import("@openwork-ee/utils/typeid"),
    import("../db.js"), import("../env.js"), import("../llm/gateway-matrix.js"), import("../llm/gateway-member-sign-in.js"),
    import("../llm/inference-provider-lifecycle.js"),
  ])
  if (!env.gatewayEnabled) throw new CloudAgentGatewayAccessError("gateway_not_configured")
  const organizationId = normalizeDenTypeId("organization", actor.organizationId)
  const userId = normalizeDenTypeId("user", actor.userId)
  const memberId = normalizeDenTypeId("member", actor.memberId)
  const [member] = await db.$primary.select({ id: MemberTable.id }).from(MemberTable).where(and(
    eq(MemberTable.id, memberId), eq(MemberTable.organizationId, organizationId), eq(MemberTable.userId, userId), isNull(MemberTable.removedAt),
  )).limit(1)
  if (!member) throw new Error("cloud_agent_gateway_member_not_found")
  const ids = [...new Set(choices.map(({ providerId }) => providerId))].filter((id) => isDenTypeId("inferenceProvider", id))
  if (!ids.length) return []
  const providers = await db.$primary.select().from(GatewayProviderTable).where(and(
    eq(GatewayProviderTable.organization_id, organizationId), eq(GatewayProviderTable.status, "active"), inArray(GatewayProviderTable.id, ids),
  ))
  const reads = await readGatewaySummaries({ identities: false, manage: false, memberId, organizationId, providers, primary: true })
  return Promise.all(providers.map(async (provider) => {
    const summary = await gatewaySummary(provider, memberId, env.gatewayPublicBaseUrl, false, { primary: true }, reads)
    const rows = reads.providers.get(provider.id)
    if (!rows) throw new Error("gateway_summary_reads_mismatch")
    const signInDisabled = reads.signInDisabled.has(provider.id)
    const activeGroups = new Set(rows.groups.filter((group) => !group.profile && group.status === "active").map((group) => group.id))
    const activeSets = new Map(rows.sets.filter((set) => set.status === "active").map((set) => [set.id, set]))
    const grants = effectiveGatewayGrants(rows.access.filter((grant) => activeGroups.has(grant.model_group_id) && activeSets.has(grant.credential_set_id)), memberId, reads.teamIds)
    const signInMethod = providerMemberSignInMethod(provider)
    const ready = new Set(summary.models.filter(({ id, modelProfile }) => !modelProfile && parseGatewayModelAlias(id)).map(({ upstreamModelId }) => upstreamModelId))
    const requested = new Set(choices.filter((choice) => choice.providerId === provider.id).map(({ modelId }) => modelId))
    const unavailable = new Map<string, GatewayPreferenceModelBlock>()
    for (const model of rows.catalogModels) {
      if (!requested.has(model.model_id) || ready.has(model.model_id)) continue
      if ((provider.model_ids.length && !provider.model_ids.includes(model.model_id))
        || gatewayModelConfigurationError(provider.provider_config, [model.model_config])) {
        unavailable.set(model.model_id, "gateway_model_unavailable")
        continue
      }
      const groupIds = new Set(rows.links.filter((link) => link.gateway_provider_model_id === model.id).map((link) => link.model_group_id))
      const modelGrants = grants.filter((grant) => groupIds.has(grant.model_group_id))
      const canSignIn = !signInDisabled && signInMethod !== null
        && modelGrants.some((grant) => activeSets.get(grant.credential_set_id)?.credential_mode === "member")
      unavailable.set(model.model_id, !modelGrants.length ? "gateway_member_access_missing"
        : canSignIn ? "gateway_authentication_required" : "gateway_credentials_unavailable")
    }
    return { summary, unavailable }
  }))
}

const service = createCloudAgentGatewayModelService(databaseDeps)
export const cloudAgentGatewayCatalog = service.catalog
export const cloudAgentGatewayCatalogModels = service.catalogModels
export const cloudAgentGatewayAccess = service.access
export const cloudChatGatewayAccess = service.cloudChatAccess
