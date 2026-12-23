import { createHash, timingSafeEqual } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { and, eq, inArray, isNull } from "@openwork-ee/den-db/drizzle"
import { lockUsageOrganization } from "@openwork-ee/den-db/gateway-usage-limits"
import { AuthUserTable, GatewayCredentialSetTable, GatewayModelGroupModelTable, GatewayModelGroupTable, GatewayProviderAccessTable, GatewayProviderCredentialTable, GatewayProviderModelTable, GatewayProviderOauthStateTable, GatewayProviderTable, MemberTable, TeamTable } from "@openwork-ee/den-db/schema"
import { LITELLM_PROVIDER_ID, gatewayAudienceKey, isLiteLlmProviderId, isTrueFoundryProviderId } from "@openwork-ee/gateway-catalog"
import { oidcUrlAllowed } from "@openwork-ee/gateway-upstreams"
import { createDenTypeId, denTypeIdPrefixes, normalizeDenTypeId, type DenTypeId, type DenTypeIdName } from "@openwork-ee/utils/typeid"
import { configRefSchema, configSecretSchema, type ConfigApplyStep, type ConfigFieldChange, type ConfigSpec } from "@openwork/types/den/config-blobs"
import { GATEWAY_PROVIDER_CREDENTIAL_KINDS, GATEWAY_PROVIDER_CREDENTIAL_MODES, GATEWAY_PROVIDER_STATUSES, gatewayAwsSsoSettingsSchema, gatewayModelProfileError, gatewayModelProfileSchema, type GatewayAccessGrantWrite, type GatewayCredentialSetPatch, type GatewayModelGroupPatch } from "@openwork/types/den/gateway"
import { microsoftApiScopeError, microsoftTenantIdSchema, oidcApiScopeError, oidcIssuerSchema } from "@openwork/types/den/inference"
import { GATEWAY_CUSTOM_PROVIDER_ID, gatewayCustomModelSchema, gatewayCustomDiscoverySourceSchema, isGatewayCustomProviderId, type GatewayCustomProviderSettings } from "@openwork/types/den/gateway-custom-providers"
import { z } from "zod"
import { recheckAuditEntitlement } from "../../audit/capture.js"
import { loadProviderAudit, providerAuditMutation, providerRequestAuditContext, recordProviderAttempt } from "../../audit/provider.js"
import { env } from "../../env.js"
import { organizationFeatureEnabled } from "../../features.js"
import { gatewayManagementUnavailable } from "../../gateway-deployment.js"
import { customCatalogUrl } from "../../llm/custom-provider-discovery.js"
import { checkCustomBaseUrl, customCatalogProvider, customProviderConfig, readCustomProviderSettings, sameCustomOrigin } from "../../llm/gateway-custom-provider.js"
import { GatewayWriteError, gatewayCatalog, modelIdKey, resolveGatewayCatalog, trustedProviderCatalog, validateGatewaySettings, writeGatewayGrant, writeGatewayGroup, writeGatewayModels, writeGatewaySet, type GatewayProvider, type GatewayTx } from "../../llm/gateway-matrix.js"
import { gatewayProviderSettingsSchema, patchGatewayProvider, removeGatewayAccessGrant, removeGatewayCredentialSet, removeGatewayModelGroup, removeGatewayProvider } from "../../llm/gateway-provider-writes.js"
import { buildProviderConfigSnapshot, gatewayModelConfigurationError, publicProviderSettings } from "../../llm/inference-provider-config.js"
import { oidcIssuerSetupError } from "../../llm/inference-provider-oidc-oauth.js"
import { revokeUpstreamCredentials } from "../../llm/inference-provider-lifecycle.js"
import { liteLlmStaticModels } from "../../llm/litellm.js"
import { liteLlmCatalogProvider, readLiteLlmSettings } from "../../llm/litellm-settings.js"
import { LITELLM_ENTRA_SET_NAME, createLiteLlmEntraProvider, emptyEntraSettings, updateLiteLlmEntraProvider, LITELLM_OIDC_SET_NAME, createLiteLlmOidcProvider, emptyOidcSettings, updateLiteLlmOidcProvider } from "../../llm/litellm-sync.js"
import { getModelsDevCatalogProviders } from "../../llm/models-dev.js"
import type { ModelsDevProvider } from "../../llm/models-dev.js"
import { resolvePermissionsForMember } from "../../permissions/resolve.js"
import { defineConfigArea, type ConfigApplyOp, type ConfigApplyResult, type ConfigAreaContext, type ConfigItem, type ResolvedConfigItem } from "../area.js"
import { ConfigApplyError, ConfigStepLog, applyWithSteps, configItemError, loadMemberEmails, opTouched, secretEffects, touches } from "./route-support.js"

const AREA = "ai-gateway.providers" as const
const MANAGE = "gateway_providers.manage" as const

const idSchema = z.string().min(1).max(100)
const nameSchema = z.string().trim().min(1).max(255)
const modelIdSchema = z.string().trim().min(1).max(255)
const statusSchema = z.enum(GATEWAY_PROVIDER_STATUSES)

const resolvedRefSchema = configRefSchema.extend({ id: z.string().min(1) }).strict()
const resolvedSecretSchema = z.discriminatedUnion("decision", [
  z.object({ $secret: z.string(), decision: z.literal("keep") }).strict(),
  z.object({ $secret: z.string(), decision: z.literal("value"), value: z.string() }).strict(),
  z.object({ $secret: z.string(), decision: z.literal("unset") }).strict(),
])

function providerSpecSchema<Ref extends z.ZodType, Secret extends z.ZodType>(ref: Ref, secret: Secret) {
  const target = { id: idSchema, credentialSet: idSchema, modelGroup: idSchema.optional(), modelProfile: idSchema.optional() }
  const access = z.discriminatedUnion("audience", [
    z.object({ ...target, audience: z.literal("organization") }).strict(),
    z.object({ ...target, audience: z.literal("team"), team: ref }).strict(),
    z.object({ ...target, audience: z.literal("member"), member: ref }).strict(),
  ])
  return z.object({
    providerId: nameSchema,
    status: statusSchema,
    settings: gatewayProviderSettingsSchema,
    custom: z.object({ models: z.array(gatewayCustomModelSchema).min(1).max(500), discoverySource: gatewayCustomDiscoverySourceSchema.nullish() }).strict().optional(),
    litellm: z.object({ mode: z.enum(["org", "member"]), keySource: z.enum(["personal", "issued", "entra", "oidc"]).nullable(), issueStrategy: z.enum(["per_team", "mirror"]).nullable(), mirrorFallback: z.enum(["per_team", "error"]).nullable(), entraScope: z.string().min(1).max(512).optional(), oidcIssuer: z.string().min(1).max(2048).optional(), oidcScope: z.string().min(1).max(1024).optional() }).strict().optional(),
    modelIds: z.array(modelIdSchema).max(500),
    pinnedModelIds: z.array(modelIdSchema).max(500),
    models: z.array(z.object({ id: idSchema, modelId: modelIdSchema, name: z.string().max(255) }).strict()).max(5000),
    modelGroups: z.array(z.object({ id: idSchema, name: nameSchema, description: z.string().max(10000).nullable(), status: statusSchema, models: z.array(modelIdSchema).max(500) }).strict()).max(500),
    modelProfiles: z.array(gatewayModelProfileSchema.extend({ id: idSchema, name: nameSchema, status: statusSchema, description: z.string().max(10000).nullable().optional() })).max(500).optional(),
    credentialSets: z.array(z.object({
      id: idSchema,
      name: nameSchema,
      credentialMode: z.enum(GATEWAY_PROVIDER_CREDENTIAL_MODES),
      status: statusSchema,
      credentialKind: z.enum(GATEWAY_PROVIDER_CREDENTIAL_KINDS).nullable(),
      credential: secret.optional(),
      oauthClientId: z.string().max(255).nullable(),
      oauthClientSecret: secret,
      oauthTenantId: z.string().max(64).nullable(),
      awsSso: gatewayAwsSsoSettingsSchema.nullable(),
    }).strict()).max(500),
    access: z.array(access).max(5000),
  }).strict().superRefine((spec, ctx) => {
    const profiles = spec.modelProfiles ?? []
    const profilesById = new Map(profiles.map((profile) => [profile.id, profile]))
    const setsById = new Map(spec.credentialSets.map((set) => [set.id, set]))
    const ids = new Set(spec.modelGroups.map((group) => group.id))
    const names = new Set(spec.modelGroups.map((group) => group.name.toLowerCase()))
    for (const [index, profile] of profiles.entries()) {
      const error = gatewayModelProfileError(spec.providerId, profile)
      if (error || ids.has(profile.id) || names.has(profile.name.toLowerCase()) || (spec.modelIds.length && !spec.modelIds.includes(profile.model))) {
        ctx.addIssue({ code: "custom", path: ["modelProfiles", index], message: error ?? "Choose a unique profile id and name and a configured base model." })
      }
      ids.add(profile.id)
      names.add(profile.name.toLowerCase())
    }
    for (const [index, grant] of spec.access.entries()) {
      const profile = grant.modelProfile && profilesById.get(grant.modelProfile)
      const set = setsById.get(grant.credentialSet)
      const validTarget = grant.modelProfile
        ? profile && set && !grant.modelGroup && (!profile.options.access_programs || (grant.audience === "member" && set.credentialMode === "org"))
        : grant.modelGroup && ids.has(grant.modelGroup) && !profilesById.has(grant.modelGroup)
      if (!validTarget) {
        ctx.addIssue({ code: "custom", path: ["access", index], message: "Reference a credential set and exactly one model group or profile. Restricted profiles require a member grant and an organization credential set." })
      }
    }
  })
}

const exportSpecSchema = providerSpecSchema(configRefSchema, configSecretSchema)
const resolvedSpecSchema = providerSpecSchema(resolvedRefSchema, resolvedSecretSchema)
type ExportSpec = z.infer<typeof exportSpecSchema>
type ResolvedSpec = z.infer<typeof resolvedSpecSchema>
type ResolvedSet = ResolvedSpec["credentialSets"][number]
type ResolvedSecret = z.infer<typeof resolvedSecretSchema>

function secretPath(providerId: string, setId: string, field: "credential" | "oauthClientSecret") {
  return `${AREA}/${providerId}/credentialSets[${setId}].${field}`
}

function exportSettings(settings: Record<string, unknown>): ExportSpec["settings"] {
  const strings = Object.fromEntries(Object.entries(publicProviderSettings(settings)).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
  const parsed = gatewayProviderSettingsSchema.safeParse(strings)
  return parsed.success ? parsed.data : {}
}

async function exportItems(ctx: ConfigAreaContext): Promise<ConfigItem[]> {
  return readProviders(ctx, null)
}

async function readProviders(ctx: ConfigAreaContext, ids: readonly string[] | null): Promise<ConfigItem[]> {
  const database = ctx.db
  const organizationId = normalizeDenTypeId("organization", ctx.organizationId)
  const wanted = ids?.flatMap((id) => typedId("inferenceProvider", id) ?? []) ?? null
  if (wanted && wanted.length === 0) return []
  const providers = await database.select().from(GatewayProviderTable).where(and(eq(GatewayProviderTable.organization_id, organizationId), wanted ? inArray(GatewayProviderTable.id, wanted) : undefined))
  if (!providers.length) return []
  const providerIds = providers.map((provider) => provider.id)
  const [models, groups, sets, credentials, grants] = await Promise.all([
    database.select().from(GatewayProviderModelTable).where(inArray(GatewayProviderModelTable.gateway_provider_id, providerIds)),
    database.select().from(GatewayModelGroupTable).where(inArray(GatewayModelGroupTable.gateway_provider_id, providerIds)),
    database.select().from(GatewayCredentialSetTable).where(inArray(GatewayCredentialSetTable.gateway_provider_id, providerIds)),
    database.select({ setId: GatewayProviderCredentialTable.credential_set_id, kind: GatewayProviderCredentialTable.kind, status: GatewayProviderCredentialTable.status })
      .from(GatewayProviderCredentialTable)
      .where(and(inArray(GatewayProviderCredentialTable.gateway_provider_id, providerIds), eq(GatewayProviderCredentialTable.organization_id, organizationId), eq(GatewayProviderCredentialTable.subject, "org"), isNull(GatewayProviderCredentialTable.org_membership_id))),
    database.select().from(GatewayProviderAccessTable).where(inArray(GatewayProviderAccessTable.gateway_provider_id, providerIds)),
  ])
  const links = groups.length ? await database.select().from(GatewayModelGroupModelTable).where(inArray(GatewayModelGroupModelTable.model_group_id, groups.map((group) => group.id))) : []
  const teamIds = [...new Set(grants.flatMap((grant) => grant.team_id ? [grant.team_id] : []))]
  const memberIds = [...new Set(grants.flatMap((grant) => grant.org_membership_id ? [grant.org_membership_id] : []))]
  const teams = teamIds.length ? await database.select({ id: TeamTable.id, name: TeamTable.name }).from(TeamTable).where(inArray(TeamTable.id, teamIds)) : []
  const people = memberIds.length ? await database.select({ id: MemberTable.id, name: AuthUserTable.name }).from(MemberTable).innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId)).where(inArray(MemberTable.id, memberIds)) : []
  const emails = await loadMemberEmails(database, organizationId, memberIds)
  const modelById = new Map(models.map((model) => [model.id, model]))

  return providers.map((provider): ConfigItem => {
    const ownGroups = groups.filter((group) => group.gateway_provider_id === provider.id)
    const modelProfiles = ownGroups.flatMap((group) => group.profile ? [{
      id: group.id, name: group.name, status: group.status, ...group.profile, ...(group.description !== null ? { description: group.description } : {}),
    }] : [])
    const profileIds = new Set(modelProfiles.map((profile) => profile.id))
    const ownModels = models.filter((model) => model.gateway_provider_id === provider.id)
    const ownSets = sets.filter((set) => set.gateway_provider_id === provider.id)
    const custom = isGatewayCustomProviderId(provider.provider_id) ? readCustomProviderSettings(provider.settings) : null
    const litellm = isLiteLlmProviderId(provider.provider_id) ? readLiteLlmSettings(provider.settings) : null
    const spec: ExportSpec = {
      providerId: provider.provider_id,
      status: provider.status,
      settings: exportSettings(provider.settings),
      ...(custom ? { custom: { models: custom.catalog, ...(custom.discoverySource ? { discoverySource: custom.discoverySource } : {}) } } : {}),
      ...(litellm ? { litellm: { mode: litellm.mode, keySource: litellm.mode === "member" ? litellm.keySource : null, issueStrategy: litellm.mode === "member" && litellm.keySource === "issued" ? litellm.issueStrategy : null, mirrorFallback: litellm.mode === "member" && litellm.keySource === "issued" ? litellm.mirrorFallback : null, ...(litellm.mode === "member" && litellm.keySource === "entra" ? { entraScope: litellm.entraScope } : {}), ...(litellm.mode === "member" && litellm.keySource === "oidc" && litellm.oidcIssuer && litellm.oidcScope ? { oidcIssuer: litellm.oidcIssuer, oidcScope: litellm.oidcScope } : {}) } } : {}),
      modelIds: [...provider.model_ids],
      pinnedModelIds: [...(provider.pinned_model_ids ?? [])],
      models: ownModels.map((model) => ({ id: model.id, modelId: model.model_id, name: model.name })),
      ...(modelProfiles.length ? { modelProfiles } : {}),
      modelGroups: ownGroups.filter((group) => !group.profile).map((group) => ({
        id: group.id, name: group.name, description: group.description, status: group.status,
        models: links.filter((link) => link.model_group_id === group.id).flatMap((link) => modelById.get(link.gateway_provider_model_id)?.model_id ?? []),
      })),
      credentialSets: ownSets.map((set) => {
        const credential = credentials.find((row) => row.setId === set.id)
        return {
          id: set.id, name: set.name, credentialMode: set.credential_mode, status: set.status,
          credentialKind: set.credential_mode === "org" ? credential?.kind ?? null : null,
          ...(set.credential_mode === "org" ? { credential: { $secret: secretPath(provider.id, set.id, "credential"), set: credential?.status === "active" } } : {}),
          oauthClientId: set.oauth_client_id,
          oauthClientSecret: { $secret: secretPath(provider.id, set.id, "oauthClientSecret"), set: Boolean(set.oauth_client_secret) },
          oauthTenantId: set.oauth_tenant_id,
          awsSso: set.aws_sso ?? null,
        }
      }),
      access: grants.filter((grant) => grant.gateway_provider_id === provider.id).flatMap((grant): ExportSpec["access"] => {
        const target = profileIds.has(grant.model_group_id) ? { modelProfile: grant.model_group_id } : { modelGroup: grant.model_group_id }
        const base = { id: grant.id, ...target, credentialSet: grant.credential_set_id }
        if (grant.org_membership_id) {
          const email = emails.get(grant.org_membership_id)
          const name = people.find((entry) => entry.id === grant.org_membership_id)?.name
          return email ? [{ ...base, audience: "member", member: { $ref: `people/${email}`, ...(name ? { name } : {}) } }] : []
        }
        if (grant.team_id) {
          const team = teams.find((entry) => entry.id === grant.team_id)
          return [{ ...base, audience: "team", team: { $ref: `members.teams/${grant.team_id}`, ...(team ? { name: team.name } : {}) } }]
        }
        return [{ ...base, audience: "organization" }]
      }),
    }
    return { id: provider.id, key: null, name: provider.name, spec }
  })
}

function specRecord(item: ConfigItem): Record<string, unknown> {
  return item.spec
}
function specString(item: ConfigItem, key: string): string | null {
  const value = specRecord(item)[key]
  return typeof value === "string" ? value : null
}
function specBaseUrl(item: ConfigItem): string | null {
  const settings = specRecord(item).settings
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) return null
  const value: unknown = Reflect.get(settings, "upstreamBaseUrl")
  return typeof value === "string" ? value.trim().replace(/\/+$/, "").toLowerCase() : null
}
function specModelIds(item: ConfigItem): Set<string> {
  const models = specRecord(item).models
  const ids = new Set<string>()
  if (Array.isArray(models)) for (const model of models) {
    const value: unknown = typeof model === "object" && model !== null ? Reflect.get(model, "modelId") : null
    if (typeof value === "string") ids.add(modelIdKey(value))
  }
  return ids
}
function nameTokens(name: string): Set<string> {
  return new Set(name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean))
}
function jaccard<T>(a: Set<T>, b: Set<T>): number {
  if (!a.size && !b.size) return 0
  let shared = 0
  for (const value of a) if (b.has(value)) shared += 1
  return shared / (a.size + b.size - shared)
}

function similarity(blob: ConfigItem, target: ConfigItem): { score: number; reasons: string[] } {
  const reasons: string[] = []
  let score = 0
  const provider = specString(blob, "providerId")
  if (provider && provider === specString(target, "providerId")) {
    score += 0.4
    reasons.push(`same provider (${provider})`)
    const blobUrl = specBaseUrl(blob)
    if (blobUrl === specBaseUrl(target)) {
      score += 0.2
      reasons.push(blobUrl ? "same upstream address" : "both use the provider's default address")
    }
    const blobModels = specModelIds(blob)
    const targetModels = specModelIds(target)
    if (blobModels.size || targetModels.size) {
      const overlap = jaccard(blobModels, targetModels)
      score += 0.25 * overlap
      const shared = [...blobModels].filter((id) => targetModels.has(id)).length
      if (shared) reasons.push(`${shared}/${Math.max(blobModels.size, targetModels.size)} models equal`)
    }
  }
  const names = jaccard(nameTokens(blob.name), nameTokens(target.name))
  score += (provider && provider === specString(target, "providerId") ? 0.15 : 0.2) * names
  if (blob.name.trim().toLowerCase() === target.name.trim().toLowerCase()) reasons.push("same name")
  return { score: Math.min(1, Math.round(score * 1000) / 1000), reasons }
}

type Actor = { organizationId: DenTypeId<"organization">; memberId: DenTypeId<"member">; userId: string }

function actorOf(ctx: ConfigAreaContext): Actor {
  return { organizationId: normalizeDenTypeId("organization", ctx.organizationId), memberId: normalizeDenTypeId("member", ctx.actor.memberId), userId: ctx.actor.userId }
}

function failure(message: string, field?: string): Error {
  return new ConfigApplyError("invalid_spec", `${AREA}: ${message}`, 400, field)
}

function typedId<TName extends DenTypeIdName>(name: TName, value: string | undefined): DenTypeId<TName> | null {
  if (!value) return null
  try { return normalizeDenTypeId(name, value) } catch { return null }
}

async function providerWrite<T>(ctx: ConfigAreaContext, providerId: DenTypeId<"inferenceProvider">, step: "create" | "update" | "delete", mutate: (tx: GatewayTx) => Promise<T>, options: { lockOrganization?: boolean } = {}): Promise<T> {
  const actor = actorOf(ctx)
  const enabled = "auditCaptureEnabled" in env && env.auditCaptureEnabled === true
  const capture = enabled
    ? await loadProviderAudit(ctx.db, true, providerRequestAuditContext({ organizationId: actor.organizationId, memberId: actor.memberId, userId: actor.userId, providerId, workflowStep: step, headers: new Headers() }), step)
    : null
  try {
    return await ctx.db.transaction(async (tx) => {
      if (capture) await recheckAuditEntitlement(tx, actor.organizationId)
      if (options.lockOrganization) await lockUsageOrganization(tx, actor.organizationId)
      const [member] = await tx.select({ id: MemberTable.id, userId: MemberTable.userId }).from(MemberTable)
        .where(and(eq(MemberTable.id, actor.memberId), eq(MemberTable.organizationId, actor.organizationId), isNull(MemberTable.removedAt))).for("update")
      if (!member?.userId) throw new GatewayWriteError(403, "forbidden")
      const permissions = await resolvePermissionsForMember({ organizationId: actor.organizationId, memberId: actor.memberId, database: tx })
      if (!permissions.has(MANAGE)) throw new GatewayWriteError(403, "forbidden", "Manage Gateway providers is required to apply AI provider changes.")
      return providerAuditMutation(tx, capture, () => mutate(tx))
    })
  } catch (error) {
    await recordProviderAttempt(ctx.db, capture, error instanceof GatewayWriteError ? error.status : 500)
    throw error
  }
}

async function lockProvider(tx: GatewayTx, actor: Actor, id: DenTypeId<"inferenceProvider">): Promise<GatewayProvider> {
  const [provider] = await tx.select().from(GatewayProviderTable).where(and(eq(GatewayProviderTable.id, id), eq(GatewayProviderTable.organization_id, actor.organizationId))).for("update")
  if (!provider) throw new GatewayWriteError(404, "inference_provider_not_found")
  return provider
}

async function freeIds(tx: GatewayTx, wanted: { models: string[]; groups: string[]; sets: string[]; grants: string[] }) {
  const models = wanted.models.flatMap((id) => typedId("inferenceProviderModel", id) ?? [])
  const groups = wanted.groups.flatMap((id) => typedId("gatewayModelGroup", id) ?? [])
  const sets = wanted.sets.flatMap((id) => typedId("gatewayCredentialSet", id) ?? [])
  const grants = wanted.grants.flatMap((id) => typedId("inferenceProviderAccess", id) ?? [])
  const takenModels = models.length ? await tx.select({ id: GatewayProviderModelTable.id }).from(GatewayProviderModelTable).where(inArray(GatewayProviderModelTable.id, models)) : []
  const takenGroups = groups.length ? await tx.select({ id: GatewayModelGroupTable.id }).from(GatewayModelGroupTable).where(inArray(GatewayModelGroupTable.id, groups)) : []
  const takenSets = sets.length ? await tx.select({ id: GatewayCredentialSetTable.id }).from(GatewayCredentialSetTable).where(inArray(GatewayCredentialSetTable.id, sets)) : []
  const takenGrants = grants.length ? await tx.select({ id: GatewayProviderAccessTable.id }).from(GatewayProviderAccessTable).where(inArray(GatewayProviderAccessTable.id, grants)) : []
  const free = <T extends string>(ids: T[], taken: Array<{ id: T }>) => new Set(ids.filter((id) => !taken.some((row) => row.id === id)))
  return { models: free(models, takenModels), groups: free(groups, takenGroups), sets: free(sets, takenSets), grants: free(grants, takenGrants) }
}

async function modelCreateIds(tx: GatewayTx, spec: ResolvedSpec) {
  const free = await freeIds(tx, { models: spec.models.map((model) => model.id), groups: [], sets: [], grants: [] })
  const ids = new Map<string, DenTypeId<"inferenceProviderModel">>()
  for (const model of spec.models) {
    const id = typedId("inferenceProviderModel", model.id)
    if (id && free.models.has(id)) ids.set(modelIdKey(model.modelId), id)
  }
  return ids
}

async function configuredModels(tx: GatewayTx, provider: GatewayProvider) {
  const rows = await tx.select().from(GatewayProviderModelTable).where(eq(GatewayProviderModelTable.gateway_provider_id, provider.id))
  return rows.filter((row) => (!provider.model_ids.length || provider.model_ids.includes(row.model_id)) && !gatewayModelConfigurationError(provider.provider_config, [row.model_config]))
}

async function writePins(tx: GatewayTx, provider: GatewayProvider, pins: string[], warnings: string[]): Promise<boolean> {
  const configured = await configuredModels(tx, provider)
  const kept = [...new Set(pins)].filter((id) => configured.some((model) => model.model_id === id))
  if (kept.length !== pins.length) warnings.push(`${provider.name}: ${pins.length - kept.length} pinned model(s) are not configured on this server and were not pinned.`)
  if (isDeepStrictEqual(kept, provider.pinned_model_ids ?? [])) return false
  await tx.update(GatewayProviderTable).set({ pinned_model_ids: kept }).where(eq(GatewayProviderTable.id, provider.id))
  return true
}

function credentialInput(set: ResolvedSet, existing: boolean, warnings: string[]): Pick<GatewayCredentialSetPatch, "credential" | "oauthClientSecret"> & { awaitKey: boolean } {
  const secret: ResolvedSecret | undefined = set.credential
  let credential: GatewayCredentialSetPatch["credential"]
  let awaitKey = false
  if (set.credentialMode === "org") {
    if (secret?.decision === "value") credential = { kind: set.credentialKind ?? "api_key", secret: secret.value }
    else if (!existing) awaitKey = true
    else if (secret?.decision === "unset") warnings.push(`Credential set "${set.name}": its stored key was kept; enter a new key in AI Gateway to replace it.`)
  }
  const client = set.oauthClientSecret
  const oauthClientSecret = client.decision === "value" ? client.value : client.decision === "unset" ? "" : undefined
  return { credential, oauthClientSecret, awaitKey }
}

type MatrixScope = { groups: boolean; sets: boolean; access: boolean; touched: ConfigFieldChange[] | null }

type TxSteps = { done: ConfigApplyStep[]; current: ConfigApplyStep | null }

async function txStep<T>(steps: TxSteps, step: ConfigApplyStep, write: () => Promise<T>): Promise<T> {
  steps.current = step
  const result = await write()
  steps.done.push(step)
  steps.current = null
  return result
}

function elementTouched(scope: MatrixScope, array: string, label: string): boolean {
  return scope.touched === null || touches(scope.touched, `${array}[id=${label}]`)
}

async function applyMatrix(tx: GatewayTx, provider: GatewayProvider, source: ResolvedSpec, trusted: ModelsDevProvider | null, actor: Actor, warnings: string[], scope: MatrixScope, steps: TxSteps) {
  const revoked: Awaited<ReturnType<typeof removeGatewayCredentialSet>> = []
  if (!scope.groups && !scope.sets && !scope.access) return revoked
  const spec = {
    ...source,
    modelGroups: [
      ...source.modelGroups.map((group) => ({ ...group, profile: undefined })),
      ...(source.modelProfiles ?? []).map(({ model, options, ...entry }) => ({
        ...entry, description: entry.description ?? null, models: [model], profile: { model, options },
      })),
    ],
  }
  const existingGroups = await tx.select().from(GatewayModelGroupTable).where(eq(GatewayModelGroupTable.gateway_provider_id, provider.id))
  const existingSets = await tx.select().from(GatewayCredentialSetTable).where(eq(GatewayCredentialSetTable.gateway_provider_id, provider.id))
  const existingGrants = await tx.select().from(GatewayProviderAccessTable).where(eq(GatewayProviderAccessTable.gateway_provider_id, provider.id))
  const free = await freeIds(tx, { models: [], groups: spec.modelGroups.map((group) => group.id), sets: spec.credentialSets.map((set) => set.id), grants: spec.access.map((grant) => grant.id) })

  const groupLabels = childLabels(spec.modelGroups)
  const setLabels = childLabels(spec.credentialSets)
  const groupIds = new Map<string, { id: DenTypeId<"gatewayModelGroup">; existing: boolean; byId: boolean }>()
  const claimedGroups = new Set<string>()
  for (const group of spec.modelGroups) {
    if (groupIds.has(group.id)) throw failure(`model group id ${group.id} appears twice in "${provider.name}".`, "modelGroups")
    const byId = existingGroups.find((row) => row.id === group.id && !claimedGroups.has(row.id))
    const match = byId
      ?? existingGroups.find((row) => row.name === group.name && !claimedGroups.has(row.id) && !spec.modelGroups.some((other) => other.id === row.id))
    if (match && Boolean(match.profile) !== Boolean(group.profile)) throw failure(`"${group.name}" cannot switch between a model group and a profile. Choose a new name and id.`, "modelGroups")
    if (match) claimedGroups.add(match.id)
    const reusable = typedId("gatewayModelGroup", group.id)
    groupIds.set(group.id, match ? { id: match.id, existing: true, byId: Boolean(byId) } : { id: reusable && free.groups.has(reusable) ? reusable : createDenTypeId("gatewayModelGroup"), existing: false, byId: false })
  }
  const setIds = new Map<string, { id: DenTypeId<"gatewayCredentialSet">; existing: boolean; byId: boolean }>()
  const claimedSets = new Set<string>()
  for (const set of spec.credentialSets) {
    if (setIds.has(set.id)) throw failure(`credential set id ${set.id} appears twice in "${provider.name}".`, "credentialSets")
    const byId = existingSets.find((row) => row.id === set.id && !claimedSets.has(row.id))
    const match = byId
      ?? existingSets.find((row) => row.name === set.name && !claimedSets.has(row.id) && !spec.credentialSets.some((other) => other.id === row.id))
    if (match) claimedSets.add(match.id)
    const reusable = typedId("gatewayCredentialSet", set.id)
    setIds.set(set.id, match ? { id: match.id, existing: true, byId: Boolean(byId) } : { id: reusable && free.sets.has(reusable) ? reusable : createDenTypeId("gatewayCredentialSet"), existing: false, byId: false })
  }
  const groupName = (id: string) => spec.modelGroups.find((group) => groupIds.get(group.id)?.id === id)?.name ?? existingGroups.find((row) => row.id === id)?.name ?? id
  const setName = (id: string) => spec.credentialSets.find((set) => setIds.get(set.id)?.id === id)?.name ?? existingSets.find((row) => row.id === id)?.name ?? id
  const grantDetail = (groupId: string, setId: string, audience: string) => `${groupName(groupId)} / ${setName(setId)} / ${audience}`

  const desiredGrants = scope.access ? spec.access.map((grant) => {
    const group = groupIds.get(grant.modelProfile ?? grant.modelGroup ?? "")
    const set = setIds.get(grant.credentialSet)
    if (!group || !set) throw failure(`an access grant of "${provider.name}" names a model group or credential set that is not in the provider.`, "access")
    const audience: GatewayAccessGrantWrite["audience"] = grant.audience === "team" ? { type: "team", teamId: normalizeDenTypeId("team", grant.team.id) }
      : grant.audience === "member" ? { type: "member", memberId: normalizeDenTypeId("member", grant.member.id) }
      : { type: "organization" }
    const label = grant.audience === "team" ? `team ${grant.team.name ?? grant.team.id}` : grant.audience === "member" ? grant.member.$ref.replace(/^people\//, "") : "everyone"
    const write: GatewayAccessGrantWrite = { modelGroupId: group.id, credentialSetId: set.id, audience }
    if (grant.modelProfile) write.profile = true
    return { sourceId: grant.id, write, key: `${group.id}|${set.id}|${gatewayAudienceKey(audience)}`, label }
  }) : []
  const keptGrants = new Set<string>()
  if (scope.access) {
    for (const row of existingGrants) {
      const key = `${row.model_group_id}|${row.credential_set_id}|${row.audience_key}`
      if (desiredGrants.some((grant) => grant.key === key) && !keptGrants.has(key)) keptGrants.add(key)
      else await txStep(steps, { action: "remove", target: "access", detail: grantDetail(row.model_group_id, row.credential_set_id, row.audience_key) }, () => removeGatewayAccessGrant(tx, provider, row.id))
    }
  }

  if (scope.groups) {
    const configured = await configuredModels(tx, provider)
    const links = existingGroups.length ? await tx.select().from(GatewayModelGroupModelTable).where(inArray(GatewayModelGroupModelTable.model_group_id, existingGroups.map((row) => row.id))) : []
    for (const group of spec.modelGroups) {
      const target = groupIds.get(group.id)
      if (!target) continue
      const collection = group.profile ? "modelProfiles" : "modelGroups"
      if (target.byId && !elementTouched(scope, collection, groupLabels.get(group.id) ?? group.id)) continue
      const modelIds = [...new Set(group.models)].filter((id) => configured.some((model) => model.model_id === id))
      if (group.profile && modelIds.length !== 1) throw failure(`Profile "${group.name}" requires a base model that is unavailable on this server.`, "modelProfiles")
      if (modelIds.length !== new Set(group.models).size) warnings.push(`Model group "${group.name}": ${new Set(group.models).size - modelIds.length} model(s) are not configured on this server and were left out.`)
      if (!target.existing) {
        await txStep(steps, { action: "create", target: `${collection}[${group.name}]` }, () => writeGatewayGroup(tx, provider, { name: group.name, description: group.description, status: group.status, modelIds, profile: group.profile }, undefined, { createId: target.id }))
        continue
      }
      const row = existingGroups.find((entry) => entry.id === target.id)
      const linked = new Set(links.filter((link) => link.model_group_id === target.id).flatMap((link) => configured.find((model) => model.id === link.gateway_provider_model_id)?.model_id ?? []))
      const input: GatewayModelGroupPatch = {
        ...(group.profile && !isDeepStrictEqual(group.profile, row?.profile) ? { profile: group.profile } : {}),
        ...(row?.name !== group.name ? { name: group.name } : {}),
        ...(row?.description !== group.description ? { description: group.description } : {}),
        ...(row?.status !== group.status ? { status: group.status } : {}),
        ...(linked.size !== modelIds.length || modelIds.some((id) => !linked.has(id)) ? { modelIds } : {}),
      }
      const fields = Object.keys(input)
      if (fields.length === 0) continue
      await txStep(steps, { action: "update", target: `${collection}[${group.name}]`, detail: fields.join(", ") }, () => writeGatewayGroup(tx, provider, input, target.id))
    }
    for (const row of existingGroups) {
      const collection = row.profile ? "modelProfiles" : "modelGroups"
      if (!claimedGroups.has(row.id) && (!scope.touched || touches(scope.touched, collection))) await txStep(steps, { action: "delete", target: `${collection}[${row.name}]` }, () => removeGatewayModelGroup(tx, provider, row.id))
    }
  }

  if (scope.sets) {
    const setProvider: GatewayProvider = trusted ? { ...provider, provider_config: { ...provider.provider_config, env: trusted.env } } : provider
    for (const set of spec.credentialSets) {
      const target = setIds.get(set.id)
      if (!target) continue
      if (target.byId && !elementTouched(scope, "credentialSets", setLabels.get(set.id) ?? set.id)) continue
      const { awaitKey, ...secrets } = credentialInput(set, target.existing, warnings)
      if (!target.existing) {
        const input: GatewayCredentialSetPatch = {
          name: set.name, credentialMode: set.credentialMode, status: set.status,
          oauthClientId: set.oauthClientId ?? "", oauthTenantId: set.oauthTenantId ?? "", awsSso: set.awsSso,
          ...(secrets.credential ? { credential: secrets.credential } : {}),
          ...(secrets.oauthClientSecret !== undefined ? { oauthClientSecret: secrets.oauthClientSecret } : {}),
        }
        await txStep(steps, { action: "create", target: `credentialSets[${set.name}]` }, () => writeGatewaySet(tx, setProvider, input, { createdByOrgMembershipId: actor.memberId }, { createId: target.id, awaitOrganizationKey: awaitKey }))
        if (awaitKey) warnings.push(`Credential set "${set.name}" has no key yet: add it in AI Gateway before people can use "${provider.name}".`)
        continue
      }
      const row = existingSets.find((entry) => entry.id === target.id)
      const input: GatewayCredentialSetPatch = {
        ...(row?.name !== set.name ? { name: set.name } : {}),
        ...(row?.credential_mode !== set.credentialMode ? { credentialMode: set.credentialMode } : {}),
        ...(row?.status !== set.status ? { status: set.status } : {}),
        ...((row?.oauth_client_id ?? null) !== (set.oauthClientId || null) ? { oauthClientId: set.oauthClientId ?? "" } : {}),
        ...((row?.oauth_tenant_id ?? null) !== (set.oauthTenantId?.trim().toLowerCase() || null) ? { oauthTenantId: set.oauthTenantId ?? "" } : {}),
        ...(!isDeepStrictEqual(row?.aws_sso ?? null, set.awsSso ?? null) ? { awsSso: set.awsSso } : {}),
        ...(secrets.credential ? { credential: secrets.credential } : {}),
        ...(secrets.oauthClientSecret !== undefined && (secrets.oauthClientSecret !== "" || row?.oauth_client_secret) ? { oauthClientSecret: secrets.oauthClientSecret } : {}),
      }
      const fields = Object.keys(input)
      if (fields.length === 0) continue
      const result = await txStep(steps, { action: "update", target: `credentialSets[${set.name}]`, detail: fields.join(", ") }, () => writeGatewaySet(tx, setProvider, input, target.id))
      revoked.push(...result.revoked)
    }
    for (const row of existingSets) {
      if (!claimedSets.has(row.id)) revoked.push(...await txStep(steps, { action: "delete", target: `credentialSets[${row.name}]` }, () => removeGatewayCredentialSet(tx, provider, row.id)))
    }
  }

  for (const grant of desiredGrants) {
    if (keptGrants.has(grant.key)) continue
    keptGrants.add(grant.key)
    const reusable = typedId("inferenceProviderAccess", grant.sourceId)
    await txStep(steps, { action: "add", target: "access", detail: `${groupName(grant.write.modelGroupId)} / ${setName(grant.write.credentialSetId)} / ${grant.label}` }, () => writeGatewayGrant(tx, provider, grant.write, undefined, reusable && free.grants.has(reusable) ? { createId: reusable } : {}))
  }
  if (steps.done.length > 0) await tx.update(GatewayProviderTable).set({ updated_at: new Date() }).where(eq(GatewayProviderTable.id, provider.id))
  return revoked
}

async function runProviderWrite(ctx: ConfigAreaContext, log: ConfigStepLog, id: DenTypeId<"inferenceProvider">, kind: "create" | "update" | "delete", mutate: (tx: GatewayTx, steps: TxSteps) => Promise<Awaited<ReturnType<typeof removeGatewayCredentialSet>>>, options: { lockOrganization?: boolean } = {}) {
  const steps: TxSteps = { done: [], current: null }
  let revoked: Awaited<ReturnType<typeof removeGatewayCredentialSet>>
  try {
    revoked = await providerWrite(ctx, id, kind, (tx) => mutate(tx, steps), options)
  } catch (error) {
    const step = steps.current
    throw configItemError(error, [], step ? { step, field: step.target.split("[")[0] } : {})
  }
  log.add(...steps.done)
  if (revoked.length) {
    await log.run({ action: "delete", target: "credentials", detail: `${revoked.length} credential(s) revoked upstream` }, () => revokeUpstreamCredentials(revoked))
  }
}

function parseResolved(item: ResolvedConfigItem): ResolvedSpec {
  const parsed = resolvedSpecSchema.safeParse(item.spec)
  if (!parsed.success) throw failure(`"${item.name}" is not a valid provider: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`)
  return parsed.data
}

function assertApplicable(spec: ResolvedSpec, name: string) {
  if (isTrueFoundryProviderId(spec.providerId)) throw failure(`"${name}" is a TrueFoundry provider. Its models and people's keys come from your TrueFoundry tenant, so it can't be created or changed from a config blob: add or edit it in AI Gateway, then sync.`)
  if (isLiteLlmProviderId(spec.providerId) && spec.litellm?.keySource !== "oidc" && spec.litellm?.keySource !== "entra") throw failure(`"${name}" is a LiteLLM provider that uses LiteLLM keys. Its models, groups and keys come from your LiteLLM proxy, so it can't be created or changed from a config blob: add or edit it in AI Gateway, then sync. A LiteLLM provider people sign in to with company SSO (litellm.keySource "oidc" or "entra") can be.`)
  if (isGatewayCustomProviderId(spec.providerId)) {
    if (!spec.custom) throw failure(`"${name}" is a custom provider without its model list (custom.models).`)
    if (!spec.settings.upstreamBaseUrl) throw failure(`"${name}" is a custom provider without its API address (settings.upstreamBaseUrl).`)
  }
}

function customBaseUrl(value: string | undefined): string {
  const checked = checkCustomBaseUrl(value ?? "")
  if (!checked.ok) throw new GatewayWriteError(400, "invalid_base_url", checked.message)
  return checked.baseUrl
}

function customSettings(baseUrl: string, spec: ResolvedSpec, discovery: GatewayCustomProviderSettings["discovery"], savedSource?: GatewayCustomProviderSettings["discoverySource"]): Record<string, unknown> {
  const discoverySource = spec.custom?.discoverySource === undefined ? savedSource : spec.custom.discoverySource
  if (discoverySource && !customCatalogUrl(baseUrl, discoverySource)) throw failure("Use a public HTTPS model list URL or an origin approved by your operator.", "custom.discoverySource.endpoint")
  const custom: GatewayCustomProviderSettings = { version: 1, catalog: spec.custom?.models ?? [], discovery, ...(discoverySource ? { discoverySource } : {}) }
  return { upstreamBaseUrl: baseUrl, custom }
}

type CompanySignIn = { scope: string; set: ResolvedSet } & (
  | { mode: "entra"; tenantId: string }
  | { mode: "oidc"; issuer: string }
)

function requireCompanySignIn(ctx: ConfigAreaContext, spec: ResolvedSpec, name: string): CompanySignIn {
  const { litellm, credentialSets: [set, ...others] } = spec
  if (litellm?.mode !== "member" || !set || others.length || set.credentialMode !== "member" || !set.oauthClientId?.trim()) {
    throw failure(`"${name}" needs one member credential set with a client ID.`, "credentialSets")
  }
  if (litellm.keySource === "entra") {
    const tenant = microsoftTenantIdSchema.safeParse(set.oauthTenantId)
    if (!tenant.success) throw failure(`"${name}" needs a Microsoft tenant ID (GUID).`, "credentialSets")
    const scope = litellm.entraScope?.trim() ?? ""
    const problem = microsoftApiScopeError(scope)
    if (problem) throw failure(problem, "litellm.entraScope")
    if (litellm.oidcIssuer || litellm.oidcScope) throw failure("Microsoft sign-in only uses entraScope.", "litellm")
    return { mode: "entra", tenantId: tenant.data.toLowerCase(), scope, set }
  }
  if (!litellm.oidcIssuer || !litellm.oidcScope || litellm.entraScope || set.oauthTenantId) throw failure(`"${name}" needs an OIDC issuer and scope without a Microsoft tenant.`, "litellm")
  const signIn: CompanySignIn = { mode: "oidc", issuer: litellm.oidcIssuer, scope: litellm.oidcScope.trim().split(/\s+/).join(" "), set }
  if (!ctx.features.ssoModelSignIn) throw failure(`"${name}" signs people in with company SSO, which isn't turned on for this organization (Model sign-in with company SSO).`, "litellm")
  if (!oidcIssuerSchema.safeParse(signIn.issuer).success && !(oidcUrlAllowed(signIn.issuer) && !new URL(signIn.issuer).search)) throw failure(`"${name}": enter the issuer URL of your identity provider, for example https://example.okta.com/oauth2/default.`, "litellm.oidcIssuer")
  const scopeError = oidcApiScopeError(signIn.scope)
  if (scopeError) throw failure(`"${name}": ${scopeError}`, "litellm.oidcScope")
  return signIn
}

async function companySignInModels(spec: ResolvedSpec, name: string) {
  const models = liteLlmStaticModels(spec.models.map((model) => model.modelId), await getModelsDevCatalogProviders().catch(() => []))
  if (!models.length) throw failure(`"${name}" needs at least one LiteLLM model name. Wildcards such as openai/* are not model names.`, "models")
  return models
}

function companySignInAudiences(spec: ResolvedSpec): GatewayAccessGrantWrite["audience"][] {
  return spec.access.map((grant) => {
    if (grant.audience === "team") return { type: "team", teamId: grant.team.id }
    if (grant.audience === "member") return { type: "member", memberId: grant.member.id }
    return { type: "organization" }
  })
}

async function createCompanySignInProvider(ctx: ConfigAreaContext, log: ConfigStepLog, item: ResolvedConfigItem, spec: ResolvedSpec, preferredId: string | undefined): Promise<Omit<ConfigApplyResult, "steps">> {
  const actor = actorOf(ctx)
  const signIn = requireCompanySignIn(ctx, spec, item.name)
  const [group, ...extra] = spec.modelGroups
  if (!group || extra.length || group.status !== "active" || signIn.set.status !== "active" ||
    !isDeepStrictEqual(new Set(group.models), new Set(spec.models.map(model => model.modelId))) ||
    spec.access.some(grant => grant.modelGroup !== group.id || grant.credentialSet !== signIn.set.id)) {
    throw failure("LiteLLM sign-in requires one active group covering all models and one active sign-in set.", "modelGroups")
  }
  const id = typedId("inferenceProvider", preferredId) ?? createDenTypeId("inferenceProvider")
  const warnings: string[] = []
  const baseUrl = spec.settings.upstreamBaseUrl
  if (!baseUrl) throw failure(`"${item.name}" is a LiteLLM provider without its address (settings.upstreamBaseUrl).`, "settings.upstreamBaseUrl")
  const secret = signIn.set.oauthClientSecret
  if (secret.decision !== "value" || !signIn.set.oauthClientId) throw failure(`"${item.name}" needs the client ID and client secret of the app people sign in through.`, "credentialSets")
  const setName = signIn.mode === "entra" ? LITELLM_ENTRA_SET_NAME : LITELLM_OIDC_SET_NAME
  if (signIn.set.name !== setName) warnings.push(`The credential set is named "${setName}" here, not "${signIn.set.name}".`)
  if (signIn.mode === "oidc") {
    const issuerError = await oidcIssuerSetupError(signIn.issuer)
    if (issuerError) throw failure(`"${item.name}": ${issuerError.message}`, "litellm.oidcIssuer")
  }
  const models = await companySignInModels(spec, item.name)
  const now = new Date()
  const provider: GatewayProvider = {
    id, organization_id: actor.organizationId, created_by_org_membership_id: actor.memberId, provider_id: LITELLM_PROVIDER_ID, name: item.name,
    model_ids: [], pinned_model_ids: [], provider_config: buildProviderConfigSnapshot(liteLlmCatalogProvider({ settings: {} })),
    settings: { upstreamBaseUrl: baseUrl, litellm: signIn.mode === "entra" ? emptyEntraSettings(signIn.scope) : emptyOidcSettings(signIn.issuer, signIn.scope) },
    credential_mode: "member", oauth_client_id: null, oauth_client_secret: null, status: spec.status, created_at: now, updated_at: now,
  }
  validateGatewaySettings(provider.provider_config, { upstreamBaseUrl: baseUrl })
  await runProviderWrite(ctx, log, id, "create", async (tx, steps) => {
    const common = { models, audiences: companySignInAudiences(spec), creatorId: actor.memberId }
    const credentials = { clientId: signIn.set.oauthClientId ?? "", clientSecret: secret.value }
    await txStep(steps, { action: "create", target: "provider", detail: `${item.name}: ${signIn.mode}, ${models.length} model(s)` }, () =>
      signIn.mode === "entra"
        ? createLiteLlmEntraProvider(tx, provider, { ...common, signIn: { ...credentials, tenantId: signIn.tenantId } })
        : createLiteLlmOidcProvider(tx, provider, { ...common, signIn: credentials }))
    return []
  })
  return { localId: id, warnings }
}

const COMPANY_SIGN_IN_FILE_FIELDS = ["name", "status", "litellm", "models", "credentialSets"]

async function updateCompanySignInProvider(ctx: ConfigAreaContext, log: ConfigStepLog, op: Extract<ConfigApplyOp, { kind: "update" }>, spec: ResolvedSpec): Promise<Omit<ConfigApplyResult, "steps">> {
  const actor = actorOf(ctx)
  const item = op.item
  const id = normalizeDenTypeId("inferenceProvider", op.targetId)
  const signIn = requireCompanySignIn(ctx, spec, item.name)
  if (!isPlainRecord(op.previous.spec.litellm) || op.previous.spec.litellm.keySource !== signIn.mode) {
    throw failure("Create a separate provider instead of changing the LiteLLM sign-in method.", "litellm.keySource")
  }
  const touched = opTouched(op)
  const elsewhere = touched.filter((change) => !COMPANY_SIGN_IN_FILE_FIELDS.some((field) => change.path === field || change.path.startsWith(`${field}.`) || change.path.startsWith(`${field}[`)))
  if (elsewhere.length) throw failure(`"${item.name}": ${[...new Set(elsewhere.map((change) => change.path.split(/[.[]/)[0]))].join(", ")} of a LiteLLM provider can't be changed from a config file yet: change it in AI Gateway.`)
  const issuerChanged = touches(touched, "litellm.oidcIssuer")
  if (issuerChanged && signIn.mode === "oidc") {
    const issuerError = await oidcIssuerSetupError(signIn.issuer)
    if (issuerError) throw failure(`"${item.name}": ${issuerError.message}`, "litellm.oidcIssuer")
  }
  const models = touches(touched, "models") ? await companySignInModels(spec, item.name) : undefined
  const secret = signIn.set.oauthClientSecret
  const clientIdChanged = touched.some((change) => change.path.startsWith("credentialSets") && change.path.endsWith(".oauthClientId"))
  await runProviderWrite(ctx, log, id, "update", async (tx, steps) => {
    const provider = await lockProvider(tx, actor, id)
    if (touches(touched, "name") || touches(touched, "status")) {
      await txStep(steps, { action: "update", target: "provider", detail: changedFieldList(touched, ["name", "status"]) }, async () => {
        if (spec.status === "disabled" && provider.status === "active") await tx.delete(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.gateway_provider_id, provider.id))
        await tx.update(GatewayProviderTable).set({ name: item.name, status: spec.status, updated_at: new Date() }).where(eq(GatewayProviderTable.id, provider.id))
        provider.name = item.name
        provider.status = spec.status
      })
    }
    const change = {
      ...(issuerChanged && signIn.mode === "oidc" ? { issuer: signIn.issuer } : {}),
      ...(signIn.mode === "entra" && touched.some(({ path }) => path.endsWith(".oauthTenantId")) ? { tenantId: signIn.tenantId } : {}),
      ...(touches(touched, signIn.mode === "entra" ? "litellm.entraScope" : "litellm.oidcScope") ? { scope: signIn.scope } : {}),
      ...(clientIdChanged && signIn.set.oauthClientId ? { clientId: signIn.set.oauthClientId } : {}),
      ...(secret.decision === "value" ? { clientSecret: secret.value } : {}),
      ...(models ? { models } : {}),
    }
    if (Object.keys(change).length === 0) return []
    const fields = Object.keys(change).map((key) => (key === "clientSecret" ? "client secret" : key === "clientId" ? "client ID" : key))
    return txStep(steps, { action: "update", target: "sign-in", detail: fields.join(", ") }, async () => (await (signIn.mode === "entra" ? updateLiteLlmEntraProvider : updateLiteLlmOidcProvider)(tx, provider, change)).revoked)
  })
  return { localId: id, warnings: [] }
}

async function createProvider(ctx: ConfigAreaContext, log: ConfigStepLog, item: ResolvedConfigItem, spec: ResolvedSpec, preferredId: string | undefined): Promise<Omit<ConfigApplyResult, "steps">> {
  if (isLiteLlmProviderId(spec.providerId)) return createCompanySignInProvider(ctx, log, item, spec, preferredId)
  const actor = actorOf(ctx)
  const id = typedId("inferenceProvider", preferredId) ?? createDenTypeId("inferenceProvider")
  const warnings: string[] = []
  const now = new Date()
  const base = { id, organization_id: actor.organizationId, created_by_org_membership_id: actor.memberId, name: item.name, pinned_model_ids: [], credential_mode: "org" as const, oauth_client_id: null, oauth_client_secret: null, status: spec.status, created_at: now, updated_at: now }
  let provider: GatewayProvider
  let catalog: ModelsDevProvider
  let models: ReturnType<typeof resolveGatewayCatalog>["models"]
  if (isGatewayCustomProviderId(spec.providerId)) {
    const baseUrl = customBaseUrl(spec.settings.upstreamBaseUrl)
    provider = { ...base, provider_id: GATEWAY_CUSTOM_PROVIDER_ID, model_ids: [...new Set(spec.modelIds)], provider_config: customProviderConfig(item.name), settings: customSettings(baseUrl, spec, { status: "unavailable", lastFetchedAt: null, listedModelIds: [] }) }
    validateGatewaySettings(provider.provider_config, { upstreamBaseUrl: baseUrl })
    const custom = customCatalogProvider(provider)
    if (!custom) throw new GatewayWriteError(400, "invalid_request", "Check the custom provider's model settings.")
    catalog = custom
    models = resolveGatewayCatalog(custom, provider.model_ids, provider.provider_config).models
  } else {
    let resolved: Awaited<ReturnType<typeof gatewayCatalog>>
    try { resolved = await gatewayCatalog(spec.providerId, spec.modelIds) } catch (error) {
      if (error instanceof GatewayWriteError && error.code === "provider_not_found") throw failure(`"${item.name}" uses provider "${spec.providerId}", which this server's model catalog doesn't have.`, "providerId")
      throw error
    }
    validateGatewaySettings(resolved.config, spec.settings)
    provider = { ...base, provider_id: resolved.catalog.id, model_ids: [...new Set(spec.modelIds)], provider_config: resolved.config, settings: spec.settings }
    catalog = resolved.catalog
    models = resolved.models
  }
  const all: MatrixScope = { groups: true, sets: true, access: true, touched: null }
  await runProviderWrite(ctx, log, id, "create", async (tx, steps) => {
    await txStep(steps, { action: "create", target: "provider", detail: item.name }, async () => {
      await tx.insert(GatewayProviderTable).values(provider)
      await writeGatewayModels(tx, provider, models, { createIds: await modelCreateIds(tx, spec) })
    })
    if (spec.pinnedModelIds.length) await txStep(steps, { action: "set", target: "pinnedModelIds", detail: spec.pinnedModelIds.join(", ") }, () => writePins(tx, provider, spec.pinnedModelIds, warnings))
    return applyMatrix(tx, provider, spec, catalog, actor, warnings, all, steps)
  })
  return { localId: id, warnings }
}

async function updateProvider(ctx: ConfigAreaContext, log: ConfigStepLog, op: Extract<ConfigApplyOp, { kind: "update" }>, spec: ResolvedSpec): Promise<Omit<ConfigApplyResult, "steps">> {
  if (isLiteLlmProviderId(spec.providerId)) return updateCompanySignInProvider(ctx, log, op, spec)
  const actor = actorOf(ctx)
  const item = op.item
  const id = normalizeDenTypeId("inferenceProvider", op.targetId)
  const warnings: string[] = []
  const touched = opTouched(op)
  const nameChanged = touches(touched, "name")
  const statusChanged = touches(touched, "status")
  const settingsChanged = touches(touched, "settings")
  const modelsChanged = touches(touched, "modelIds", "models", "custom")
  const providerFieldsChanged = nameChanged || statusChanged || settingsChanged || modelsChanged
  const scope: MatrixScope = { groups: touches(touched, "modelGroups", "modelProfiles"), sets: touches(touched, "credentialSets"), access: touches(touched, "access"), touched }
  const [before] = await ctx.db.select().from(GatewayProviderTable).where(and(eq(GatewayProviderTable.id, id), eq(GatewayProviderTable.organization_id, actor.organizationId)))
  if (!before) throw new GatewayWriteError(404, "inference_provider_not_found")
  if (before.provider_id !== spec.providerId) throw failure(`"${item.name}" can't change from provider "${before.provider_id}" to "${spec.providerId}". Create a separate provider instead.`, "providerId")
  const trusted = isGatewayCustomProviderId(before.provider_id) ? null : await trustedProviderCatalog(before)
  await runProviderWrite(ctx, log, id, "update", async (tx, steps) => {
    let provider = await lockProvider(tx, actor, id)
    let catalog: ModelsDevProvider | null = trusted
    if (isGatewayCustomProviderId(provider.provider_id)) {
      const existing = provider
      const current = readCustomProviderSettings(existing.settings)
      const currentUrl = typeof existing.settings.upstreamBaseUrl === "string" ? existing.settings.upstreamBaseUrl : null
      if (!current || !currentUrl) throw new GatewayWriteError(409, "custom_settings_invalid", "This provider's saved settings can't be read. Remove it and add it again.")
      const baseUrl = customBaseUrl(spec.settings.upstreamBaseUrl)
      if (!sameCustomOrigin(baseUrl, currentUrl) && spec.credentialSets.some((set) => set.credentialMode === "org" && set.credential?.decision !== "value")) {
        throw failure(`"${item.name}" moves to another host; enter its API key again for that address.`, "settings.upstreamBaseUrl")
      }
      const modelIds = new Set((spec.custom?.models ?? []).map((model) => model.id))
      const next: GatewayProvider = { ...existing, name: item.name, provider_config: customProviderConfig(item.name), settings: { ...existing.settings, ...customSettings(baseUrl, spec, current.discovery, current.discoverySource) }, model_ids: [...new Set(spec.modelIds)], pinned_model_ids: (existing.pinned_model_ids ?? []).filter((pin) => modelIds.has(pin)), status: spec.status, updated_at: new Date() }
      validateGatewaySettings(next.provider_config, { upstreamBaseUrl: baseUrl })
      catalog = customCatalogProvider(next)
      if (!catalog) throw new GatewayWriteError(400, "invalid_request", "Check the custom provider's model settings.")
      if (providerFieldsChanged) {
        const custom = catalog
        await txStep(steps, { action: "update", target: "provider", detail: changedFieldList(touched, ["name", "status", "settings", "modelIds", "custom", "models"]) }, async () => {
          if (spec.status === "disabled" && existing.status === "active") await tx.delete(GatewayProviderOauthStateTable).where(eq(GatewayProviderOauthStateTable.gateway_provider_id, existing.id))
          await tx.update(GatewayProviderTable).set({ name: next.name, provider_config: next.provider_config, settings: next.settings, model_ids: next.model_ids, pinned_model_ids: next.pinned_model_ids, status: next.status, updated_at: next.updated_at }).where(eq(GatewayProviderTable.id, next.id))
          await writeGatewayModels(tx, next, resolveGatewayCatalog(custom, next.model_ids, next.provider_config, false).models, { createIds: await modelCreateIds(tx, spec) })
        })
        provider = next
      }
    } else if (providerFieldsChanged) {
      if (settingsChanged) {
        const persisted = publicProviderSettings(provider.settings)
        const removed = Object.keys(persisted).filter((key) => !Object.hasOwn(spec.settings, key))
        if (removed.length) throw new GatewayWriteError(409, "provider_destination_immutable", "Create a separate provider to change the upstream account or destination. Existing credentials cannot be relocated.")
      }
      const existing = provider
      const createModelIds = modelsChanged ? await modelCreateIds(tx, spec) : undefined
      provider = await txStep(steps, { action: "update", target: "provider", detail: changedFieldList(touched, ["name", "status", "settings", "modelIds", "models"]) }, () => patchGatewayProvider(tx, existing, trusted, {
        ...(nameChanged ? { name: item.name } : {}),
        ...(statusChanged ? { status: spec.status } : {}),
        ...(settingsChanged ? { settings: spec.settings } : {}),
        ...(modelsChanged ? { modelIds: spec.modelIds } : {}),
      }, { ...(createModelIds ? { createModelIds } : {}), syncModels: modelsChanged }))
    }
    if (touches(touched, "pinnedModelIds")) {
      const current = provider
      await txStep(steps, { action: "set", target: "pinnedModelIds", detail: spec.pinnedModelIds.join(", ") || "none" }, () => writePins(tx, current, spec.pinnedModelIds, warnings))
    }
    return applyMatrix(tx, provider, spec, catalog, actor, warnings, scope, steps)
  })
  return { localId: id, warnings }
}

function changedFieldList(changes: readonly ConfigFieldChange[], fields: readonly string[]): string | undefined {
  const hit = fields.filter((field) => touches(changes, field))
  return hit.length ? hit.join(", ") : undefined
}

async function deleteProvider(ctx: ConfigAreaContext, log: ConfigStepLog, targetId: string, name: string): Promise<Omit<ConfigApplyResult, "steps">> {
  const actor = actorOf(ctx)
  const id = normalizeDenTypeId("inferenceProvider", targetId)
  await runProviderWrite(ctx, log, id, "delete", async (tx, steps) => {
    const provider = await lockProvider(tx, actor, id)
    return txStep(steps, { action: "delete", target: "provider", detail: name }, () => removeGatewayProvider(tx, provider, { organizationId: actor.organizationId, memberId: actor.memberId }, undefined))
  }, { lockOrganization: true })
  return { localId: id }
}

function specSet(spec: ConfigItem["spec"], id: string): Record<string, unknown> | null {
  const sets = spec.credentialSets
  if (!Array.isArray(sets)) return null
  for (const set of sets) if (isPlainRecord(set) && set.id === id) return set
  return null
}

function specSetByLabel(spec: Record<string, unknown>, label: string): Record<string, unknown> | null {
  const labels = childLabels(spec.credentialSets)
  const id = [...labels].find(([, entry]) => entry === label)?.[0] ?? label
  return specSet(spec, id)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function irreversible(op: ConfigApplyOp): string[] {
  if (op.kind === "delete") {
    const out = [`The stored keys of "${op.previous.name}" and members' sign-ins to it are deleted (and revoked upstream); keys must be re-entered after a restore.`]
    if (op.previous.spec.providerId === "litellm") out.push(`Keys OpenWork created in LiteLLM for "${op.previous.name}" are deleted there.`)
    if (op.previous.spec.providerId === "truefoundry") out.push(`Tokens OpenWork created in TrueFoundry for "${op.previous.name}" are deleted there.`)
    return out
  }
  if (op.kind !== "update") return []
  const out: string[] = []
  for (const change of op.changes) {
    const match = /^credentialSets\[id=([^\]]+)\](?:\.(.+))?$/.exec(change.path)
    if (!match) continue
    const [, label, field] = match
    const previous = label ? specSetByLabel(op.previous.spec, label) : null
    const name = typeof previous?.name === "string" ? previous.name : label
    if (!field && change.to === undefined && previous) out.push(`Credential set "${name}": its stored key and members' sign-ins are deleted (and revoked upstream).`)
    if (field && previous && ["credentialMode", "oauthClientId", "oauthTenantId", "awsSso"].some((key) => field === key || field.startsWith(`${key}.`))) {
      out.push(`Members' sign-ins through credential set "${name}" are revoked; they sign in again.`)
    }
    if (field === "status" && change.to === "disabled") out.push(`Credential set "${name}" is disabled: members' sign-ins through it are revoked.`)
  }
  const sets = Array.isArray(op.item.spec.credentialSets) ? op.item.spec.credentialSets : []
  for (const set of sets) {
    if (!isPlainRecord(set) || typeof set.id !== "string") continue
    const previous = specSet(op.previous.spec, set.id)
    if (!previous) continue
    const name = typeof set.name === "string" ? set.name : set.id
    out.push(...secretEffects(set.credential, `key of credential set "${name}"`, previous.credential))
    out.push(...secretEffects(set.oauthClientSecret, `OAuth client secret of credential set "${name}"`, previous.oauthClientSecret))
  }
  return [...new Set(out)]
}

export function childLabels(rows: unknown): Map<string, string> {
  const entries = Array.isArray(rows) ? rows.flatMap((row) => isPlainRecord(row) && typeof row.id === "string" && typeof row.name === "string" ? [{ id: row.id, name: row.name }] : []) : []
  const counts = new Map<string, number>()
  for (const entry of entries) counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1)
  return new Map(entries.map((entry) => [entry.id, (counts.get(entry.name) ?? 0) > 1 ? `${entry.name}#${entry.id}` : entry.name]))
}

function comparableSpec(spec: Record<string, unknown>): Record<string, unknown> {
  const groups = childLabels(spec.modelGroups)
  const profiles = childLabels(spec.modelProfiles)
  const sets = childLabels(spec.credentialSets)
  const relabel = (rows: unknown, labels: Map<string, string>) => Array.isArray(rows)
    ? rows.map((row) => (isPlainRecord(row) && typeof row.id === "string" ? { ...row, id: labels.get(row.id) ?? row.id } : row))
    : rows
  const out: Record<string, unknown> = { ...spec }
  if (Array.isArray(spec.models)) out.models = spec.models.map((model) => (isPlainRecord(model) ? Object.fromEntries(Object.entries(model).filter(([key]) => key !== "id")) : model))
  if (spec.modelGroups !== undefined) out.modelGroups = relabel(spec.modelGroups, groups)
  if (Array.isArray(spec.modelProfiles) && spec.modelProfiles.length) out.modelProfiles = relabel(spec.modelProfiles, profiles)
  else delete out.modelProfiles
  if (spec.credentialSets !== undefined) out.credentialSets = relabel(spec.credentialSets, sets)
  if (Array.isArray(spec.access)) {
    out.access = spec.access.map((grant) => {
      if (!isPlainRecord(grant)) return grant
      const { id: _id, ...rest } = grant
      return {
        ...rest,
        ...(typeof grant.modelGroup === "string" ? { modelGroup: groups.get(grant.modelGroup) ?? grant.modelGroup } : {}),
        ...(typeof grant.modelProfile === "string" ? { modelProfile: profiles.get(grant.modelProfile) ?? grant.modelProfile } : {}),
        ...(typeof grant.credentialSet === "string" ? { credentialSet: sets.get(grant.credentialSet) ?? grant.credentialSet } : {}),
      }
    })
  }
  return out
}

function upstreamBaseUrlOf(spec: Record<string, unknown>): string | null {
  const settings = spec.settings
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) return null
  const value = Object.getOwnPropertyDescriptor(settings, "upstreamBaseUrl")?.value
  return typeof value === "string" && value.trim() ? value.trim() : null
}

export function redactUpstreamCredentials(spec: ConfigSpec): { spec: ConfigSpec; problems: string[] } {
  const settings = spec.settings
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) return { spec, problems: [] }
  const value: unknown = Reflect.get(settings, "upstreamBaseUrl")
  if (typeof value !== "string") return { spec, problems: [] }
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return { spec, problems: [] }
  }
  if (!url.username && !url.password && !url.search) return { spec, problems: [] }
  if (url.username) url.username = "[redacted]"
  if (url.password) url.password = "[redacted]"
  const query = new URLSearchParams()
  for (const parameter of url.searchParams.keys()) if (!query.has(parameter)) query.append(parameter, "[redacted]")
  url.search = query.toString()
  return {
    spec: { ...spec, settings: { ...settings, upstreamBaseUrl: url.toString() } },
    problems: ["settings.upstreamBaseUrl: holds a user name, password or query string; an API address can't carry credentials, so enter the key as the credential instead"],
  }
}

export const aiGatewayProvidersArea = defineConfigArea({
  key: AREA,
  label: "AI Providers",
  path: ["AI Gateway", "AI Providers"],
  idPrefix: denTypeIdPrefixes.inferenceProvider,
  specVersion: 1,
  specSchema: exportSpecSchema,
  dependsOn: ["members.teams", "members.people"],
  deployments: ["cloud", "self_hosted"],
  viewPermission: MANAGE,
  managePermission: MANAGE,
  tables: ["gateway_providers", "gateway_provider_models", "gateway_model_groups", "gateway_model_group_models", "gateway_credential_sets", "gateway_provider_access"],
  naturalKeys: [{
    label: "provider and upstream address",
    get: (item) => {
      const provider = specString(item, "providerId")
      return provider ? `${provider}|${specBaseUrl(item) ?? "default"}` : null
    },
  }],
  similarity,
  secretFields: ["credentialSets[].credential", "credentialSets[].oauthClientSecret"],
  redactCredentials: redactUpstreamCredentials,
  orderedArrays: ["pinnedModelIds", "custom.models"],
  arrayKeys: { models: "modelId", "custom.models": "id" },
  comparableSpec,
  derivedFields: ["credentialSets[].credentialKind"],
  requiredRefs: ["access[].team", "access[].member"],
  transactional: false,
  externalEffects: true,
  irreversible,
  async preflight(ctx, op, info) {
    if (op.kind === "update" && op.item.spec.modelProfiles === undefined && Array.isArray(op.previous.spec.modelProfiles) && op.previous.spec.modelProfiles.length) {
      return { block: "This provider has model profiles. Include them and their grants, or explicitly set modelProfiles to [] to remove them." }
    }
    if (op.kind !== "delete" && Array.isArray(op.item.spec.modelProfiles) && op.item.spec.modelProfiles.length) {
      if (!await organizationFeatureEnabled(ctx.organizationId, "gatewayModelProfiles")) return { block: "Enable model profiles on the destination before importing them." }
    }
    if (op.kind !== "update" || typeof op.item.spec.providerId !== "string" || !isGatewayCustomProviderId(op.item.spec.providerId)) return null
    const before = upstreamBaseUrlOf(op.previous.spec)
    const after = upstreamBaseUrlOf(op.item.spec)
    if (!before || !after || sameCustomOrigin(before, after)) return null
    const kept = info.secrets.filter((secret) => /^credentialSets\[[^\]]*\]\.credential$/.test(secret.field) && secret.decision === "keep")
    if (kept.length === 0) return null
    return { block: `"${op.item.name}" moves to another host: enter its API key again for that address instead of keeping the saved one.` }
  },
  exportItems,
  readItems: readProviders,
  async secretInPlace(ctx, target, field, value) {
    const match = /^credentialSets\[(?:id=)?(.+)\]\.oauthClientSecret$/.exec(field)
    const providerId = typedId("inferenceProvider", target.id)
    if (!match || !providerId) return false
    const labels = childLabels(target.spec.credentialSets)
    const setIds = [...labels].filter(([id, label]) => label === match[1] || id === match[1]).map(([id]) => id)
    const setId = setIds.length === 1 ? typedId("gatewayCredentialSet", setIds[0]) : null
    if (!setId) return false
    const [set] = await ctx.db.select({ secret: GatewayCredentialSetTable.oauth_client_secret }).from(GatewayCredentialSetTable)
      .where(and(eq(GatewayCredentialSetTable.id, setId), eq(GatewayCredentialSetTable.gateway_provider_id, providerId)))
    if (!set?.secret) return false
    const digest = (text: string) => new Uint8Array(createHash("sha256").update(text, "utf8").digest())
    return timingSafeEqual(digest(set.secret), digest(value))
  },
  async apply(ctx, op) {
    return applyWithSteps(async (log) => {
      const unavailable = gatewayManagementUnavailable()
      if (unavailable) throw new ConfigApplyError("gateway_unavailable", `${AREA}: ${unavailable.message}`, 409)
      if (op.kind === "delete") return deleteProvider(ctx, log, op.targetId, op.previous.name)
      const spec = parseResolved(op.item)
      assertApplicable(spec, op.item.name)
      return op.kind === "create" ? createProvider(ctx, log, op.item, spec, op.preferredId) : updateProvider(ctx, log, op, spec)
    })
  },
})
