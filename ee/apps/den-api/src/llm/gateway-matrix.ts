import { isDeepStrictEqual } from "node:util"
import { bedrockGuardrailSettingsError, vertexGrantMatches, vertexScopeSetting } from "@openwork/types/den/inference"
import { and, asc, eq, inArray, isNull, or } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, GatewayCredentialSetTable, GatewayLiteLlmIssuedKeyTable, GatewayModelGroupModelTable, GatewayModelGroupTable, GatewayProviderAccessTable, GatewayProviderCredentialTable, GatewayProviderModelTable, GatewayProviderOauthStateTable, GatewayProviderTable, GatewayTrueFoundryUserTable, MemberTable, TeamTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { createGatewayModelAlias, gatewayAudienceKey, isLiteLlmProviderId, isSupportedGatewayNpm, isTrueFoundryProviderId, MICROSOFT_FOUNDRY_PROVIDER_ID, isMicrosoftFoundryResourceName, inferenceCredentialEnvNames, isInferenceCredentialKindSupported, pickInferenceApiKeyFromMap, publicTrueFoundryModelConfig, TRUEFOUNDRY_ADMIN_CREDENTIAL_SUBJECT } from "@openwork-ee/gateway-catalog"
import { isAwsRegion, vertexPublisherBase } from "@openwork-ee/gateway-upstreams"
import { gatewayModelProfileConfig, gatewayModelProfileError, parseGatewayProviderSecret, type GatewayAccessGrant, type GatewayAccessGrantWrite, type GatewayCredentialSet, type GatewayCredentialSetPatch, type GatewayLiteLlmStatus, type GatewayModelGroup, type GatewayModelGroupPatch, type GatewayProviderDetails, type GatewayProviderSummary, type GatewayUsableModel } from "@openwork/types/den/gateway"
import { loadProviderAudit, providerAuditMutation, providerSystemAuditContext, recordProviderAttempt, type ProviderAuditCapture } from "../audit/provider.js"
import { recheckAuditEntitlement } from "../audit/capture.js"
import { db } from "../db.js"
import { env } from "../env.js"
import { bedrockSettingsError, microsoftFoundrySettingsError, isAwsGatewayNpm, buildGatewayModelConfig, buildGatewayProviderConfig, buildProviderConfigSnapshot, gatewayConfigurationError, gatewayModelConfigurationError, nonSecretProviderConfig, publicProviderSettings, readProviderConfigNpm, upstreamBaseUrlSettingError } from "./inference-provider-config.js"
import { memberSignInConfigurationError, memberSignInCredentialKind, memberSignInCredentialUsable, memberSignInExtraneousFields, providerMemberSignInMethod, providerMemberSignInScope, readAwsSsoSettings, sameMemberSignInConfiguration } from "./gateway-member-sign-in.js"
import { effectiveGatewayGrants, memberGatewayTeams } from "./inference-provider-lifecycle.js"
import { liteLlmCatalogProvider, liteLlmStatus, liteLlmStatusLookupMemberIds, readLiteLlmSettings, type LiteLlmStatusIssuedKeyRow } from "./litellm-settings.js"
import { organizationFeatureEnabled } from "../features.js"
import { listTeamsForMember } from "../member-teams.js"
import { requestRead } from "../request-reads.js"
import { shouldReadFromPrimary } from "../read-routing.js"
import { readTrueFoundryHardLimitScopes, readTrueFoundrySettings, trueFoundryAttentionMemberIds, trueFoundryCatalogProvider, trueFoundryStatus, type TrueFoundryStatusUserRow } from "./truefoundry-settings.js"
import { customCatalogProvider, customProviderStatus } from "./gateway-custom-provider.js"
import { isGatewayCustomProviderId } from "@openwork/types/den/gateway-custom-providers"
import { getModelsDevProvider, type ModelsDevProvider } from "./models-dev.js"
import { readProviderEnvNames } from "./provider-credentials.js"
import { gatewayGroupAssignmentsComplete } from "./gateway-model-assignments.js"
import { claimAwsRole } from "./gateway-aws-roles.js"

export type GatewayTx = Parameters<Parameters<typeof db.transaction>[0]>[0]
export type GatewayProvider = typeof GatewayProviderTable.$inferSelect
export type GatewaySet = typeof GatewayCredentialSetTable.$inferSelect
export type GatewayMemberId = typeof MemberTable.$inferSelect.id
type Credential = typeof GatewayProviderCredentialTable.$inferSelect
type CredentialInput = { kind: Credential["kind"]; secret: string }

export class GatewayWriteError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, readonly code: string, message = code) { super(message) }
}

export async function providerVertexAiScope(provider: Pick<GatewayProvider, "organization_id" | "settings">): Promise<boolean> {
  return vertexScopeSetting(provider.settings) ?? await organizationFeatureEnabled(provider.organization_id, "vertexAiScope")
}

export function validateGatewaySettings(config: Record<string, unknown>, settings: Record<string, unknown>) {
  const guardrailError = bedrockGuardrailSettingsError(typeof config.id === "string" ? config.id : "", settings)
  if (guardrailError) throw new GatewayWriteError(400, "invalid_settings", guardrailError)
  const error = upstreamBaseUrlSettingError(settings) ?? gatewayConfigurationError(config, settings)
  if (error) throw new GatewayWriteError(400, "invalid_settings", error)
  const npm = readProviderConfigNpm(config)
  if (settings.persistentReasoning !== undefined && (config.id !== "openai" || npm !== "@ai-sdk/openai")) {
    throw new GatewayWriteError(400, "invalid_settings", "Persistent reasoning requires the OpenAI provider.")
  }
  if (settings.googleScope !== undefined && npm !== "@ai-sdk/google-vertex" && npm !== "@ai-sdk/google-vertex/anthropic") {
    throw new GatewayWriteError(400, "invalid_settings", "The Google access scope only applies to Google Vertex AI providers.")
  }
  if (npm === "@ai-sdk/google-vertex" || npm === "@ai-sdk/google-vertex/anthropic") {
    if (!vertexPublisherBase(settings, npm === "@ai-sdk/google-vertex" ? "google" : "anthropic")) {
      throw new GatewayWriteError(400, "invalid_settings", "Vertex requires a 6-63 character project ID or 6-20 digit project number, and global, eu, us, or a region ending in digits.")
    }
  }
  const bedrockError = isAwsGatewayNpm(npm) ? bedrockSettingsError(settings) : null
  if (bedrockError) throw new GatewayWriteError(400, "invalid_settings", bedrockError)
  if (config.id === MICROSOFT_FOUNDRY_PROVIDER_ID && !isMicrosoftFoundryResourceName(settings.resourceName)) {
    throw new GatewayWriteError(400, "invalid_settings", "Microsoft Foundry requires the Foundry resource name, the first part of https://<resource>.services.ai.azure.com.")
  }
  const foundryError = config.id === MICROSOFT_FOUNDRY_PROVIDER_ID ? microsoftFoundrySettingsError(settings) : null
  if (foundryError) throw new GatewayWriteError(400, "invalid_settings", foundryError)
  if (npm === "@ai-sdk/azure" && (typeof settings.resourceName !== "string" || !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(settings.resourceName))) {
    throw new GatewayWriteError(400, "invalid_settings", "Azure requires a resourceName DNS label.")
  }
}

export function storedProviderCatalog(provider: Pick<GatewayProvider, "provider_id" | "name" | "settings">): ModelsDevProvider | null {
  if (isLiteLlmProviderId(provider.provider_id)) return liteLlmCatalogProvider(provider)
  if (isTrueFoundryProviderId(provider.provider_id)) return trueFoundryCatalogProvider(provider)
  if (isGatewayCustomProviderId(provider.provider_id)) return customCatalogProvider(provider)
  return null
}

export function hasStoredProviderCatalog(providerId: string): boolean {
  return isLiteLlmProviderId(providerId) || isTrueFoundryProviderId(providerId) || isGatewayCustomProviderId(providerId)
}

export async function trustedProviderCatalog(provider: Pick<GatewayProvider, "provider_id" | "name" | "settings">): Promise<ModelsDevProvider | null> {
  return hasStoredProviderCatalog(provider.provider_id) ? storedProviderCatalog(provider) : getModelsDevProvider(provider.provider_id)
}

export async function gatewayCatalog(providerId: string, modelIds: string[]) {
  if (isLiteLlmProviderId(providerId)) throw new GatewayWriteError(400, "litellm_setup_required", "Create LiteLLM providers with POST /v1/inference-providers/litellm so OpenWork can sync their models.")
  if (isTrueFoundryProviderId(providerId)) throw new GatewayWriteError(400, "truefoundry_setup_required", "Create TrueFoundry providers with POST /v1/inference-providers/truefoundry so OpenWork can sync their models and create each person's key.")
  if (isGatewayCustomProviderId(providerId)) throw new GatewayWriteError(400, "custom_setup_required", "A person adds custom OpenAI-compatible providers in OpenWork (AI Gateway, Add a provider, Another provider), where the address, key and models are tested privately. Agents and this route can't create them; the API is POST /v1/inference-providers/custom.")
  const catalog = await getModelsDevProvider(providerId)
  if (!catalog) throw new GatewayWriteError(404, "provider_not_found")
  return resolveGatewayCatalog(catalog, modelIds)
}

export function resolveGatewayCatalog(catalog: ModelsDevProvider, modelIds: string[], config = buildProviderConfigSnapshot(catalog), strict = true) {
  if (!isSupportedGatewayNpm(catalog.npm)) throw new GatewayWriteError(400, "unsupported_provider")
  if (strict) for (const id of modelIds) {
    if (!catalog.models.some((model) => model.id === id)) throw new GatewayWriteError(404, "model_not_found", `Model ${id} is not in this provider's catalog.`)
  }
  const selected = catalog.models.filter((model) => !modelIds.length || modelIds.includes(model.id))
  const models = selected.filter((model) => {
    const error = gatewayModelConfigurationError(config, [model.config])
    if (error && strict && modelIds.length) throw new GatewayWriteError(400, "unsupported_model_sdk", `Model ${model.id}: ${error}`)
    return !error
  })
  const excluded = selected.length - models.length
  const missing = new Set(modelIds.filter((id) => !catalog.models.some((model) => model.id === id))).size
  const warnings = [
    ...(excluded ? [`${excluded} catalog model(s) excluded by Gateway SDK/configuration compatibility. All models means all supported catalog models.`] : []),
    ...(missing ? [`${missing} selected model(s) are no longer in the catalog. The explicit modelIds policy is retained.`] : []),
  ]
  return { catalog, config, models, ...(warnings.length ? { catalogWarning: warnings.join(" ") } : {}) }
}

const catalogUnavailableWarning = "Catalog refresh unavailable. Previously configured models are retained within the saved modelIds policy."
const catalogSdkChangedWarning = "The catalog provider SDK changed or is unsupported. Create a separate provider to use the new SDK; the saved provider configuration is retained."

function catalogCompatible(catalog: ModelsDevProvider, provider: GatewayProvider) {
  return catalog.id === provider.provider_id && isSupportedGatewayNpm(catalog.npm) && catalog.npm === readProviderConfigNpm(provider.provider_config)
}

export type GatewayCatalogRefreshOptions = {
  write?: boolean
  mayWrite?: (tx: GatewayTx) => Promise<boolean>
}

export async function refreshGatewayCatalog(provider: GatewayProvider, audit?: ProviderAuditCapture | null, options: GatewayCatalogRefreshOptions = {}) {
  if (audit && (audit.context.scope !== provider.id || audit.context.organizationId !== provider.organization_id)) throw new Error("audit_provider_scope_mismatch")
  const resolveCapture = async (): Promise<ProviderAuditCapture | null> => audit === undefined
    ? loadProviderAudit(db, "auditCaptureEnabled" in env && env.auditCaptureEnabled === true, providerSystemAuditContext(provider.organization_id, provider.id), "catalog.refresh")
    : audit ? { ...audit, step: "catalog.refresh" } : null
  const onRow = hasStoredProviderCatalog(provider.provider_id)
  const fetched = onRow ? null : await getModelsDevProvider(provider.provider_id).catch(() => null)
  let capture: ProviderAuditCapture | null | undefined
  try {
    const [snapshot] = await db.select().from(GatewayProviderTable)
      .where(and(eq(GatewayProviderTable.id, provider.id), eq(GatewayProviderTable.organization_id, provider.organization_id)))
    if (!snapshot) throw new GatewayWriteError(404, "inference_provider_not_found")
    const catalog = onRow ? storedProviderCatalog(snapshot) : fetched
    if (!catalog) return { provider: snapshot, catalogWarning: catalogUnavailableWarning }
    if (!catalogCompatible(catalog, snapshot)) return { provider: snapshot, catalogWarning: catalogSdkChangedWarning }
    const preview = resolveGatewayCatalog(catalog, snapshot.model_ids, snapshot.provider_config, false)
    const stored = await db.select().from(GatewayProviderModelTable).where(eq(GatewayProviderModelTable.gateway_provider_id, snapshot.id))
    if (!gatewayModelsChanged(stored, preview.models)) return { provider: snapshot, catalogWarning: preview.catalogWarning }
    if (options.write === false) return { provider: snapshot, catalogWarning: preview.catalogWarning }
    const writeCapture = capture = await resolveCapture()
    return await db.transaction(async (tx) => {
      if (writeCapture) await recheckAuditEntitlement(tx, provider.organization_id)
      const [current] = await tx.select().from(GatewayProviderTable)
        .where(and(eq(GatewayProviderTable.id, provider.id), eq(GatewayProviderTable.organization_id, provider.organization_id))).for("update")
      if (!current) throw new GatewayWriteError(404, "inference_provider_not_found")
      const lockedCatalog = onRow ? storedProviderCatalog(current) : catalog
      if (!lockedCatalog) return { provider: current, catalogWarning: catalogUnavailableWarning }
      if (!catalogCompatible(lockedCatalog, current)) return { provider: current, catalogWarning: catalogSdkChangedWarning }
      const resolved = resolveGatewayCatalog(lockedCatalog, current.model_ids, current.provider_config, false)
      if (options.mayWrite && !(await options.mayWrite(tx))) return { provider: current, catalogWarning: resolved.catalogWarning }
      return providerAuditMutation(tx, writeCapture, async () => {
        if (await writeGatewayModels(tx, current, resolved.models)) {
          current.updated_at = new Date()
          await tx.update(GatewayProviderTable).set({ updated_at: current.updated_at }).where(eq(GatewayProviderTable.id, current.id))
        }
        return { provider: current, catalogWarning: resolved.catalogWarning }
      })
    })
  } catch (error) {
    await recordProviderAttempt(db, capture === undefined ? await resolveCapture() : capture, error instanceof GatewayWriteError ? error.status : 500)
    throw error
  }
}

type GatewayModelInput = { id: string; name: string; config: Record<string, unknown> }
type GatewayModelRow = typeof GatewayProviderModelTable.$inferSelect

const modelRowCurrent = (row: GatewayModelRow, model: GatewayModelInput) =>
  row.name === model.name && isDeepStrictEqual(row.model_config, JSON.parse(JSON.stringify(model.config)))

export const modelIdKey = (id: string) => id.toLowerCase()

function uniqueGatewayModels(models: GatewayModelInput[]) {
  const seen = new Set<string>()
  return models.filter((model) => {
    const key = modelIdKey(model.id)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function gatewayModelsChanged(existing: GatewayModelRow[], models: GatewayModelInput[]) {
  const unique = uniqueGatewayModels(models)
  if (existing.some((row) => !unique.some((model) => modelIdKey(model.id) === modelIdKey(row.model_id)))) return true
  return unique.some((model) => {
    const row = existing.find((row) => modelIdKey(row.model_id) === modelIdKey(model.id))
    return !row || row.model_id !== model.id || !modelRowCurrent(row, model)
  })
}

export async function writeGatewayModels(tx: GatewayTx, provider: GatewayProvider, models: GatewayModelInput[], options: { createIds?: ReadonlyMap<string, GatewayModelRow["id"]> } = {}) {
  const existing = await tx.select().from(GatewayProviderModelTable).where(eq(GatewayProviderModelTable.gateway_provider_id, provider.id))
  const unique = uniqueGatewayModels(models)
  if (unique.length !== models.length) {
    console.warn("gateway_models_case_duplicates_skipped", { gatewayProviderId: provider.id, skipped: models.filter((model) => !unique.includes(model)).map((model) => model.id) })
  }
  const desiredModelIds = new Set(unique.map((model) => modelIdKey(model.id)))
  const existingByModelId = new Map(existing.map((row) => [modelIdKey(row.model_id), row]))
  const removed = existing.filter((row) => !desiredModelIds.has(modelIdKey(row.model_id))).map((row) => row.id)
  const added = new Map<string, GatewayModelRow["id"]>()
  let changed = removed.length > 0
  if (removed.length) {
    await tx.delete(GatewayModelGroupModelTable).where(inArray(GatewayModelGroupModelTable.gateway_provider_model_id, removed))
    await tx.delete(GatewayProviderModelTable).where(and(eq(GatewayProviderModelTable.gateway_provider_id, provider.id), inArray(GatewayProviderModelTable.id, removed)))
  }
  for (const model of unique) {
    const row = existingByModelId.get(modelIdKey(model.id))
    if (row && row.model_id === model.id && modelRowCurrent(row, model)) continue
    changed = true
    if (row) await tx.update(GatewayProviderModelTable).set({ model_id: model.id, name: model.name, model_config: model.config }).where(eq(GatewayProviderModelTable.id, row.id))
    else {
      const id = options.createIds?.get(modelIdKey(model.id)) ?? createDenTypeId("inferenceProviderModel")
      await tx.insert(GatewayProviderModelTable).values({ id, gateway_provider_id: provider.id, model_id: model.id, name: model.name, model_config: model.config })
      added.set(model.id, id)
    }
  }
  if (added.size && provider.provider_id === "openai") await restoreProfileLinks(tx, provider, added)
  return changed
}

async function restoreProfileLinks(tx: GatewayTx, provider: GatewayProvider, added: ReadonlyMap<string, GatewayModelRow["id"]>) {
  const groups = await tx.select({ id: GatewayModelGroupTable.id, profile: GatewayModelGroupTable.profile }).from(GatewayModelGroupTable)
    .where(eq(GatewayModelGroupTable.gateway_provider_id, provider.id))
  const restored = groups.flatMap((group) => {
    const model = group.profile && added.get(group.profile.model)
    return model ? [{ id: createDenTypeId("gatewayModelGroupModel"), model_group_id: group.id, gateway_provider_model_id: model }] : []
  })
  if (restored.length) await tx.insert(GatewayModelGroupModelTable).values(restored)
}

export async function enableGatewayGroupModels(tx: GatewayTx, provider: GatewayProvider, catalog: ModelsDevProvider, groupId: typeof GatewayModelGroupTable.$inferSelect.id, modelIds: string[]) {
  if (provider.status !== "active") throw new GatewayWriteError(409, "provider_disabled")
  if (catalog.id !== provider.provider_id || catalog.npm !== readProviderConfigNpm(provider.provider_config)) throw new GatewayWriteError(409, "provider_catalog_changed")
  const [group] = await tx.select().from(GatewayModelGroupTable)
    .where(and(eq(GatewayModelGroupTable.id, groupId), eq(GatewayModelGroupTable.gateway_provider_id, provider.id)))
  if (!group) throw new GatewayWriteError(404, "model_group_not_found")
  if (group.profile) throw new GatewayWriteError(409, "profile_membership_locked", "A profile selects exactly one base model.")
  if (group.status !== "active") throw new GatewayWriteError(409, "model_group_disabled")
  const requested = [...new Set(modelIds)]
  const selected = resolveGatewayCatalog(catalog, requested, provider.provider_config).models
  const existing = await tx.select().from(GatewayProviderModelTable).where(eq(GatewayProviderModelTable.gateway_provider_id, provider.id))
  const links = await tx.select().from(GatewayModelGroupModelTable).where(eq(GatewayModelGroupModelTable.model_group_id, group.id))
  const added: string[] = []
  let changed = false
  for (const model of selected) {
    const row = existing.find((candidate) => modelIdKey(candidate.model_id) === modelIdKey(model.id))
    const rowId = row?.id ?? createDenTypeId("inferenceProviderModel")
    if (!row) {
      await tx.insert(GatewayProviderModelTable).values({ id: rowId, gateway_provider_id: provider.id, model_id: model.id, name: model.name, model_config: model.config })
      changed = true
    } else if (row.name !== model.name || !isDeepStrictEqual(row.model_config, model.config)) {
      await tx.update(GatewayProviderModelTable).set({ name: model.name, model_config: model.config }).where(eq(GatewayProviderModelTable.id, rowId))
      changed = true
    }
    if (!links.some((link) => link.gateway_provider_model_id === rowId)) {
      await tx.insert(GatewayModelGroupModelTable).values({ id: createDenTypeId("gatewayModelGroupModel"), model_group_id: group.id, gateway_provider_model_id: rowId })
      added.push(model.id)
      changed = true
    }
  }
  const policy = provider.model_ids.length ? [...new Set([...provider.model_ids, ...requested])] : provider.model_ids
  const groupModelIds = [...new Set([...links.map((link) => existing.find((row) => row.id === link.gateway_provider_model_id)?.model_id).filter((id): id is string => Boolean(id)), ...requested])]
  if (policy.length > 500 || groupModelIds.length > 500) throw new GatewayWriteError(400, "too_many_models")
  if (changed || policy.length !== provider.model_ids.length) {
    await tx.update(GatewayProviderTable).set({ model_ids: policy, updated_at: new Date() }).where(eq(GatewayProviderTable.id, provider.id))
  }
  return { inferenceProviderId: provider.id, modelGroupId: group.id, modelIds: policy, groupModelIds, addedModelIds: added }
}

export async function writeGatewayGroup(tx: GatewayTx, provider: GatewayProvider, input: GatewayModelGroupPatch, groupId?: typeof GatewayModelGroupTable.$inferSelect.id, options: { createId?: typeof GatewayModelGroupTable.$inferSelect.id } = {}) {
  const { allModels } = input
  const modelIds = input.modelIds ?? (input.profile ? [input.profile.model] : undefined)
  if (allModels && modelIds !== undefined) throw new GatewayWriteError(400, "invalid_request", "Specify either modelIds or allModels, not both.")
  const [existing] = groupId ? await tx.select().from(GatewayModelGroupTable)
    .where(and(eq(GatewayModelGroupTable.id, groupId), eq(GatewayModelGroupTable.gateway_provider_id, provider.id))) : []
  if (groupId && !existing) throw new GatewayWriteError(404, "model_group_not_found")
  const name = input.name ?? existing?.name
  if (!name) throw new GatewayWriteError(400, "invalid_request")
  if (existing && input.profile && !existing.profile) throw new GatewayWriteError(409, "group_not_profile", "Create a new profile rather than changing the meaning of existing grants.")
  const profile = input.profile ?? existing?.profile
  if (profile) {
    if (allModels || (modelIds && (modelIds.length !== 1 || modelIds[0] !== profile.model)) || (existing?.profile && profile.model !== existing.profile.model)) {
      throw new GatewayWriteError(400, "invalid_model_profile", "Choose one configured OpenAI model for this profile.")
    }
    if (existing && existing.profile?.options.access_programs?.cyber !== profile.options.access_programs?.cyber) {
      throw new GatewayWriteError(409, "profile_program_locked", "Create a separate profile to change the access program.")
    }
    if (input.profile || modelIds || input.status === "active") await requireModelProfiles(tx, provider)
  }
  if (input.name) {
    const duplicates = await tx.select({ id: GatewayModelGroupTable.id, profile: GatewayModelGroupTable.profile }).from(GatewayModelGroupTable)
      .where(and(eq(GatewayModelGroupTable.gateway_provider_id, provider.id), eq(GatewayModelGroupTable.name, name)))
    if (duplicates.some((row) => row.id !== existing?.id && (profile || row.profile))) throw new GatewayWriteError(409, "model_profile_exists", "Choose a unique profile name on this provider.")
  }
  const models = allModels === true || modelIds !== undefined
    ? await tx.select().from(GatewayProviderModelTable).where(eq(GatewayProviderModelTable.gateway_provider_id, provider.id))
    : null
  const selected = models === null ? null : models.filter((row) => (allModels === true || modelIds?.includes(row.model_id))
    && (!provider.model_ids.length || provider.model_ids.includes(row.model_id))
    && !gatewayModelConfigurationError(provider.provider_config, [row.model_config]))
  if (modelIds !== undefined && selected?.length !== new Set(modelIds).size) throw new GatewayWriteError(404, "model_not_found", "Groups accept configured catalog model IDs from this provider only.")
  if (profile) {
    const error = gatewayModelProfileError(provider.provider_id, profile, selected?.[0]?.model_config)
    if (error) throw new GatewayWriteError(400, "invalid_model_profile", error)
  }
  const id = existing?.id ?? options.createId ?? createDenTypeId("gatewayModelGroup")
  const values = { name, ...(input.profile ? { profile: input.profile } : {}), description: input.description === undefined ? existing?.description ?? null : input.description, status: input.status ?? existing?.status ?? "active", updated_at: new Date() }
  if (existing) await tx.update(GatewayModelGroupTable).set(values).where(eq(GatewayModelGroupTable.id, id))
  else await tx.insert(GatewayModelGroupTable).values({ id, gateway_provider_id: provider.id, ...values })
  if (selected) {
    const links = existing ? await tx.select().from(GatewayModelGroupModelTable).where(eq(GatewayModelGroupModelTable.model_group_id, id)) : []
    const wanted = new Set(selected.map((model) => model.id))
    const kept = new Set<string>()
    const removed = links.filter((link) => {
      if (!wanted.has(link.gateway_provider_model_id) || kept.has(link.gateway_provider_model_id)) return true
      kept.add(link.gateway_provider_model_id)
      return false
    }).map((link) => link.id)
    if (removed.length) await tx.delete(GatewayModelGroupModelTable).where(inArray(GatewayModelGroupModelTable.id, removed))
    const added = selected.filter((model) => !kept.has(model.id))
    if (added.length) await tx.insert(GatewayModelGroupModelTable).values(added.map((model) => ({ id: createDenTypeId("gatewayModelGroupModel"), model_group_id: id, gateway_provider_model_id: model.id })))
  }
  return id
}

function savedRoleExternalId(credential: Credential): { externalId?: string } {
  if (credential.kind !== "aws_assume_role" || credential.status !== "active") return {}
  try {
    const parsed = parseGatewayProviderSecret(credential.kind, credential.secret)
    return parsed.kind === "aws_assume_role" ? { externalId: parsed.externalId } : {}
  } catch { return {} }
}

export function normalizeCredential(input: GatewayCredentialSetPatch, provider: GatewayProvider, existing?: Credential): CredentialInput | null {
  const envNames = readProviderEnvNames(provider.provider_config)
  let credential = input.credential ?? null
  if (input.apiKeys) {
    if (Object.keys(input.apiKeys).some((name) => !envNames.includes(name))) throw new GatewayWriteError(400, "invalid_api_keys", "API key fields must match the trusted provider catalog.")
    if (!Object.values(input.apiKeys).some((value) => value.trim())) throw new GatewayWriteError(400, "invalid_credential", "Provide a non-empty API key, or omit apiKeys to keep the stored credential.")
    const values: Record<string, string> = {}
    if (existing?.status === "active") {
      const parsed = parseGatewayProviderSecret(existing.kind, existing.secret)
      if (parsed.kind === "api_key_map") Object.assign(values, parsed.apiKeys)
      if (parsed.kind === "api_key") {
        const primary = inferenceCredentialEnvNames(envNames)[0]
        if (primary) values[primary] = existing.secret
      }
    }
    for (const [name, value] of Object.entries(input.apiKeys)) if (value.trim()) values[name] = value.trim()
    credential = { kind: "api_key_map", secret: JSON.stringify(values) }
  }
  if (!credential) return null
  try {
    const parsed = parseGatewayProviderSecret(credential.kind, credential.secret)
    if (!isInferenceCredentialKindSupported(parsed.kind, provider.provider_id)
      || parsed.kind === "aws_sso" || parsed.kind === "oauth_azure" || parsed.kind === "oauth_oidc"
      || parsed.kind === "api_key_map" && !pickInferenceApiKeyFromMap(parsed.apiKeys, envNames)
      || parsed.kind === "aws_keys" && parsed.awsKeys.region !== undefined && !isAwsRegion(parsed.awsKeys.region)) throw new Error("invalid")
  } catch { throw new GatewayWriteError(400, "invalid_credential", "Credential kind and key fields must match the trusted provider catalog.") }
  return credential
}

export async function reusableAwsCredential(tx: GatewayTx, target: GatewayProvider, sourceId: string): Promise<CredentialInput> {
  const unavailable = () => new GatewayWriteError(400, "credential_source_unavailable", "Those saved AWS keys can't be reused. Enter the keys for this provider instead.")
  if (!isAwsGatewayNpm(readProviderConfigNpm(target.provider_config))) throw unavailable()
  const [source] = await tx.select().from(GatewayProviderTable)
    .where(and(eq(GatewayProviderTable.id, normalizeDenTypeId("inferenceProvider", sourceId)), eq(GatewayProviderTable.organization_id, target.organization_id)))
  if (!source || source.id === target.id || source.status !== "active" || !isAwsGatewayNpm(readProviderConfigNpm(source.provider_config))) throw unavailable()
  const rows = await tx.select({ credential: GatewayProviderCredentialTable }).from(GatewayProviderCredentialTable)
    .innerJoin(GatewayCredentialSetTable, eq(GatewayCredentialSetTable.id, GatewayProviderCredentialTable.credential_set_id))
    .where(and(
      eq(GatewayProviderCredentialTable.gateway_provider_id, source.id),
      eq(GatewayProviderCredentialTable.organization_id, target.organization_id),
      eq(GatewayProviderCredentialTable.subject, "org"),
      isNull(GatewayProviderCredentialTable.org_membership_id),
      eq(GatewayProviderCredentialTable.status, "active"),
      eq(GatewayCredentialSetTable.gateway_provider_id, source.id),
      eq(GatewayCredentialSetTable.credential_mode, "org"),
      eq(GatewayCredentialSetTable.status, "active"),
    ))
  const usable = rows.map((row) => row.credential)
    .filter((row) => (row.kind === "aws_keys" || row.kind === "api_key") && (!row.expires_at || row.expires_at.getTime() > Date.now()))
  if (usable.length !== 1) throw unavailable()
  const [credential] = usable
  try {
    const parsed = parseGatewayProviderSecret(credential.kind, credential.secret)
    if (parsed.kind === "aws_keys") {
      const { region: _region, ...keys } = parsed.awsKeys
      return { kind: "aws_keys", secret: JSON.stringify(keys) }
    }
    if (parsed.kind === "api_key" && parsed.apiKey) return { kind: "api_key", secret: parsed.apiKey }
  } catch {}
  throw unavailable()
}

export async function writeGatewaySet(
  tx: GatewayTx,
  provider: GatewayProvider,
  input: GatewayCredentialSetPatch,
  target: GatewaySet["id"] | { createdByOrgMembershipId: GatewayMemberId },
  options: { awaitOrganizationKey?: boolean; createId?: GatewaySet["id"]; liteLlmTokenSignIn?: { scopeChanged: boolean } } = {},
) {
  const setId = typeof target === "string" ? target : undefined
  let creatorId: GatewayMemberId | null = null
  if (!setId) {
    if (!target || typeof target === "string") throw new GatewayWriteError(400, "creator_required")
    const [creator] = await tx.select({ id: MemberTable.id, userId: MemberTable.userId }).from(MemberTable)
      .where(and(eq(MemberTable.id, target.createdByOrgMembershipId), eq(MemberTable.organizationId, provider.organization_id), isNull(MemberTable.removedAt))).for("update")
    if (!creator?.userId) throw new GatewayWriteError(403, "forbidden")
    creatorId = creator.id
  }
  const [existing] = setId ? await tx.select().from(GatewayCredentialSetTable)
    .where(and(eq(GatewayCredentialSetTable.id, setId), eq(GatewayCredentialSetTable.gateway_provider_id, provider.id))).for("update") : []
  if (setId && !existing) throw new GatewayWriteError(404, "credential_set_not_found")
  const name = input.name ?? existing?.name
  const mode = input.credentialMode ?? existing?.credential_mode
  if (!name || !mode) throw new GatewayWriteError(400, "invalid_request")
  const clientId = input.oauthClientId === undefined ? existing?.oauth_client_id ?? null : input.oauthClientId || null
  const clientSecret = input.oauthClientSecret === undefined ? existing?.oauth_client_secret ?? null : input.oauthClientSecret || null
  const tenantId = input.oauthTenantId === undefined ? mode === "org" ? null : existing?.oauth_tenant_id ?? null : input.oauthTenantId.trim().toLowerCase() || null
  const awsSso = input.awsSso === undefined ? mode === "org" ? null : existing?.aws_sso ?? null : input.awsSso === null ? null : readAwsSsoSettings(input.awsSso)
  if (input.awsSso && !awsSso) throw new GatewayWriteError(400, "invalid_aws_sso", "Enter the AWS access portal URL, IAM Identity Center region, 12-digit AWS account ID and permission set name.")
  const signIn = { oauth_client_id: clientId, oauth_client_secret: clientSecret, oauth_tenant_id: tenantId, aws_sso: awsSso }
  if (isTrueFoundryProviderId(provider.provider_id)) throw new GatewayWriteError(400, "truefoundry_managed", "OpenWork manages this TrueFoundry provider's credentials. Replace the admin key with PATCH /v1/inference-providers/{inferenceProviderId}/truefoundry.")
  if (isGatewayCustomProviderId(provider.provider_id)) {
    if (mode !== "org") throw new GatewayWriteError(400, "unsupported_credential_mode", "Custom providers use one organization API key. Per-member sign-in isn't available for them.")
    if (input.apiKeys !== undefined || (input.credential !== undefined && input.credential.kind !== "api_key")) {
      throw new GatewayWriteError(400, "invalid_credential", "Custom providers use one API key. Replace it with PATCH /v1/inference-providers/{inferenceProviderId}/custom.")
    }
    if (!existing || (existing.status !== "active" && input.status === "active")) {
      const active = await tx.select({ id: GatewayCredentialSetTable.id }).from(GatewayCredentialSetTable)
        .where(and(eq(GatewayCredentialSetTable.gateway_provider_id, provider.id), eq(GatewayCredentialSetTable.status, "active")))
      if (active.some((set) => set.id !== existing?.id)) throw new GatewayWriteError(409, "custom_single_key", "Custom providers have one API key. Replace it with PATCH /v1/inference-providers/{inferenceProviderId}/custom instead of adding another credential set.")
    }
  }
  const litellm = isLiteLlmProviderId(provider.provider_id)
  const method = providerMemberSignInMethod(provider)
  const signInScope = providerMemberSignInScope(provider)
  if (signInScope !== null && !options.liteLlmTokenSignIn && (!existing || (input.credentialMode !== undefined && input.credentialMode !== existing.credential_mode)
    || input.oauthClientId !== undefined || input.oauthClientSecret !== undefined || input.oauthTenantId !== undefined)) {
    throw new GatewayWriteError(400, "litellm_entra_managed", "Change this provider's member sign-in settings with PATCH /v1/inference-providers/{inferenceProviderId}/litellm.")
  }
  if (mode === "member" && ((!method && !litellm) || input.credential !== undefined || input.apiKeys !== undefined)) {
    throw new GatewayWriteError(400, "unsupported_credential_mode", "Member sets use each member's own sign-in or key, never an uploaded shared credential.")
  }
  if (litellm && !method && (clientId || clientSecret)) throw new GatewayWriteError(400, "unsupported_oauth_client", "LiteLLM sets do not use an OAuth client.")
  const extraneous = memberSignInExtraneousFields(mode === "member" ? method : null, mode === "member" ? signIn : { ...signIn, oauth_client_id: null, oauth_client_secret: null })
  if (extraneous) throw new GatewayWriteError(400, "unsupported_sign_in_settings", extraneous)
  const id = existing?.id ?? options.createId ?? createDenTypeId("gatewayCredentialSet")
  const modeChanged = existing && mode !== existing.credential_mode
  const clientChanged = existing && (options.liteLlmTokenSignIn?.scopeChanged === true || !sameMemberSignInConfiguration(signIn, existing))
  const disabled = existing?.status === "active" && input.status === "disabled"
  const enabled = existing && existing.status !== "active" && input.status === "active"
  if (mode === "member" && method && (!existing || modeChanged || clientChanged || enabled)) {
    const error = memberSignInConfigurationError(method, signIn, signInScope)
    if (error) throw new GatewayWriteError(400, "oauth_client_required", error)
  }
  if (modeChanged || clientChanged || disabled) await tx.select({ id: GatewayProviderOauthStateTable.id }).from(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.credential_set_id, id)).for("update")
  const credentials = existing ? await tx.select().from(GatewayProviderCredentialTable).where(eq(GatewayProviderCredentialTable.credential_set_id, id)).for("update") : []
  if (credentials.some((row) => row.organization_id !== provider.organization_id || row.gateway_provider_id !== provider.id)) throw new GatewayWriteError(409, "credential_set_inconsistent")
  const orgCredential = credentials.find((row) => row.subject === "org" && row.org_membership_id === null)
  const credential = normalizeCredential(input, provider, mode === existing?.credential_mode ? orgCredential : undefined)
  if ((credential?.kind === "aws_assume_role" || credential?.kind === "gcp_workload_identity")
    && !await organizationFeatureEnabled(provider.organization_id, "gatewayCloudFederation", { database: tx, lock: "share" })) {
    throw new GatewayWriteError(403, "federation_disabled", "Federated inference credentials are disabled.")
  }
  const awsRole = credential?.kind === "aws_assume_role" ? await claimAwsRole(tx, provider.organization_id, credential.secret) : null
  if (awsRole && "refusal" in awsRole) throw new GatewayWriteError(awsRole.refusal.status, awsRole.refusal.code, awsRole.refusal.message)
  const awaitingKey = options.awaitOrganizationKey === true && !existing && mode === "org"
  if (mode === "org" && !credential && !awaitingKey && (!existing || modeChanged || enabled && orgCredential?.status !== "active")) {
    throw new GatewayWriteError(400, "credential_required", "Provide a non-empty organization credential to create this set, switch to organization mode, or re-enable it without an active credential.")
  }
  if (modeChanged || clientChanged || disabled) await tx.delete(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.credential_set_id, id))
  const memberKind = method ? memberSignInCredentialKind(method) : null
  const revoked = credentials.filter((row) => row.status !== "revoked" && (modeChanged || input.status === "disabled" || clientChanged && row.kind === memberKind))
  if (revoked.length) await tx.update(GatewayProviderCredentialTable).set({ status: "revoked", secret: "{}", expires_at: null, scopes: null, refreshing_until: null, last_error: null, updated_at: new Date() }).where(inArray(GatewayProviderCredentialTable.id, revoked.map((row) => row.id)))
  const values = { name, credential_mode: mode, ...signIn, status: input.status ?? existing?.status ?? "active", updated_at: new Date() }
  if (existing) await tx.update(GatewayCredentialSetTable).set(values).where(eq(GatewayCredentialSetTable.id, id))
  else await tx.insert(GatewayCredentialSetTable).values({ id, gateway_provider_id: provider.id, created_by_org_membership_id: creatorId, ...values })
  if (credential) {
    const value = { kind: credential.kind, secret: credential.secret, aws_role_key: awsRole?.key ?? null, status: "active" as const, expires_at: null, refreshing_until: null, last_error: null, updated_at: new Date(),
      ...(orgCredential?.secret !== credential.secret || orgCredential.kind !== credential.kind
        ? { secretRevision: crypto.randomUUID(), health_problem: null, health_observed_at: null } : {}) }
    if (orgCredential) await tx.update(GatewayProviderCredentialTable).set(value).where(eq(GatewayProviderCredentialTable.id, orgCredential.id))
    else await tx.insert(GatewayProviderCredentialTable).values({ id: createDenTypeId("inferenceProviderCredential"), gateway_provider_id: provider.id, credential_set_id: id, organization_id: provider.organization_id, subject: "org", org_membership_id: null, ...value })
  }
  return { id, revoked }
}

async function requireModelProfiles(tx: GatewayTx, provider: GatewayProvider) {
  if (!await organizationFeatureEnabled(provider.organization_id, "gatewayModelProfiles", { database: tx, lock: "share" })) {
    throw new GatewayWriteError(403, "feature_disabled", "Model profiles are not enabled for this organization.")
  }
}

export async function writeGatewayGrant(tx: GatewayTx, provider: GatewayProvider, input: GatewayAccessGrantWrite, grantId?: typeof GatewayProviderAccessTable.$inferSelect.id, options: { createId?: typeof GatewayProviderAccessTable.$inferSelect.id } = {}) {
  const groupId = normalizeDenTypeId("gatewayModelGroup", input.modelGroupId)
  const setId = normalizeDenTypeId("gatewayCredentialSet", input.credentialSetId)
  const [group] = await tx.select().from(GatewayModelGroupTable).where(and(eq(GatewayModelGroupTable.id, groupId), eq(GatewayModelGroupTable.gateway_provider_id, provider.id)))
  const [set] = await tx.select().from(GatewayCredentialSetTable).where(and(eq(GatewayCredentialSetTable.id, setId), eq(GatewayCredentialSetTable.gateway_provider_id, provider.id)))
  if (!group || !set) throw new GatewayWriteError(404, "matrix_resource_not_found")
  if (Boolean(group.profile) !== Boolean(input.profile)) throw new GatewayWriteError(409, "model_profile_mismatch", "Explicitly select a model profile when granting access to it.")
  if (group.profile) {
    await requireModelProfiles(tx, provider)
    const [model] = await tx.select({ config: GatewayProviderModelTable.model_config }).from(GatewayModelGroupModelTable)
      .innerJoin(GatewayProviderModelTable, eq(GatewayProviderModelTable.id, GatewayModelGroupModelTable.gateway_provider_model_id))
      .where(and(eq(GatewayModelGroupModelTable.model_group_id, group.id), eq(GatewayProviderModelTable.gateway_provider_id, provider.id),
        eq(GatewayProviderModelTable.model_id, group.profile.model)))
    if (!model || gatewayModelProfileError(provider.provider_id, group.profile, model.config)) {
      throw new GatewayWriteError(409, "profile_unavailable", "The profile's base model or options are no longer available.")
    }
  }
  if (group.profile?.options.access_programs && (input.audience.type !== "member" || set.credential_mode !== "org")) throw new GatewayWriteError(400, "profile_member_required", "Grant a restricted program to individual members using an approved organization credential set.")
  const memberId = input.audience.type === "member" ? normalizeDenTypeId("member", input.audience.memberId) : null
  const teamId = input.audience.type === "team" ? normalizeDenTypeId("team", input.audience.teamId) : null
  if (memberId) {
    const [member] = await tx.select({ id: MemberTable.id }).from(MemberTable)
      .where(and(eq(MemberTable.id, memberId), eq(MemberTable.organizationId, provider.organization_id), isNull(MemberTable.removedAt)))
    if (!member) throw new GatewayWriteError(404, "member_not_found")
  }
  if (teamId) {
    const [team] = await tx.select({ id: TeamTable.id }).from(TeamTable).where(and(eq(TeamTable.id, teamId), eq(TeamTable.organizationId, provider.organization_id)))
    if (!team) throw new GatewayWriteError(404, "team_not_found")
  }
  const audienceKey = gatewayAudienceKey(input.audience)
  const [duplicate] = await tx.select().from(GatewayProviderAccessTable).where(and(eq(GatewayProviderAccessTable.gateway_provider_id, provider.id), eq(GatewayProviderAccessTable.model_group_id, groupId), eq(GatewayProviderAccessTable.credential_set_id, setId), eq(GatewayProviderAccessTable.audience_key, audienceKey)))
  if (duplicate && duplicate.id !== grantId) throw new GatewayWriteError(409, "access_grant_exists")
  const id = grantId ?? options.createId ?? createDenTypeId("inferenceProviderAccess")
  const values = { model_group_id: groupId, credential_set_id: setId, org_membership_id: memberId, team_id: teamId, audience_key: audienceKey }
  if (grantId) await tx.update(GatewayProviderAccessTable).set(values).where(and(eq(GatewayProviderAccessTable.id, id), eq(GatewayProviderAccessTable.gateway_provider_id, provider.id)))
  else await tx.insert(GatewayProviderAccessTable).values({ id, gateway_provider_id: provider.id, ...values })
  return id
}

export function gatewayGrantSummary(row: typeof GatewayProviderAccessTable.$inferSelect, profile = false): GatewayAccessGrant {
  return { id: row.id, modelGroupId: row.model_group_id, ...(profile ? { profile: true } : {}), credentialSetId: row.credential_set_id,
    audience: row.org_membership_id ? { type: "member", memberId: row.org_membership_id } : row.team_id ? { type: "team", teamId: row.team_id } : { type: "organization" } }
}

export function publicGatewayPinnedModelIds(pinnedModelIds: readonly string[], usableModels: readonly Pick<GatewayUsableModel, "id" | "upstreamModelId">[]) {
  return [...new Set(pinnedModelIds.flatMap((id) => usableModels.filter((model) => model.upstreamModelId === id).map((model) => model.id)))]
}

export type GatewaySummaryOptions = {
  managerDetails?: boolean
  primary?: boolean
}

function withoutLiteLlmUpstreamConfiguration(status: GatewayLiteLlmStatus): GatewayLiteLlmStatus {
  const { entraScope: _entraScope, oidcIssuer: _oidcIssuer, oidcScope: _oidcScope, signInCheck: _signInCheck, ...shared } = status
  return { ...shared, baseUrl: null, attention: [] }
}

type GatewaySummaryRows = {
  access: Array<typeof GatewayProviderAccessTable.$inferSelect>
  catalogModels: Array<typeof GatewayProviderModelTable.$inferSelect>
  credentials: Array<{ credential: typeof GatewayProviderCredentialTable.$inferSelect; memberName: string | null; memberEmail: string | null }>
  groups: Array<typeof GatewayModelGroupTable.$inferSelect>
  links: Array<typeof GatewayModelGroupModelTable.$inferSelect>
  liteLlmIssuedKeys: LiteLlmStatusIssuedKeyRow[]
  sets: Array<typeof GatewayCredentialSetTable.$inferSelect>
  trueFoundryUsers: TrueFoundryStatusUserRow[]
}

export type GatewaySummaryReads = {
  credentialHealth?: boolean
  creators: Array<{ id: GatewayMemberId; name: string | null; email: string | null }>
  identities: boolean
  manage: boolean
  memberId: GatewayMemberId
  providers: ReadonlyMap<GatewayProvider["id"], GatewaySummaryRows>
  signInDisabled: ReadonlySet<GatewayProvider["id"]>
  profilesEnabled: boolean
  trueFoundryLimitScopes: ReadonlySet<GatewayProvider["id"] | null>
  statusPeople: Array<{ id: GatewayMemberId; name: string | null; email: string | null }>
  teamIds: string[]
}

function usesCompanySignIn(provider: GatewayProvider) {
  return isLiteLlmProviderId(provider.provider_id) && readLiteLlmSettings(provider.settings)?.keySource === "oidc"
}

async function disabledSignInProviders(organizationId: GatewayProvider["organization_id"], providers: GatewayProvider[]) {
  const signIn = providers.filter(usesCompanySignIn)
  if (!signIn.length || await organizationFeatureEnabled(organizationId, "ssoModelSignIn")) return new Set<GatewayProvider["id"]>()
  return new Set(signIn.map((provider) => provider.id))
}

function rowsByProvider<Row>(rows: Row[], providerId: (row: Row) => GatewayProvider["id"]) {
  const grouped = new Map<GatewayProvider["id"], Row[]>()
  for (const row of rows) {
    const existing = grouped.get(providerId(row))
    if (existing) existing.push(row)
    else grouped.set(providerId(row), [row])
  }
  return grouped
}

function evaluateGatewayCredentialSetStatus(
  provider: GatewayProvider,
  set: GatewaySet,
  memberId: GatewayMemberId,
  credentials: readonly Credential[],
  vertexAiScope: boolean,
): { configured: boolean; credentialStatus: GatewayCredentialSet["credentialStatus"] } {
  const subject = set.credential_mode === "org" ? "org" : memberId
  const token = credentials.find((row) => row.credential_set_id === set.id && row.subject === subject
    && row.org_membership_id === (set.credential_mode === "org" ? null : memberId) && row.status === "active")
  const method = providerMemberSignInMethod(provider)
  const signInScope = providerMemberSignInScope(provider)
  const litellm = (isLiteLlmProviderId(provider.provider_id) && method === null) || isTrueFoundryProviderId(provider.provider_id)
  const configured = set.credential_mode === "member" ? litellm || Boolean(method && !memberSignInConfigurationError(method, set, signInScope)) : Boolean(token)
  let usable = false
  if (token) {
    try {
      const parsed = parseGatewayProviderSecret(token.kind, token.secret)
      usable = isInferenceCredentialKindSupported(parsed.kind, provider.provider_id, provider.settings)
        && (set.credential_mode === "member"
          ? litellm ? parsed.kind === "api_key" && (!token.expires_at || token.expires_at.getTime() > Date.now())
            : Boolean(method && memberSignInCredentialUsable(method, set, token, parsed, Date.now(), signInScope))
              && (parsed.kind !== "oauth_google" || vertexGrantMatches(vertexAiScope, token.scopes))
          : parsed.kind !== "oauth_azure" && parsed.kind !== "oauth_oidc" && parsed.kind !== "aws_sso"
            && (parsed.kind !== "oauth_google" || token.last_error !== "invalid_client")
            && (parsed.kind !== "oauth_google" || Boolean(token.expires_at && Number.isFinite(token.expires_at.getTime())))
            && (parsed.kind !== "api_key_map" || Boolean(pickInferenceApiKeyFromMap(parsed.apiKeys, readProviderEnvNames(provider.provider_config))))
            && (!token.expires_at || token.expires_at.getTime() > Date.now() || parsed.kind === "oauth_google" && Boolean(parsed.token.refreshToken && set.oauth_client_id && set.oauth_client_secret)))
    } catch { usable = false }
  }
  return {
    configured,
    credentialStatus: provider.status === "active" && set.status === "active" && configured && usable ? "ready" : set.credential_mode === "member" ? "member_auth_required" : "org_credential_missing",
  }
}

export async function resolveGatewayMemberDefaultModel(input: {
  provider: GatewayProvider
  memberId: GatewayMemberId
  teamIds: string[]
  modelId: string
  verifiedActiveMember?: boolean
}): Promise<{ providerID: GatewayProvider["id"]; modelID: string } | null> {
  const { provider, memberId, teamIds, modelId } = input
  if (!input.verifiedActiveMember) {
    const scope = shouldReadFromPrimary() ? "primary" : "replica"
    const member = await requestRead(`gateway-active-member:${scope}:${provider.organization_id}:${memberId}`, async () => {
      const [row] = await db
        .select({ userId: MemberTable.userId })
        .from(MemberTable)
        .where(and(eq(MemberTable.id, memberId), eq(MemberTable.organizationId, provider.organization_id), isNull(MemberTable.removedAt)))
        .limit(1)
      return row ?? null
    })
    if (!member?.userId) throw new GatewayWriteError(403, "forbidden")
  }
  if (provider.status !== "active") return null
  if (usesCompanySignIn(provider) && !await organizationFeatureEnabled(provider.organization_id, "ssoModelSignIn")) return null
  if (provider.model_ids.length > 0 && !provider.model_ids.includes(modelId)) return null

  const candidateModels = (await db
    .select()
    .from(GatewayProviderModelTable)
    .where(and(
      eq(GatewayProviderModelTable.gateway_provider_id, provider.id),
      eq(GatewayProviderModelTable.model_id, modelId),
    )))
    .filter((model) => model.model_id === modelId && !gatewayModelConfigurationError(provider.provider_config, [model.model_config]))
  if (candidateModels.length === 0) return null

  const modelLinks = await db
    .select({
      modelGroupId: GatewayModelGroupModelTable.model_group_id,
      modelRowId: GatewayModelGroupModelTable.gateway_provider_model_id,
    })
    .from(GatewayModelGroupModelTable)
    .innerJoin(
      GatewayModelGroupTable,
      and(
        eq(GatewayModelGroupTable.id, GatewayModelGroupModelTable.model_group_id),
        eq(GatewayModelGroupTable.gateway_provider_id, provider.id),
        eq(GatewayModelGroupTable.status, "active"),
        isNull(GatewayModelGroupTable.profile),
      ),
    )
    .where(inArray(GatewayModelGroupModelTable.gateway_provider_model_id, candidateModels.map((model) => model.id)))
  if (modelLinks.length === 0) return null

  const activeGroupIds = [...new Set(modelLinks.map((link) => link.modelGroupId))]
  const accessRows = await db
    .select({
      grant: GatewayProviderAccessTable,
      set: GatewayCredentialSetTable,
    })
    .from(GatewayProviderAccessTable)
    .innerJoin(
      GatewayCredentialSetTable,
      and(
        eq(GatewayCredentialSetTable.id, GatewayProviderAccessTable.credential_set_id),
        eq(GatewayCredentialSetTable.gateway_provider_id, provider.id),
        eq(GatewayCredentialSetTable.status, "active"),
      ),
    )
    .where(and(
      eq(GatewayProviderAccessTable.gateway_provider_id, provider.id),
      inArray(GatewayProviderAccessTable.model_group_id, activeGroupIds),
    ))
  const grants = effectiveGatewayGrants(accessRows.map((row) => row.grant), memberId, teamIds)
  if (grants.length === 0) return null

  const setsById = new Map(accessRows.map((row) => [row.set.id, row.set]))
  const grantedSetIds = [...new Set(grants.map((grant) => grant.credential_set_id))]
  const credentials = await db
    .select()
    .from(GatewayProviderCredentialTable)
    .where(and(
      eq(GatewayProviderCredentialTable.gateway_provider_id, provider.id),
      eq(GatewayProviderCredentialTable.organization_id, provider.organization_id),
      inArray(GatewayProviderCredentialTable.credential_set_id, grantedSetIds),
      eq(GatewayProviderCredentialTable.status, "active"),
      or(
        and(eq(GatewayProviderCredentialTable.subject, "org"), isNull(GatewayProviderCredentialTable.org_membership_id)),
        and(eq(GatewayProviderCredentialTable.subject, memberId), eq(GatewayProviderCredentialTable.org_membership_id, memberId)),
      ),
    ))
    .orderBy(asc(GatewayProviderCredentialTable.id))

  const vertexAiScope = await providerVertexAiScope(provider)
  const readySetIds = new Set(
    grantedSetIds.filter((setId) => {
      const set = setsById.get(setId)
      return set ? evaluateGatewayCredentialSetStatus(provider, set, memberId, credentials, vertexAiScope).credentialStatus === "ready" : false
    }),
  )
  if (readySetIds.size === 0) return null

  const modelsById = new Map(candidateModels.map((model) => [model.id, model]))
  const linkedModelIdsByGroup = new Map<string, Set<GatewayModelRow["id"]>>()
  for (const link of modelLinks) {
    const ids = linkedModelIdsByGroup.get(link.modelGroupId) ?? new Set<GatewayModelRow["id"]>()
    ids.add(link.modelRowId)
    linkedModelIdsByGroup.set(link.modelGroupId, ids)
  }

  const aliases: Array<{ id: string; name: string }> = []
  for (const grant of grants) {
    if (!readySetIds.has(grant.credential_set_id)) continue
    for (const modelRowId of linkedModelIdsByGroup.get(grant.model_group_id) ?? []) {
      const model = modelsById.get(modelRowId)
      if (!model) continue
      aliases.push({
        id: createGatewayModelAlias({
          modelGroupId: grant.model_group_id,
          credentialSetId: grant.credential_set_id,
          gatewayProviderModelId: model.id,
        }),
        name: model.name,
      })
    }
  }
  aliases.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  return aliases[0] ? { providerID: provider.id, modelID: aliases[0].id } : null
}

export async function readGatewaySummaries(input: { identities: boolean; manage: boolean; memberId: GatewayMemberId; organizationId: GatewayProvider["organization_id"]; providers: GatewayProvider[]; primary?: boolean }): Promise<GatewaySummaryReads> {
  const { manage, memberId, organizationId } = input
  const reader = input.primary ? db.$primary : db
  const providerIds = input.providers.map((provider) => provider.id)
  if (input.providers.some((provider) => provider.organization_id !== organizationId)) throw new Error("gateway_summary_organization_mismatch")
  const liteLlmSettingsByProvider = new Map(
    input.providers.flatMap((provider) => {
      if (!isLiteLlmProviderId(provider.provider_id)) return []
      const settings = readLiteLlmSettings(provider.settings)
      return settings ? [[provider.id, settings] as const] : []
    }),
  )
  const issuedLiteLlmProviderIds = manage
    ? input.providers.flatMap((provider) => {
        const settings = liteLlmSettingsByProvider.get(provider.id)
        return settings && settings.mode === "member" && settings.keySource === "issued" ? [provider.id] : []
      })
    : []
  const trueFoundryProviderIds = manage
    ? input.providers.flatMap((provider) =>
        isTrueFoundryProviderId(provider.provider_id) && readTrueFoundrySettings(provider.settings) ? [provider.id] : [],
      )
    : []
  const [[member], catalogModels, groups, sets, links, access, credentials, teams, signInDisabled, liteLlmIssuedKeyRows, trueFoundryUserRows, trueFoundryLimitScopes] = await Promise.all([
    reader.select({ userId: MemberTable.userId }).from(MemberTable).where(and(eq(MemberTable.id, memberId), eq(MemberTable.organizationId, organizationId), isNull(MemberTable.removedAt))),
    providerIds.length ? reader.select().from(GatewayProviderModelTable).where(inArray(GatewayProviderModelTable.gateway_provider_id, providerIds))
      .orderBy(asc(GatewayProviderModelTable.gateway_provider_id), asc(GatewayProviderModelTable.model_id)) : [],
    providerIds.length ? reader.select().from(GatewayModelGroupTable).where(inArray(GatewayModelGroupTable.gateway_provider_id, providerIds))
      .orderBy(asc(GatewayModelGroupTable.gateway_provider_id), asc(GatewayModelGroupTable.id)) : [],
    providerIds.length ? reader.select().from(GatewayCredentialSetTable).where(inArray(GatewayCredentialSetTable.gateway_provider_id, providerIds))
      .orderBy(asc(GatewayCredentialSetTable.gateway_provider_id), asc(GatewayCredentialSetTable.id)) : [],
    providerIds.length ? reader.select({ link: GatewayModelGroupModelTable, providerId: GatewayModelGroupTable.gateway_provider_id }).from(GatewayModelGroupModelTable)
      .innerJoin(GatewayModelGroupTable, eq(GatewayModelGroupTable.id, GatewayModelGroupModelTable.model_group_id))
      .where(inArray(GatewayModelGroupTable.gateway_provider_id, providerIds)) : [],
    providerIds.length ? reader.select().from(GatewayProviderAccessTable).where(inArray(GatewayProviderAccessTable.gateway_provider_id, providerIds))
      .orderBy(asc(GatewayProviderAccessTable.gateway_provider_id), asc(GatewayProviderAccessTable.audience_key), asc(GatewayProviderAccessTable.model_group_id), asc(GatewayProviderAccessTable.credential_set_id)) : [],
    providerIds.length ? reader.select({ credential: GatewayProviderCredentialTable, memberName: AuthUserTable.name, memberEmail: AuthUserTable.email }).from(GatewayProviderCredentialTable)
      .leftJoin(MemberTable, and(eq(MemberTable.id, GatewayProviderCredentialTable.org_membership_id), eq(MemberTable.organizationId, organizationId))).leftJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
      .where(and(inArray(GatewayProviderCredentialTable.gateway_provider_id, providerIds), eq(GatewayProviderCredentialTable.organization_id, organizationId),
        manage ? undefined : or(
          and(eq(GatewayProviderCredentialTable.subject, "org"), isNull(GatewayProviderCredentialTable.org_membership_id)),
          and(eq(GatewayProviderCredentialTable.subject, memberId), eq(GatewayProviderCredentialTable.org_membership_id, memberId)),
        )))
      .orderBy(asc(GatewayProviderCredentialTable.gateway_provider_id), asc(GatewayProviderCredentialTable.id)) : [],
    input.primary
      ? memberGatewayTeams(reader, organizationId, memberId)
      : listTeamsForMember({ organizationId, memberId }),
    disabledSignInProviders(organizationId, input.providers),
    issuedLiteLlmProviderIds.length
      ? reader.select({
          providerId: GatewayLiteLlmIssuedKeyTable.gateway_provider_id,
          memberId: GatewayLiteLlmIssuedKeyTable.org_membership_id,
          slot: GatewayLiteLlmIssuedKeyTable.slot,
          status: GatewayLiteLlmIssuedKeyTable.status,
        })
          .from(GatewayLiteLlmIssuedKeyTable)
          .where(inArray(GatewayLiteLlmIssuedKeyTable.gateway_provider_id, issuedLiteLlmProviderIds))
      : [],
    trueFoundryProviderIds.length
      ? reader.select({
          providerId: GatewayTrueFoundryUserTable.gateway_provider_id,
          memberId: GatewayTrueFoundryUserTable.org_membership_id,
          status: GatewayTrueFoundryUserTable.status,
          message: GatewayTrueFoundryUserTable.message,
          created: GatewayTrueFoundryUserTable.truefoundry_user_created,
        })
          .from(GatewayTrueFoundryUserTable)
          .where(inArray(GatewayTrueFoundryUserTable.gateway_provider_id, trueFoundryProviderIds))
      : [],
    trueFoundryProviderIds.length ? readTrueFoundryHardLimitScopes(reader, organizationId, trueFoundryProviderIds) : new Set<GatewayProvider["id"] | null>(),
  ])
  if (!member?.userId) throw new GatewayWriteError(403, "forbidden")
  const liteLlmIssuedByProvider = rowsByProvider(liteLlmIssuedKeyRows, (row) => row.providerId)
  const trueFoundryUsersByProvider = rowsByProvider(trueFoundryUserRows, (row) => row.providerId)
  const creatorIds = [...new Set(sets.flatMap((set) => set.created_by_org_membership_id ? [set.created_by_org_membership_id] : []))]
  const statusMemberIds = manage && input.identities
    ? [...new Set([
        ...input.providers.flatMap((provider) => {
          const settings = liteLlmSettingsByProvider.get(provider.id)
          if (!settings) return []
          return liteLlmStatusLookupMemberIds(settings, liteLlmIssuedByProvider.get(provider.id) ?? [])
        }),
        ...trueFoundryProviderIds.flatMap((providerId) =>
          trueFoundryAttentionMemberIds(trueFoundryUsersByProvider.get(providerId) ?? []),
        ),
      ])]
    : []
  const [creators, statusPeople, credentialHealth] = await Promise.all([
    input.identities && creatorIds.length
      ? reader.select({ id: MemberTable.id, name: AuthUserTable.name, email: AuthUserTable.email }).from(MemberTable)
          .leftJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
          .where(and(inArray(MemberTable.id, creatorIds), eq(MemberTable.organizationId, organizationId), isNull(MemberTable.removedAt)))
      : [],
    statusMemberIds.length
      ? reader.select({ id: MemberTable.id, name: AuthUserTable.name, email: AuthUserTable.email }).from(MemberTable)
          .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
          .where(inArray(MemberTable.id, statusMemberIds))
      : [],
    credentials.some(row => row.credential.health_problem)
      && organizationFeatureEnabled(organizationId, "modelCredentialHealth", { userId: member.userId }),
  ])
  const modelsByProvider = rowsByProvider(catalogModels, (row) => row.gateway_provider_id)
  const groupsByProvider = rowsByProvider(groups, (row) => row.gateway_provider_id)
  const setsByProvider = rowsByProvider(sets, (row) => row.gateway_provider_id)
  const linksByProvider = rowsByProvider(links, (row) => row.providerId)
  const accessByProvider = rowsByProvider(access, (row) => row.gateway_provider_id)
  const credentialsByProvider = rowsByProvider(credentials, (row) => row.credential.gateway_provider_id)
  return {
    creators,
    credentialHealth,
    identities: input.identities,
    manage,
    memberId,
    providers: new Map(providerIds.map((id) => [id, {
      access: accessByProvider.get(id) ?? [],
      catalogModels: modelsByProvider.get(id) ?? [],
      credentials: credentialsByProvider.get(id) ?? [],
      groups: groupsByProvider.get(id) ?? [],
      links: (linksByProvider.get(id) ?? []).map((row) => row.link),
      liteLlmIssuedKeys: (liteLlmIssuedByProvider.get(id) ?? []).map(({ memberId: issuedMemberId, slot, status }) => ({ memberId: issuedMemberId, slot, status })),
      sets: setsByProvider.get(id) ?? [],
      trueFoundryUsers: (trueFoundryUsersByProvider.get(id) ?? []).map(({ memberId: tfMemberId, status, message, created }) => ({ memberId: tfMemberId, status, message, created })),
    }])),
    signInDisabled,
    profilesEnabled: groups.some((group) => group.profile) && await organizationFeatureEnabled(organizationId, "gatewayModelProfiles"),
    trueFoundryLimitScopes,
    statusPeople,
    teamIds: teams.map((team) => team.id),
  }
}

export function effectiveGatewaySummaryGrants(provider: GatewayProvider, memberId: GatewayMemberId, reads: GatewaySummaryReads) {
  const rows = reads.providers.get(provider.id)
  if (!rows || reads.signInDisabled.has(provider.id)) return []
  const activeGroupIds = new Set(rows.groups.filter((group) => group.status === "active" && (!group.profile || reads.profilesEnabled)).map((group) => group.id))
  const activeSetIds = new Set(rows.sets.filter((set) => set.status === "active").map((set) => set.id))
  const activeAccess = rows.access.filter((grant) => activeGroupIds.has(grant.model_group_id) && activeSetIds.has(grant.credential_set_id))
  return effectiveGatewayGrants(activeAccess, memberId, reads.teamIds)
}

export function gatewaySummary(provider: GatewayProvider, memberId: GatewayMemberId, baseUrl: string, manage: true, options?: GatewaySummaryOptions, reads?: GatewaySummaryReads): Promise<GatewayProviderDetails>
export function gatewaySummary(provider: GatewayProvider, memberId: GatewayMemberId, baseUrl: string, manage: boolean, options?: GatewaySummaryOptions, reads?: GatewaySummaryReads): Promise<GatewayProviderSummary>
export async function gatewaySummary(provider: GatewayProvider, memberId: GatewayMemberId, baseUrl: string, manage: boolean, options: GatewaySummaryOptions = {}, reads?: GatewaySummaryReads): Promise<GatewayProviderDetails | GatewayProviderSummary> {
  const identities = manage && options.managerDetails === true
  const summaryReads = reads ?? await readGatewaySummaries({ identities, manage, memberId, organizationId: provider.organization_id, providers: [provider], primary: options.primary })
  const rows = summaryReads.providers.get(provider.id)
  if (!rows || summaryReads.memberId !== memberId || summaryReads.manage !== manage || summaryReads.identities !== identities) throw new Error("gateway_summary_reads_mismatch")
  const { access, catalogModels, credentials, groups, links, liteLlmIssuedKeys, sets, trueFoundryUsers } = rows
  const credentialRows = credentials.map(({ credential }) => credential)
  const catalogModelsById = new Map(catalogModels.map((model) => [model.id, model]))
  const models = catalogModels.filter((model) => (!provider.model_ids.length || provider.model_ids.includes(model.model_id))
      && !gatewayModelConfigurationError(provider.provider_config, [model.model_config]))
  const groupsById = new Map(groups.map((group) => [group.id, group]))
  const activeGroupIds = new Set(groups.filter((group) => group.status === "active" && (!group.profile || summaryReads.profilesEnabled)).map((group) => group.id))
  const activeSetIds = new Set(sets.filter((set) => set.status === "active").map((set) => set.id))
  const linkedModelIds = new Map<string, Set<string>>()
  for (const link of links) {
    const ids = linkedModelIds.get(link.model_group_id) ?? new Set<string>()
    ids.add(link.gateway_provider_model_id)
    linkedModelIds.set(link.model_group_id, ids)
  }
  const modelsByGroupId = new Map(groups.map((group) => [group.id, models.filter((model) => {
    if (!linkedModelIds.get(group.id)?.has(model.id)) return false
    if (!group.profile) return true
    return model.model_id === group.profile.model && !gatewayModelProfileError(provider.provider_id, group.profile, model.model_config)
  })]))
  const activeAccess = access.filter((grant) => activeGroupIds.has(grant.model_group_id) && activeSetIds.has(grant.credential_set_id))
  const grants = provider.status === "active" && !summaryReads.signInDisabled.has(provider.id) ? effectiveGatewayGrants(activeAccess, memberId, summaryReads.teamIds) : []
  const creators = summaryReads.creators
  const vertexAiScope = await providerVertexAiScope(provider)
  const setSummaries: GatewayCredentialSet[] = sets.map((set) => {
    const creator = creators.find((member) => member.id === set.created_by_org_membership_id)
    const { configured, credentialStatus } = evaluateGatewayCredentialSetStatus(provider, set, memberId, credentialRows, vertexAiScope)
    const owner = set.credential_mode === "member" ? memberId : null
    const problem = summaryReads.credentialHealth && credentialRows.find(row =>
      row.credential_set_id === set.id && row.status === "active" && row.organization_id === provider.organization_id
      && row.subject === (owner ?? "org") && row.org_membership_id === owner)?.health_problem
    const awsSso = readAwsSsoSettings(set.aws_sso)
    return { id: set.id, name: set.name, credentialMode: set.credential_mode, status: set.status, configured,
      ...(problem ? { problem } : {}),
      ...(manage ? { createdAt: set.created_at.toISOString() } : {}),
      ...(identities ? { createdBy: set.created_by_org_membership_id ? { id: set.created_by_org_membership_id, name: creator?.name ?? null, email: creator?.email ?? null } : null } : {}),
      credentialStatus,
      oauthClientId: identities ? set.oauth_client_id : null, hasOauthClientSecret: Boolean(set.oauth_client_secret),
      ...(identities && set.oauth_tenant_id ? { oauthTenantId: set.oauth_tenant_id } : {}), ...(identities && awsSso ? { awsSso } : {}) }
  })
  const liteLlmSettings = isLiteLlmProviderId(provider.provider_id) ? readLiteLlmSettings(provider.settings) : null
  const issued = isTrueFoundryProviderId(provider.provider_id) || liteLlmSettings?.mode === "member" && liteLlmSettings.keySource === "issued"
  const issuedReady = issued
    && credentials.some(({ credential }) => credential.org_membership_id === memberId && credential.status === "active")
  const authorizationRequests = setSummaries.filter((set) => !issuedReady && set.credentialMode === "member" && set.credentialStatus === "member_auth_required" && grants.some((grant) => grant.credential_set_id === set.id))
    .map((set) => {
      const models: GatewayUsableModel[] = []
      return { credentialSetId: set.id, name: set.name, authUrl: `${baseUrl}/v1/inference-providers/${provider.id}/oauth/start?credentialSetId=${encodeURIComponent(set.id)}`, models }
    })
  const usableModels: GatewayUsableModel[] = []
  const setSummariesById = new Map(setSummaries.map((set) => [set.id, set]))
  let modelAssignmentsComplete = true
  for (const grant of grants) {
    const group = groupsById.get(grant.model_group_id)
    const set = setSummariesById.get(grant.credential_set_id)
    if (!group || !set) { modelAssignmentsComplete = false; continue }
    const targetModels = set.credentialStatus === "ready" ? usableModels : authorizationRequests.find((request) => request.credentialSetId === set.id)?.models
    const groupModels = modelsByGroupId.get(group.id) ?? []
    if (group.profile && groupModels.length !== 1) { modelAssignmentsComplete = false; continue }
    if (!gatewayGroupAssignmentsComplete({
      linkedModelIds: linkedModelIds.get(group.id) ?? [],
      catalogModelsById,
      allowedModelIds: provider.model_ids,
      representedModelIds: new Set(groupModels.map((model) => model.id)),
      hasTarget: targetModels !== undefined,
    })) modelAssignmentsComplete = false
    if (!targetModels) continue
    for (const model of groupModels) {
      const id = createGatewayModelAlias({ modelGroupId: group.id, credentialSetId: grant.credential_set_id, gatewayProviderModelId: model.id })
      const name = group.profile ? group.name : model.name
      const config = isTrueFoundryProviderId(provider.provider_id) ? publicTrueFoundryModelConfig(model.model_config) : gatewayModelProfileConfig(model.model_config, group.profile)
      targetModels.push({ id, name, ...(group.profile ? { modelProfile: true } : {}),
        ...(set.problem ? { problem: set.problem, credentialOwner: issued ? "org" : set.credentialMode } : {}),
        config: buildGatewayModelConfig({ id, name, config }), upstreamModelId: model.model_id, modelGroupId: group.id, modelGroupName: group.name, credentialSetId: set.id, credentialSetName: set.name })
    }
  }
  for (const request of authorizationRequests) request.models.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  const migration = provider.settings.migration
  usableModels.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  const pinnedModelIds = provider.pinned_model_ids ?? []
  const summary: GatewayProviderSummary = {
    modelIds: provider.model_ids,
    pinnedModelIds: manage ? pinnedModelIds : publicGatewayPinnedModelIds(pinnedModelIds, usableModels.filter((model) => !model.modelProfile)),
    id: provider.id, providerId: provider.provider_id, name: provider.name, source: "openwork_gateway", credentialMode: sets.length > 0 && sets.every((set) => set.credential_mode === "member") ? "member" : "org", status: provider.status, createdAt: provider.created_at.toISOString(), updatedAt: provider.updated_at.toISOString(),
    providerConfig: buildGatewayProviderConfig(provider, env.gatewayPublicBaseUrl), models: usableModels, authorizationRequests, modelAssignmentsComplete,
    credentialStatus: usableModels.length ? "ready" : authorizationRequests.length ? "member_auth_required" : "org_credential_missing", authUrl: authorizationRequests[0]?.authUrl ?? null,
  }
  if (typeof migration === "object" && migration !== null && "llmProviderId" in migration && typeof migration.llmProviderId === "string"
    && /^lpr_[0-7][0-9a-hjkmnp-tv-z]{25}$/.test(migration.llmProviderId) && "runtimeEnvNames" in migration && Array.isArray(migration.runtimeEnvNames)
    && migration.runtimeEnvNames.every((name): name is string => typeof name === "string" && /^LPR_[A-Z0-9]{5}_[A-Z0-9_]+$/.test(name))) {
    summary.migration = { llmProviderId: migration.llmProviderId, runtimeEnvNames: migration.runtimeEnvNames }
  }
  if (!manage) return summary
  const modelGroups: GatewayModelGroup[] = groups.map((group) => ({ id: group.id, name: group.name, description: group.description, status: group.status,
    ...(group.profile ? { profile: group.profile } : {}),
    modelIds: (modelsByGroupId.get(group.id) ?? []).map((model) => model.model_id) }))
  const status = await liteLlmStatus(provider, options.primary, {
    setIds: sets.map((set) => set.id),
    credentials: credentialRows.map((credential) => ({
      credentialSetId: credential.credential_set_id,
      subject: credential.subject,
      status: credential.status,
      memberId: credential.org_membership_id,
    })),
    issuedRows: liteLlmIssuedKeys,
    people: identities ? summaryReads.statusPeople : [],
  })
  const litellm = status && !identities ? withoutLiteLlmUpstreamConfiguration(status) : status
  const tfStatus = await trueFoundryStatus(provider, options.primary, {
    hasAdminKey: credentialRows.some((credential) =>
      credential.subject === TRUEFOUNDRY_ADMIN_CREDENTIAL_SUBJECT
      && credential.org_membership_id === null
      && credential.status === "active"),
    userRows: trueFoundryUsers,
    activeOpenWorkLimits: { provider: summaryReads.trueFoundryLimitScopes.has(provider.id), organization: summaryReads.trueFoundryLimitScopes.has(null) },
    people: identities ? summaryReads.statusPeople : [],
  })
  const truefoundry = tfStatus && !identities ? { ...tfStatus, controlPlaneUrl: null, gatewayBaseUrl: null, attention: [] } : tfStatus
  const settings = publicProviderSettings(provider.settings)
  if (!identities) delete settings.upstreamBaseUrl
  const orgSetIds = new Set(sets.filter((set) => set.credential_mode === "org" && set.status === "active").map((set) => set.id))
  const custom = identities ? customProviderStatus(provider, credentials.some(({ credential }) => orgSetIds.has(credential.credential_set_id)
    && credential.subject === "org" && credential.org_membership_id === null && credential.status === "active")) : undefined
  return { ...summary, ...(litellm ? { litellm } : {}), ...(truefoundry ? { truefoundry } : {}), ...(custom ? { custom } : {}), settings, modelGroups, credentialSets: setSummaries,
    accessGrants: access.map((grant) => gatewayGrantSummary(grant, Boolean(groupsById.get(grant.model_group_id)?.profile))), oauthCallbackUrl: `${baseUrl}/v1/inference-providers/oauth/callback`,
    ...(identities
      ? { credentials: credentials.map(({ credential, memberName, memberEmail }) => ({ id: credential.id, credentialSetId: credential.credential_set_id, subject: credential.subject, orgMembershipId: credential.org_membership_id, memberName, memberEmail, kind: credential.kind, status: credential.status, expiresAt: credential.expires_at?.toISOString() ?? null, ...savedRoleExternalId(credential) })) }
      : { credentialCounts: {
        total: credentials.length,
        active: credentials.filter(({ credential }) => credential.status === "active").length,
        revoked: credentials.filter(({ credential }) => credential.status === "revoked").length,
        refreshFailed: credentials.filter(({ credential }) => credential.status === "refresh_failed").length,
      } }) }
}
