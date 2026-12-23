import { isDeepStrictEqual } from "node:util"
import { BUDGET_AUTHORITIES } from "@openwork/types/den/inference"
import { z } from "zod"
import { and, eq, inArray, isNull, or } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, GatewayProviderCredentialTable, GatewayProviderTable, GatewayTrueFoundryUserTable, GatewayUsageAssignmentTable, GatewayUsageLimitTable, GatewayUsagePolicyTable, MemberTable } from "@openwork-ee/den-db/schema"
import { TRUEFOUNDRY_ADMIN_CREDENTIAL_SUBJECT, TRUEFOUNDRY_DOC_URL, TRUEFOUNDRY_ENV, TRUEFOUNDRY_NPM, TRUEFOUNDRY_PROVIDER_ID, TRUEFOUNDRY_PROVIDER_NAME, hasUncheckedTrueFoundryPrivateRoutePricing, isFreshTrueFoundryPricing, isTrueFoundryAzure, isTrueFoundryProviderId, readTrueFoundryPrivateRates, readTrueFoundryPublicIdentity, splitTrueFoundryModelId } from "@openwork-ee/gateway-catalog"
import type { GatewayTrueFoundryAttentionReason, GatewayTrueFoundryModelPricing, GatewayTrueFoundryOpenWorkLimits, GatewayTrueFoundryStatus } from "@openwork/types/den/gateway"
import { servedTrueFoundryModel } from "./truefoundry-models.js"
import type { GatewayTx } from "./gateway-matrix.js"
import { db } from "../db.js"
import type { ModelsDevProvider } from "./models-dev.js"

const storedModelSchema = z.object({ id: z.string().min(1).max(255), name: z.string().min(1).max(255), config: z.record(z.string(), z.unknown()) })
const settingsSchema = z.object({
  version: z.literal(1),
  controlPlaneUrl: z.string().min(1).max(2048),
  credentialSetId: z.string().min(1),
  createMissingUsers: z.boolean().default(false),
  trackUsageCosts: z.boolean().default(false),
  budgetAuthority: z.enum(BUDGET_AUTHORITIES).default("openwork"),
  catalog: z.array(storedModelSchema).max(500),
  upstream: z.array(storedModelSchema).max(500).optional(),
  selectedModelIds: z.array(z.string().min(1).max(255)).max(500).nullable().default(null),
  groups: z.record(z.string(), z.string()),
  lastSyncedAt: z.string().nullable(),
  lastSyncError: z.string().nullable(),
  discoveryWarning: z.string().nullable().default(null),
})
export type TrueFoundrySettings = z.infer<typeof settingsSchema>

export function readTrueFoundrySettings(settings: Record<string, unknown>): TrueFoundrySettings | null {
  const parsed = settingsSchema.safeParse(settings.truefoundry)
  return parsed.success ? parsed.data : null
}

export function trueFoundryUpstreamModels(settings: Pick<TrueFoundrySettings, "catalog" | "upstream">): TrueFoundrySettings["catalog"] {
  return settings.upstream ?? settings.catalog
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

type UpfrontRate = {
  input: number; output: number; cacheRead: number | null; cacheWrite: number | null; reasoning: number | null
  contextTiers: { above: number; price: UpfrontRate }[]
}

function nonnegativeRate(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null
}

function upfrontRate(cost: unknown): UpfrontRate | null {
  if (!isRecord(cost)) return null
  const input = nonnegativeRate(cost.input)
  const output = nonnegativeRate(cost.output)
  if (input === null || output === null) return null
  const contextTiers: UpfrontRate["contextTiers"] = []
  const addTier = (above: number, rates: Record<string, unknown>) => {
    const price = upfrontRate({ ...cost, ...rates, tiers: undefined, context_over_200k: undefined })
    if (price) contextTiers.push({ above, price })
  }
  if (Array.isArray(cost.tiers)) {
    for (const tier of cost.tiers) {
      if (!isRecord(tier) || !isRecord(tier.tier) || tier.tier.type !== "context") continue
      const above = nonnegativeRate(tier.tier.size)
      if (above !== null) addTier(above, tier)
    }
  } else if (isRecord(cost.context_over_200k)) addTier(200_000, cost.context_over_200k)
  return { input, output, cacheRead: nonnegativeRate(cost.cache_read), cacheWrite: nonnegativeRate(cost.cache_write),
    reasoning: nonnegativeRate(cost.reasoning), contextTiers: contextTiers.sort((a, b) => a.above - b.above) }
}

function storedRate(config: Record<string, unknown>, modelId: string, route: boolean): { rate: UpfrontRate; source: "private_manifest" | "public_catalog" } | null {
  if (config.pricingSource === "private_unsupported" || Object.hasOwn(config, "legacyPricingEvidence")) return null
  if (Object.hasOwn(config, "privatePricing")) {
    const rates = isRecord(config.privatePricing) ? readTrueFoundryPrivateRates(config.privatePricing.cost) : null
    return rates ? { source: "private_manifest", rate: { input: rates.input, output: rates.output,
      cacheRead: rates.cache_read ?? null, cacheWrite: rates.cache_write ?? null, reasoning: null, contextTiers: [] } } : null
  }
  if (config.pricingSource === "provider_manifest") return null
  const identity = config.pricingIdentity
  const needsIdentity = route || isTrueFoundryAzure(splitTrueFoundryModelId(modelId).account) || config.pricingProvenance === "integration" || identity != null
  if (needsIdentity ? !readTrueFoundryPublicIdentity(identity) : config.pricingProvenance == null) return null
  const rate = upfrontRate(config.cost)
  return rate ? { rate, source: "public_catalog" } : null
}

export function trueFoundryPricingCoverage(settings: TrueFoundrySettings, now = Date.now()): GatewayTrueFoundryModelPricing[] {
  return trueFoundryUpstreamModels(settings).map(({ id: modelId, config }) => {
    if (!settings.upstream) return { modelId, status: "unpriced", source: "none", freshness: "unknown", reason: "rate_missing" }
    if (config.routePricingUnsupported === true || hasUncheckedTrueFoundryPrivateRoutePricing(config)) {
      return { modelId, status: "unpriced", source: "none", freshness: "unknown", reason: "route_unverified" }
    }
    const route = Object.hasOwn(config, "pricingTargets")
    const targets: unknown[] = Array.isArray(config.pricingTargets) ? config.pricingTargets : []
    const entries = route ? targets.filter((target) => isRecord(target) && typeof target.target === "string" && target.target.length > 0).filter(isRecord) : [config]
    const rates = entries.flatMap((entry) => {
      const rate = storedRate(entry, modelId, route)
      return rate ? [rate] : []
    })
    const first = rates[0]
    const sources = new Set(rates.map(({ source }) => source))
    const source = sources.size > 1 ? "mixed" : first?.source ?? "none"
    const expired = config.pricingDegraded === true && !isFreshTrueFoundryPricing(config.pricingVerifiedAt, now)
    const freshness = expired ? "expired" : config.pricingDegraded === true ? "cached" : rates.length ? "current" : "unknown"
    const result = { modelId, source, freshness } satisfies Pick<GatewayTrueFoundryModelPricing, "modelId" | "source" | "freshness">
    if (expired) return { ...result, status: "unpriced", reason: "cache_expired" }
    if (first && rates.length === (route ? targets.length : 1)) {
      if (rates.every(({ rate }) => isDeepStrictEqual(rate, first.rate))) return { ...result, status: "priced", reason: null }
      return { ...result, status: "target_dependent", reason: "different_rates" }
    }
    const unsupported = config.pricingSource === "private_unsupported" || entries.some((entry) => entry.pricingSource === "private_unsupported")
    return { ...result, status: "unpriced", reason: unsupported ? "private_unsupported" : route ? "route_unverified" : "rate_missing" }
  })
}

export function selectTrueFoundryModels<T extends { id: string }>(upstream: readonly T[], selectedModelIds: readonly string[] | null): T[] {
  if (selectedModelIds === null) return [...upstream]
  const picked = new Set(selectedModelIds)
  return upstream.filter((model) => picked.has(model.id))
}

export function trueFoundryCatalogProvider(provider: { settings: Record<string, unknown> }): ModelsDevProvider {
  const settings = readTrueFoundrySettings(provider.settings)
  return {
    id: TRUEFOUNDRY_PROVIDER_ID, name: TRUEFOUNDRY_PROVIDER_NAME, npm: TRUEFOUNDRY_NPM, env: [...TRUEFOUNDRY_ENV], doc: TRUEFOUNDRY_DOC_URL, api: null,
    config: { id: TRUEFOUNDRY_PROVIDER_ID, name: TRUEFOUNDRY_PROVIDER_NAME, npm: TRUEFOUNDRY_NPM, env: [...TRUEFOUNDRY_ENV], doc: TRUEFOUNDRY_DOC_URL },
    models: settings?.catalog.map((model) => servedTrueFoundryModel(model, settings.trackUsageCosts)) ?? [],
  }
}

export const TRUEFOUNDRY_ATTENTION_STATUSES = ["not_in_truefoundry", "user_inactive", "token_limit", "no_models", "error"] as const satisfies readonly GatewayTrueFoundryAttentionReason[]

function attentionReason(status: string): GatewayTrueFoundryAttentionReason | null {
  return TRUEFOUNDRY_ATTENTION_STATUSES.find((reason) => reason === status) ?? null
}

export type TrueFoundryStatusMember = {
  id: typeof MemberTable.$inferSelect.id
  name: string | null
  email: string | null
}

export type TrueFoundryStatusUserRow = {
  memberId: typeof GatewayTrueFoundryUserTable.$inferSelect.org_membership_id
  status: string
  message: string | null
  created: Date | null
}

export type TrueFoundryStatusPreloaded = {
  hasAdminKey: boolean
  userRows: readonly TrueFoundryStatusUserRow[]
  people?: readonly TrueFoundryStatusMember[]
  activeOpenWorkLimits?: GatewayTrueFoundryStatus["activeOpenWorkLimits"]
}

export function trueFoundryAttentionMemberIds(
  rows: readonly Pick<TrueFoundryStatusUserRow, "memberId" | "status">[],
): Array<typeof MemberTable.$inferSelect.id> {
  return rows.filter((row) => attentionReason(row.status) !== null).slice(0, 50).map((row) => row.memberId)
}

type Provider = typeof GatewayProviderTable.$inferSelect

export async function readTrueFoundryHardLimitScopes(reader: GatewayTx | typeof db | typeof db.$primary, organizationId: Provider["organization_id"], providerIds: Provider["id"][]) {
  return new Set((await readTrueFoundryLimitScopes(reader, organizationId, providerIds)).keys())
}
export async function readTrueFoundryLimitScopes(reader: GatewayTx | typeof db | typeof db.$primary, organizationId: Provider["organization_id"], providerIds: Provider["id"][]) {
  const policy = GatewayUsagePolicyTable
  const rows = await reader.selectDistinct({ id: policy.id, name: policy.name, providerId: policy.inferenceProviderId }).from(policy)
    .innerJoin(GatewayUsageLimitTable, eq(GatewayUsageLimitTable.policyId, policy.id))
    .innerJoin(GatewayUsageAssignmentTable, eq(GatewayUsageAssignmentTable.policyId, policy.id))
    .where(and(eq(policy.organizationId, organizationId), isNull(policy.archivedAt),
      or(isNull(policy.inferenceProviderId), inArray(policy.inferenceProviderId, providerIds))))
  const scopes = new Map<Provider["id"] | null, { id: string; name: string }[]>()
  for (const { providerId, id, name } of rows) {
    const existing = scopes.get(providerId)
    const entry = { id, name: name.trim() || (providerId === null ? "All-provider spending limit" : "TrueFoundry spending limit") }
    if (existing) existing.push(entry)
    else scopes.set(providerId, [entry])
  }
  return scopes
}

export async function readTrueFoundryOpenWorkLimits(provider: Pick<Provider, "id" | "organization_id">): Promise<GatewayTrueFoundryOpenWorkLimits> {
  const scopes = await readTrueFoundryLimitScopes(db, provider.organization_id, [provider.id])
  const providerPolicies = scopes.get(provider.id) ?? []
  const organizationPolicies = scopes.get(null) ?? []
  const policies: NonNullable<GatewayTrueFoundryOpenWorkLimits["policies"]> = []
  for (const [scope, entries] of [["provider", providerPolicies], ["organization", organizationPolicies]] as const) {
    if (policies.length >= 5) break
    const ordered = entries.sort((a, b) => a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id, "en"))
    policies.push(...ordered.slice(0, 5 - policies.length).map(({ name }) => ({ name, scope })))
  }
  return { provider: providerPolicies.length > 0, organization: organizationPolicies.length > 0,
    policies, totalCount: providerPolicies.length + organizationPolicies.length }
}

export async function trueFoundryStatus(
  provider: Pick<Provider, "id" | "organization_id" | "provider_id" | "settings">,
  primary = false,
  preloaded?: TrueFoundryStatusPreloaded,
): Promise<GatewayTrueFoundryStatus | undefined> {
  const settings = isTrueFoundryProviderId(provider.provider_id) ? readTrueFoundrySettings(provider.settings) : null
  if (!settings) return undefined
  const reader = primary ? db.$primary : db
  const hasAdminKey = preloaded
    ? preloaded.hasAdminKey
    : (await reader.select({ status: GatewayProviderCredentialTable.status }).from(GatewayProviderCredentialTable)
        .where(and(eq(GatewayProviderCredentialTable.gateway_provider_id, provider.id), eq(GatewayProviderCredentialTable.subject, TRUEFOUNDRY_ADMIN_CREDENTIAL_SUBJECT), isNull(GatewayProviderCredentialTable.org_membership_id))))[0]?.status === "active"
  const rows = preloaded
    ? preloaded.userRows
    : await reader.select({ memberId: GatewayTrueFoundryUserTable.org_membership_id, status: GatewayTrueFoundryUserTable.status, message: GatewayTrueFoundryUserTable.message, created: GatewayTrueFoundryUserTable.truefoundry_user_created })
        .from(GatewayTrueFoundryUserTable).where(eq(GatewayTrueFoundryUserTable.gateway_provider_id, provider.id))
  const attentionRows = rows.filter((row) => attentionReason(row.status) !== null)
  const people = preloaded?.people !== undefined
    ? preloaded.people
    : attentionRows.length
      ? await reader.select({ id: MemberTable.id, name: AuthUserTable.name, email: AuthUserTable.email }).from(MemberTable)
          .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId)).where(inArray(MemberTable.id, attentionRows.slice(0, 50).map((row) => row.memberId)))
      : []
  const limitScopes = preloaded?.activeOpenWorkLimits ? null : await readTrueFoundryLimitScopes(reader, provider.organization_id, [provider.id])
  return {
    controlPlaneUrl: settings.controlPlaneUrl,
    gatewayBaseUrl: typeof provider.settings.upstreamBaseUrl === "string" ? provider.settings.upstreamBaseUrl : null,
    createMissingUsers: settings.createMissingUsers,
    trackUsageCosts: settings.trackUsageCosts,
    budgetAuthority: settings.budgetAuthority,
    activeOpenWorkLimits: preloaded?.activeOpenWorkLimits ?? { provider: limitScopes?.has(provider.id) === true, organization: limitScopes?.has(null) === true },
    hasAdminKey,
    lastSyncedAt: settings.lastSyncedAt,
    lastSyncError: settings.lastSyncError,
    discoveryWarning: settings.discoveryWarning,
    modelCount: settings.catalog.length,
    availableModels: trueFoundryUpstreamModels(settings).map((model) => ({ id: model.id, name: model.name })),
    selectedModelIds: settings.selectedModelIds,
    activeMemberCount: rows.filter((row) => row.status === "active").length,
    createdUserCount: rows.filter((row) => row.created !== null && row.status !== "revoked").length,
    attentionCount: attentionRows.length,
    attention: attentionRows.slice(0, 50).flatMap((row) => {
      const person = people.find((entry) => entry.id === row.memberId)
      const reason = attentionReason(row.status)
      return person && reason ? [{ memberId: row.memberId, name: person.name, email: person.email, reason, message: row.message }] : []
    }),
  }
}
