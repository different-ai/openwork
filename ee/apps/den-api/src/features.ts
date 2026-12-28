import {
  readFeatures,
  readOrganizationFeatureOverridesForMany,
  readOrganizationMemberFeatureOverrides,
  setFeatureRollout,
  setMemberFeatureOverrides,
  setOrganizationFeatureOverrides,
  type FeatureDatabase,
} from "@openwork-ee/den-db/organization-features"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { eq } from "@openwork-ee/den-db/drizzle"
import { OrganizationTable } from "@openwork-ee/den-db/schema"
import { featureAvailableOn, mapFeatures, resolveFeatures, type FeatureKey, type FeatureMap } from "@openwork/features"
import type { MiddlewareHandler } from "hono"
import { cache } from "./cache.js"
import { db } from "./db.js"
import { env } from "./env.js"
import { createFeatureCache } from "./feature-cache.js"
import { appLogger } from "./observability/logger.js"
import { markFeaturesUsed } from "./feature-usage.js"
import { shouldReadFromPrimary } from "./read-routing.js"
import { requestRead } from "./request-reads.js"
import type { OrganizationContextVariables } from "./middleware/organization-context.js"

export type { FeatureKey, FeatureMap }

type ReadOptions = {
  userId?: string
  database?: FeatureDatabase
  lock?: "share"
}

export async function readOrganizationForAuthorization(organizationId: string) {
  const id = normalizeDenTypeId("organization", organizationId)
  const load = async () => {
    const [organization] = await db.select().from(OrganizationTable)
      .where(eq(OrganizationTable.id, id))
      .limit(1)
    return organization ?? null
  }
  const primary = shouldReadFromPrimary()
  const organization = await requestRead(
    `organization-auth:${primary ? "primary" : "cached"}:${id}`,
    () => primary ? load() : cache.org.record(id, load),
  )
  return organization ? { organization } : null
}

export async function getOrganizationFeatures(organizationId: string, options: ReadOptions = {}): Promise<FeatureMap> {
  if (options.database || options.lock) {
    const features = await readFeatures(options.database ?? db, organizationId, env.features, { lock: options.lock, userId: options.userId })
    if (!options.userId) return features
    const organization = await readFeatures(options.database ?? db, organizationId, env.features, { lock: options.lock })
    return { ...features, bedrockGuardrails: organization.bedrockGuardrails, extensionRuntime: organization.extensionRuntime }
  }
  return (await getOrganizationFeatureContext(organizationId, options.userId)).features
}

async function getOrganizationFeatureContext(organizationId: string, userId?: string) {
  const id = normalizeDenTypeId("organization", organizationId)
  const user = userId ? normalizeDenTypeId("user", userId) : undefined
  const { rollouts, overrides, memberOverrides } = await cache.features.state(id, user)
  const organization = { ...env.features, rollouts, overrides }
  const organizationFeatures = resolveFeatures(organization)
  return {
    features: { ...resolveFeatures({ ...organization, memberOverrides }), bedrockGuardrails: organizationFeatures.bedrockGuardrails,
      extensionRuntime: organizationFeatures.extensionRuntime },
  }
}

export async function organizationFeatureEnabled(organizationId: string, key: FeatureKey, options: ReadOptions = {}): Promise<boolean> {
  if (!featureAvailableOn(key, env.features.deployment)) return false
  return (await getOrganizationFeatures(organizationId, options))[key]
}

const logger = appLogger.child({ component: "features" })
const organizationPolicyFeatures = createFeatureCache<string, Awaited<ReturnType<typeof getOrganizationFeatureContext>> | undefined>({
  lookup: (key: string) => {
    const [organizationId, userId] = key.split(":")
    return getOrganizationFeatureContext(organizationId, userId || undefined)
  },
  onError: (key, error) => logger.warn("Organization feature lookup failed", { organization_id: key.split(":")[0], error }),
  fallback: undefined,
  maxEntries: 2048,
  ttlMs: 5000,
})

export async function cachedOrganizationFeatureEnabled(organizationId: string, key: "personalAgents", options?: { userId?: string }): Promise<boolean> {
  if (!featureAvailableOn(key, env.features.deployment)) return false
  const context = await organizationPolicyFeatures.get(`${organizationId}:${options?.userId ?? ""}`)
  return context?.features[key] ?? false
}

const unavailableOrganizationFeatures = { features: mapFeatures(() => false) }

export async function cachedOrganizationFeatureContext(organizationId: string, userId: string) {
  return await organizationPolicyFeatures.get(`${organizationId}:${userId}`) ?? unavailableOrganizationFeatures
}

export async function getOrganizationFeaturesByMember(organizationId: string): Promise<{ organization: FeatureMap; forMember(memberId: string): FeatureMap }> {
  const id = normalizeDenTypeId("organization", organizationId)
  const [{ rollouts, overrides }, memberOverrides] = await Promise.all([
    cache.features.state(id),
    readOrganizationMemberFeatureOverrides(db, id),
  ])
  const organization = resolveFeatures({ ...env.features, rollouts, overrides })
  return {
    organization,
    forMember(memberId) {
      const own = memberOverrides.get(normalizeDenTypeId("member", memberId))
      return own ? { ...resolveFeatures({ ...env.features, rollouts, overrides, memberOverrides: own }), bedrockGuardrails: organization.bedrockGuardrails,
        extensionRuntime: organization.extensionRuntime } : organization
    },
  }
}

export async function getFeaturesForOrganizations(organizationIds: readonly string[]): Promise<Map<string, FeatureMap>> {
  const result = new Map<string, FeatureMap>()
  if (organizationIds.length === 0) return result
  const [rollouts, overrides] = await Promise.all([
    cache.features.rollouts(),
    readOrganizationFeatureOverridesForMany(db, [...organizationIds]),
  ])
  for (const organizationId of organizationIds) {
    result.set(organizationId, resolveFeatures({ ...env.features, rollouts, overrides: overrides.get(organizationId) ?? {} }))
  }
  return result
}

export async function deploymentFeatureEnabled(key: FeatureKey): Promise<boolean> {
  return resolveFeatures({ ...env.features, rollouts: await cache.features.rollouts(), overrides: {} })[key]
}

export async function updateFeatureRollout(input: Parameters<typeof setFeatureRollout>[1]) {
  try {
    return await setFeatureRollout(db, input)
  } finally {
    await cache.features.invalidate()
    organizationPolicyFeatures.invalidate()
  }
}

export async function updateOrganizationFeatureOverrides(input: Parameters<typeof setOrganizationFeatureOverrides>[1]) {
  try {
    return await setOrganizationFeatureOverrides(db, input)
  } finally {
    await cache.features.invalidate()
    organizationPolicyFeatures.invalidate()
  }
}

export async function updateMemberFeatureOverrides(input: Parameters<typeof setMemberFeatureOverrides>[1]) {
  try {
    return await setMemberFeatureOverrides(db, input)
  } finally {
    await cache.features.invalidate()
    organizationPolicyFeatures.invalidate()
  }
}

export function requireCloudDeployment(feature: "adminComputerSetup" | "computerGrants" | "toolActivityHistory", message?: string): MiddlewareHandler<{ Variables: Partial<OrganizationContextVariables> }> {
  return async (c, next) => {
    if (!c.get("organizationContext")) return c.json({ error: "organization_not_found" }, 404)
    if (env.features.deployment !== "cloud") return c.json({ error: "feature_disabled", feature, ...(message ? { message } : {}) }, 404)
    await next()
  }
}

export function requireFeature(key: FeatureKey, message?: string): MiddlewareHandler<{ Variables: Partial<OrganizationContextVariables> }> {
  return async (c, next) => {
    const payload = c.get("organizationContext")
    if (!payload) return c.json({ error: "organization_not_found" }, 404)
    if (!payload.features[key]) return c.json({ error: "feature_disabled", feature: key, ...(message ? { message } : {}) }, 404)
    markFeaturesUsed({ organizationId: payload.organization.id, memberId: payload.currentMember.id, keys: [key] })
    await next()
  }
}

export function requireAnyFeature(keys: readonly [FeatureKey, ...FeatureKey[]]): MiddlewareHandler<{ Variables: Partial<OrganizationContextVariables> }> {
  return async (c, next) => {
    const payload = c.get("organizationContext")
    if (!payload) return c.json({ error: "organization_not_found" }, 404)
    const used = keys.filter((key) => payload.features[key])
    if (used.length === 0) return c.json({ error: "feature_disabled", feature: keys[0] }, 404)
    markFeaturesUsed({ organizationId: payload.organization.id, memberId: payload.currentMember.id, keys: used })
    await next()
  }
}
