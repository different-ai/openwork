import { peopleMemberCondition } from "./setup-agent-members.js"
import { asc, and, eq, gt, isNull } from "@openwork-ee/den-db/drizzle"
import { readFeatureRollouts, readMemberFeatureOverrides, readOrganizationFeatureOverrides, readMembersWithFeatureOverrides, type FeatureDatabase } from "@openwork-ee/den-db/organization-features"
import { AuthSessionTable, AuthUserTable, InvitationTable, MemberTable, OAuthConsentTable, OrganizationTable, TeamTable } from "@openwork-ee/den-db/schema"
import { isFeatureKey, type FeatureOverrides, type FeatureRollouts } from "@openwork/features"
import { normalizeDenTypeId, type DenTypeId, type DenTypeIdName } from "@openwork-ee/utils/typeid"
import { createHash } from "node:crypto"
import Redis from "ioredis"
import { z } from "zod"
import { db } from "./db.js"
import { env } from "./env.js"
import { appLogger } from "./observability/logger.js"
import { createBoundedTtlCache } from "./feature-cache.js"
import { bumpGeneration, readManyThroughGeneration, readThroughGeneration, type GenerationCacheEntry } from "./generation-cache.js"
import { roleIncludesOwner } from "./organization-member-guards.js"
import { deploymentServiceReadinessSchema, type DeploymentServiceReadiness } from "@openwork/types/den/service-readiness"
import { sessionRefreshDue } from "./session-security-settings.js"
import { isSessionTokenDigest, sessionTokenDigest, sessionTokenMatches, storedSessionTokenDigest } from "./session-token.js"

type OrgId = typeof OrganizationTable.$inferSelect.id
type MemberId = typeof MemberTable.$inferSelect.id
type UserId = typeof AuthUserTable.$inferSelect.id
type OAuthConsentId = typeof OAuthConsentTable.$inferSelect.id

type CacheParent = "auth" | "features" | "org"
type CacheChild = "generation" | "inventory-generation" | "provider-inventory-generation" | "grant" | "grant-revoked" | "sign-in" | "sign-in-revoked" | "member" | "member-admin-teams" | "member-overrides" | "member-revoked" | "members" | "member-teams" | "overrides" | "record" | "rollouts" | "runner-standing" | "session" | "session-id" | "session-revoked" | "session-id-revoked" | "sso-required"

type CacheKeyInput = {
  parent: CacheParent
  child: CacheChild
  id: string
}

type CacheRedisClient = {
  status?: string
  connect?(): Promise<unknown>
  get(key: string): Promise<string | null>
  set(key: string, value: string, mode: "EX", ttl: number): Promise<unknown>
  del(...keys: string[]): Promise<unknown>
  mget?(...keys: string[]): Promise<Array<string | null>>
  eval?(script: string, numberOfKeys: number, ...args: Array<string | number>): Promise<unknown>
  scan?(cursor: string, mode: "MATCH", pattern: string, countMode: "COUNT", count: number): Promise<[string, string[]]>
}

type CacheResult<T> = {
  value: T
  source: "cache" | "loader"
}

export type CachedAuthSession = {
  session: {
    id: DenTypeId<"session">
    token: string
    userId: DenTypeId<"user">
    activeOrganizationId: DenTypeId<"organization"> | null
    activeTeamId: DenTypeId<"team"> | null
    expiresAt: Date
    createdAt: Date
    updatedAt: Date
    ipAddress: string | null
    userAgent: string | null
  }
  user: {
    id: DenTypeId<"user">
    name: string
    email: string
    emailVerified: boolean
    image: string | null
    createdAt: Date
    updatedAt: Date
  }
}

export type CachedOrgMembership = {
  id: MemberId
  role: string
  isOwner: boolean
  createdAt?: Date
  joinedAt?: Date | null
  openworkWeb?: boolean
}

export type CachedOrganizationRecord = typeof OrganizationTable.$inferSelect

export type CachedAdminTeam = {
  id: string
  name: string
}

export type CachedSsoAccessBlock = {
  organizationId: string
  organizationSlug: string
  organizationName: string
  signInPath: string
}

export type CachedRunnerStanding = "active" | "inactive" | "disconnected"

export type CachedOrgMember = {
  id: MemberId
  userId: UserId | null
  inviteId: typeof InvitationTable.$inferSelect.id | null
  role: string
  createdAt: Date
  joinedAt: Date | null
  isOwner: boolean
  openworkWeb: boolean
  user: {
    id: UserId | MemberId
    email: string
    name: string
    image: string | null
  }
}

type CachedMemberTeam = Pick<typeof TeamTable.$inferSelect, "id" | "name" | "organizationId" | "createdAt" | "updatedAt">

function parseCachedMemberTeams(raw: string | null): CachedMemberTeam[] | null {
  if (!raw) return null
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return null }
  if (!Array.isArray(parsed)) return null
  const teams: CachedMemberTeam[] = []
  for (const value of parsed) {
    if (!isRecord(value)) return null
    const id = readDenId("team", value.id)
    const organizationId = readDenId("organization", value.organizationId)
    const name = readString(value.name)
    const createdAt = readDate(value.createdAt)
    const updatedAt = readDate(value.updatedAt)
    if (!id || !organizationId || name === null || !createdAt || !updatedAt) return null
    teams.push({ id, organizationId, name, createdAt, updatedAt })
  }
  return teams
}

async function getMemberTeams(input: {
  organizationId: OrgId
  memberId: MemberId
  revision: () => Promise<string | null>
  enabled: () => Promise<boolean>
  load: () => Promise<CachedMemberTeam[]>
}) {
  if (!readyRedisForRead() || !await input.enabled()) return input.load()
  const revision = await input.revision()
  if (revision === null) return []
  return getOrSet({
    parent: "org",
    child: "member-teams",
    id: `${input.organizationId}:${revision}:${input.memberId}`,
    ttlSeconds: DEFAULT_CACHE_TTL_SECONDS,
    parse: parseCachedMemberTeams,
    load: input.load,
  })
}

function parseCachedAdminTeams(raw: string | null): CachedAdminTeam[] | null {
  if (!raw) return null
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return null }
  if (!Array.isArray(parsed)) return null
  const teams: CachedAdminTeam[] = []
  for (const value of parsed) {
    if (!isRecord(value)) return null
    const id = readString(value.id)
    const name = readString(value.name)
    if (!id || name === null) return null
    teams.push({ id, name })
  }
  return teams
}

async function getMemberAdminTeams(input: {
  organizationId: OrgId
  memberId: MemberId
  revision: string | null
  load: () => Promise<CachedAdminTeam[]>
}) {
  if (!readyRedisForRead() || !input.revision) return input.load()
  return getOrSet({
    parent: "org",
    child: "member-admin-teams",
    id: `${input.organizationId}:${input.revision}:${input.memberId}`,
    ttlSeconds: DEFAULT_CACHE_TTL_SECONDS,
    parse: parseCachedAdminTeams,
    load: input.load,
  })
}

function parseCachedOrganizationRecord(raw: string | null): { organization: CachedOrganizationRecord | null } | null {
  if (!raw) return null
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return null }
  if (!isRecord(parsed)) return null
  if (parsed.organization === null) return { organization: null }
  const value = parsed.organization
  if (!isRecord(value)) return null
  const id = readDenId("organization", value.id)
  const name = readString(value.name)
  const slug = readString(value.slug)
  const teamMembershipRevision = readString(value.teamMembershipRevision)
  const createdAt = readDate(value.createdAt)
  const updatedAt = readDate(value.updatedAt)
  if (!id || name === null || slug === null || !teamMembershipRevision || !createdAt || !updatedAt) return null
  const allowedEmailDomains = value.allowedEmailDomains === null || value.allowedEmailDomains === undefined
    ? null
    : Array.isArray(value.allowedEmailDomains) && value.allowedEmailDomains.every((entry): entry is string => typeof entry === "string")
      ? value.allowedEmailDomains
      : undefined
  if (allowedEmailDomains === undefined) return null
  const metadata = value.metadata === null || value.metadata === undefined
    ? null
    : isRecord(value.metadata) && !Array.isArray(value.metadata)
      ? value.metadata
      : undefined
  if (metadata === undefined) return null
  if (!isRecord(value.desktopAppRestrictions) || Array.isArray(value.desktopAppRestrictions)) return null
  const rawRestrictions = value.desktopAppRestrictions
  const readOptionalBool = (candidate: unknown) => candidate === undefined ? undefined : typeof candidate === "boolean" ? candidate : null
  const disallowNonCloudModels = readOptionalBool(rawRestrictions.disallowNonCloudModels)
  const blockZenModel = readOptionalBool(rawRestrictions.blockZenModel)
  const blockMultipleWorkspaces = readOptionalBool(rawRestrictions.blockMultipleWorkspaces)
  if (disallowNonCloudModels === null || blockZenModel === null || blockMultipleWorkspaces === null) return null
  const desktopAppRestrictions = {
    ...(disallowNonCloudModels !== undefined ? { disallowNonCloudModels } : {}),
    ...(blockZenModel !== undefined ? { blockZenModel } : {}),
    ...(blockMultipleWorkspaces !== undefined ? { blockMultipleWorkspaces } : {}),
  }
  return {
    organization: {
      id,
      name,
      slug,
      logo: readNullableString(value.logo),
      allowedEmailDomains,
      desktopAppRestrictions,
      metadata,
      teamMembershipRevision,
      createdAt,
      updatedAt,
    },
  }
}

async function getOrganizationRecord(
  organizationId: OrgId,
  load: () => Promise<CachedOrganizationRecord | null>,
): Promise<CachedOrganizationRecord | null> {
  const redis = readyRedisForRead()
  if (!redis) return load()
  const result = await readThroughGeneration<{ organization: CachedOrganizationRecord | null }>({
    redis,
    generationKey: inventoryGenerationKey(organizationId),
    ttlSeconds: DEFAULT_CACHE_TTL_SECONDS,
    entryKey: (generation) => cacheKey({ parent: "org", child: "record", id: `${generation}:${organizationId}` }),
    parse: parseCachedOrganizationRecord,
    load: async () => ({ organization: await load() }),
    onError: (stage, error) => console.error(`openwork_cache_${stage}_failed`, { cacheParent: "org", cacheChild: "record", id: organizationId, error }),
  })
  return result.organization
}

function parseCachedSsoRequired(raw: string | null): { block: CachedSsoAccessBlock | null } | null {
  if (!raw) return null
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return null }
  if (!isRecord(parsed)) return null
  if (parsed.block === null) return { block: null }
  const block = parsed.block
  if (!isRecord(block)) return null
  const organizationId = readString(block.organizationId)
  const organizationSlug = readString(block.organizationSlug)
  const organizationName = readString(block.organizationName)
  const signInPath = readString(block.signInPath)
  if (!organizationId || !organizationSlug || organizationName === null || !signInPath) return null
  return { block: { organizationId, organizationSlug, organizationName, signInPath } }
}

async function getOrgSsoRequired(
  organizationId: OrgId,
  load: () => Promise<CachedSsoAccessBlock | null>,
): Promise<CachedSsoAccessBlock | null> {
  const redis = readyRedisForRead()
  if (!redis) return load()
  const result = await readThroughGeneration<{ block: CachedSsoAccessBlock | null }>({
    redis,
    generationKey: inventoryGenerationKey(organizationId),
    ttlSeconds: DEFAULT_CACHE_TTL_SECONDS,
    entryKey: (generation) => cacheKey({ parent: "org", child: "sso-required", id: `${generation}:${organizationId}` }),
    parse: parseCachedSsoRequired,
    load: async () => ({ block: await load() }),
    onError: (stage, error) => console.error(`openwork_cache_${stage}_failed`, { cacheParent: "org", cacheChild: "sso-required", id: organizationId, error }),
  })
  return result.block
}

const RUNNER_STANDING_CACHE_TTL_SECONDS = 30

function runnerStandingCacheId(input: { organizationId: string; ownerMemberId: string; runnerId: string }) {
  return `${input.organizationId}:${input.ownerMemberId}:${hashCacheId(input.runnerId)}`
}

function parseCachedRunnerStanding(raw: string | null): CachedRunnerStanding | null {
  if (!raw) return null
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return null }
  return parsed === "active" || parsed === "inactive" || parsed === "disconnected" ? parsed : null
}

async function getRunnerStanding(input: {
  organizationId: string
  ownerMemberId: string
  runnerId: string
  load: () => Promise<CachedRunnerStanding>
}): Promise<CachedRunnerStanding> {
  if (!readyRedisForRead()) return input.load()
  return getOrSet({
    parent: "org",
    child: "runner-standing",
    id: runnerStandingCacheId(input),
    ttlSeconds: RUNNER_STANDING_CACHE_TTL_SECONDS,
    parse: parseCachedRunnerStanding,
    load: input.load,
  })
}

async function invalidateRunnerStanding(input: { organizationId: string; ownerMemberId: string; runnerId?: string }) {
  try {
    if (input.runnerId) {
      await activeRedisClient?.del(cacheKey({ parent: "org", child: "runner-standing", id: runnerStandingCacheId({ ...input, runnerId: input.runnerId }) }))
      return
    }
    await deleteByPrefix(cacheKey({ parent: "org", child: "runner-standing", id: `${input.organizationId}:${input.ownerMemberId}:` }))
  } catch (error) {
    console.error("openwork_cache_delete_failed", { cacheParent: "org", cacheChild: "runner-standing", id: input.organizationId, error })
  }
}

async function invalidateOrgRunnerStandings(organizationId: string) {
  try {
    await deleteByPrefix(cacheKey({ parent: "org", child: "runner-standing", id: `${organizationId}:` }))
  } catch (error) {
    console.error("openwork_cache_delete_failed", { cacheParent: "org", cacheChild: "runner-standing", id: organizationId, error })
  }
}

const DEFAULT_CACHE_TTL_SECONDS = 60
const ORG_CACHE_TTL_SECONDS = 5 * 60
const AUTH_SESSION_MAX_TTL_SECONDS = 60 * 60
export const LOCAL_FEATURE_CACHE_TTL_MS = 10_000
export const LOCAL_FEATURE_CACHE_MAX_ENTRIES = 2_048
export const CACHE_REDIS_OPTIONS = {
  lazyConnect: true,
  enableOfflineQueue: true,
  maxRetriesPerRequest: 2,
  connectTimeout: 2_000,
  commandTimeout: 2_000,
} as const
export type RedisCacheConfigSummary =
  | {
      enabled: false
    }
  | {
      enabled: true
      scheme: "redis" | "rediss" | null
      host: string | null
      port: number | null
      tls: boolean
    }

export function describeRedisCacheConfig(redisUrl: string | null | undefined): RedisCacheConfigSummary {
  const trimmed = redisUrl?.trim()
  if (!trimmed) return { enabled: false }
  try {
    const parsed = new URL(trimmed)
    const scheme = parsed.protocol === "rediss:" ? "rediss" : parsed.protocol === "redis:" ? "redis" : null
    const parsedPort = parsed.port ? Number(parsed.port) : scheme ? 6379 : null
    return {
      enabled: true,
      scheme,
      host: parsed.hostname || null,
      port: parsedPort !== null && Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : null,
      tls: scheme === "rediss",
    }
  } catch {
    return {
      enabled: true,
      scheme: null,
      host: null,
      port: null,
      tls: false,
    }
  }
}

const redisClient = env.databaseRedisUrl
  ? new Redis(env.databaseRedisUrl, CACHE_REDIS_OPTIONS)
  : null

const redisConfigSummary = describeRedisCacheConfig(env.databaseRedisUrl)

redisClient?.once("ready", () => {
  appLogger.info("redis cache connected", {
    component: "cache",
    ...(redisConfigSummary.enabled ? {
      scheme: redisConfigSummary.scheme,
      host: redisConfigSummary.host,
      port: redisConfigSummary.port,
      tls: redisConfigSummary.tls,
    } : {}),
  })
})

redisClient?.on("error", (error) => {
  console.error("openwork_cache_redis_error", error)
})

let activeRedisClient: CacheRedisClient | null = redisClient
let activeCacheNow = Date.now
let activeOrgMembersLoader = loadOrgMembers
let activeOrgMembershipLoader = loadOrgMembership
let activeAuthSessionLoader = loadAuthSession
let activeAuthSessionIdLoader = loadActiveSessionId
let activeAuthGrantLoader = loadActiveGrant
let activeFeatureRolloutsLoader = () => readCachedFeatures(readFeatureRollouts)
let activeOrganizationFeatureOverridesLoader = (organizationId: OrgId) =>
  readCachedFeatures((database) => readOrganizationFeatureOverrides(database, organizationId))
let activeMembersWithFeatureOverridesLoader = () => readCachedFeatures(readMembersWithFeatureOverrides)
let activeMemberFeatureOverridesLoader = (organizationId: OrgId, userId: UserId) =>
  readCachedFeatures((database) => readMemberFeatureOverrides(database, organizationId, userId))

function readyRedisForRead(): CacheRedisClient | null {
  const redis = activeRedisClient
  if (!redis) return null
  if (redis.status === undefined || redis.status === "ready") return redis
  if (redis.status === "wait" && redis.connect) {
    void redis.connect().catch(() => {})
  }
  return null
}

function cachedLoaderDb() {
  return activeRedisClient ? db.$primary : db
}

function readCachedFeatures<T>(read: (database: FeatureDatabase) => Promise<T>): Promise<T> {
  return read(cachedLoaderDb())
}

function cacheKey(input: CacheKeyInput) {
  return `cache:${input.parent}:${input.child}:${input.id}`
}

function hashCacheId(id: string) {
  return createHash("sha256").update(id).digest("hex").slice(0, 12)
}

function cacheLogDetails(input: CacheKeyInput) {
  return input.parent === "auth" && (input.child === "session" || input.child === "session-revoked")
    ? { cacheParent: input.parent, cacheChild: input.child, idHash: hashCacheId(input.id) }
    : { cacheParent: input.parent, cacheChild: input.child, id: input.id }
}

async function setUnlessRevoked(input: {
  redis: CacheRedisClient
  key: string
  revokedKey: string
  value: string
  ttlSeconds: number
}) {
  if (input.redis.eval) {
    const result = await input.redis.eval(
      "if redis.call('exists', KEYS[2]) == 1 then return 0 else redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2]) return 1 end",
      2,
      input.key,
      input.revokedKey,
      input.value,
      input.ttlSeconds,
    )
    return result === 1
  }

  if (await input.redis.get(input.revokedKey)) {
    return false
  }
  await input.redis.set(input.key, input.value, "EX", input.ttlSeconds)
  if (await input.redis.get(input.revokedKey)) {
    await input.redis.del(input.key)
    return false
  }
  return true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function readString(value: unknown) {
  return typeof value === "string" ? value : null
}

function readNullableString(value: unknown) {
  return value === null || value === undefined ? null : readString(value)
}

function readDate(value: unknown) {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value
  }
  if (typeof value !== "string" && typeof value !== "number") {
    return null
  }
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date : null
}

function readDenId<TName extends DenTypeIdName>(name: TName, value: unknown) {
  const id = readString(value)
  if (!id) {
    return null
  }
  try {
    return normalizeDenTypeId(name, id)
  } catch {
    return null
  }
}

function readNullableDenId<TName extends DenTypeIdName>(name: TName, value: unknown) {
  return value === null || value === undefined ? null : readDenId(name, value)
}

function getInvitedMemberName(email: string) {
  return email.slice(0, email.indexOf("@")) || "Invited member"
}

function parseCachedOrgMember(value: unknown): CachedOrgMember | null {
  if (!isRecord(value) || !isRecord(value.user)) {
    return null
  }

  const id = readDenId("member", value.id)
  const userId = readNullableDenId("user", value.userId)
  const inviteId = readNullableDenId("invitation", value.inviteId)
  const role = readString(value.role)
  const createdAt = readDate(value.createdAt)
  const joinedAt = value.joinedAt === null || value.joinedAt === undefined ? null : readDate(value.joinedAt)
  const userIdValue = readDenId("user", value.user.id) ?? readDenId("member", value.user.id)
  const email = readString(value.user.email)
  const name = readString(value.user.name)
  if (!id || !role || !createdAt || joinedAt === undefined || typeof value.openworkWeb !== "boolean" || !userIdValue || !email || !name) {
    return null
  }

  return {
    id,
    userId,
    inviteId,
    role,
    createdAt,
    joinedAt,
    isOwner: typeof value.isOwner === "boolean" ? value.isOwner : roleIncludesOwner(role),
    openworkWeb: value.openworkWeb,
    user: {
      id: userIdValue,
      email,
      name,
      image: readNullableString(value.user.image),
    },
  }
}

function parseCachedOrgMembers(raw: string | null) {
  if (!raw) {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }

  if (!Array.isArray(parsed)) {
    return null
  }

  const members = parsed.map(parseCachedOrgMember)
  return members.every((member) => member !== null) ? members : null
}

function parseCachedOrgMembership(raw: string | null): CachedOrgMembership | null {
  if (!raw) {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(parsed)) {
    return null
  }

  const id = readDenId("member", parsed.id)
  const role = readString(parsed.role)
  const isOwner = typeof parsed.isOwner === "boolean" ? parsed.isOwner : null
  if (!id || !role || isOwner === null) {
    return null
  }
  const createdAt = parsed.createdAt === undefined ? undefined : readDate(parsed.createdAt) ?? undefined
  const joinedAt = parsed.joinedAt === undefined
    ? undefined
    : parsed.joinedAt === null
      ? null
      : readDate(parsed.joinedAt) ?? undefined
  const openworkWeb = typeof parsed.openworkWeb === "boolean" ? parsed.openworkWeb : undefined
  return {
    id,
    role,
    isOwner,
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(joinedAt !== undefined ? { joinedAt } : {}),
    ...(openworkWeb !== undefined ? { openworkWeb } : {}),
  }
}

function parseJsonRecord(raw: string | null): Record<string, unknown> | null {
  if (!raw) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  return isRecord(parsed) && !Array.isArray(parsed) ? parsed : null
}

function parseCachedFeatureRollouts(raw: string | null): FeatureRollouts | null {
  const parsed = parseJsonRecord(raw)
  if (!parsed) {
    return null
  }
  const rollouts: FeatureRollouts = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (!isRecord(value) || typeof value.enabled !== "boolean" || typeof value.killed !== "boolean") {
      return null
    }
    if (isFeatureKey(key)) rollouts[key] = { enabled: value.enabled, killed: value.killed }
  }
  return rollouts
}

function parseCachedStringList(raw: string | null): string[] | null {
  if (!raw) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) && parsed.every((id) => typeof id === "string") ? parsed : null
  } catch {
    return null
  }
}

function parseCachedFeatureOverrides(raw: string | null): FeatureOverrides | null {
  const parsed = parseJsonRecord(raw)
  if (!parsed) {
    return null
  }
  const overrides: FeatureOverrides = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "boolean") {
      return null
    }
    if (isFeatureKey(key)) overrides[key] = value
  }
  return overrides
}

function parseCachedActiveSessionId(raw: string | null) {
  if (!raw) {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(parsed)) {
    return null
  }

  const id = readDenId("session", parsed.id)
  const expiresAt = readDate(parsed.expiresAt)
  return id && expiresAt && expiresAt > new Date() ? { id, expiresAt } : null
}

function parseCachedActiveGrant(raw: string | null) {
  if (!raw) {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(parsed)) {
    return null
  }

  const id = readDenId("oauthConsent", parsed.id)
  return id ? { id } : null
}

function parseCachedAuthSession(raw: string | null, now: Date, token: string): CachedAuthSession | null {
  if (!raw) {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(parsed) || !isRecord(parsed.session) || !isRecord(parsed.user)) {
    return null
  }

  const session = parsed.session
  const user = parsed.user
  const id = readDenId("session", session.id)
  const userId = readDenId("user", session.userId)
  const expiresAt = readDate(session.expiresAt)
  const createdAt = readDate(session.createdAt)
  const updatedAt = readDate(session.updatedAt)
  const normalizedUserId = readDenId("user", user.id)
  const name = readString(user.name)
  const email = readString(user.email)
  const emailVerified = typeof user.emailVerified === "boolean" ? user.emailVerified : null
  const userCreatedAt = readDate(user.createdAt)
  const userUpdatedAt = readDate(user.updatedAt)
  if (!id || !token || !userId || !expiresAt || expiresAt <= now || !createdAt || !updatedAt
    || !normalizedUserId || !name || !email || emailVerified === null || !userCreatedAt || !userUpdatedAt) {
    return null
  }

  return {
    session: {
      id,
      token,
      userId,
      activeOrganizationId: readNullableDenId("organization", session.activeOrganizationId),
      activeTeamId: readNullableDenId("team", session.activeTeamId),
      expiresAt,
      createdAt,
      updatedAt,
      ipAddress: readNullableString(session.ipAddress),
      userAgent: readNullableString(session.userAgent),
    },
    user: {
      id: normalizedUserId,
      name,
      email,
      emailVerified,
      image: readNullableString(user.image),
      createdAt: userCreatedAt,
      updatedAt: userUpdatedAt,
    },
  }
}

async function getOrSet<T>(input: {
  parent: CacheParent
  child: CacheChild
  id: string
  ttlSeconds?: number
  parse: (raw: string | null) => T | null
  load: () => Promise<T>
}) {
  const redis = readyRedisForRead()
  if (!redis) {
    return input.load()
  }

  const key = cacheKey(input)
  try {
    const cached = input.parse(await redis.get(key))
    if (cached) {
      return cached
    }
  } catch (error) {
    console.error("openwork_cache_get_failed", { key, error })
  }

  const loaded = await input.load()
  try {
    await redis.set(key, JSON.stringify(loaded), "EX", input.ttlSeconds ?? DEFAULT_CACHE_TTL_SECONDS)
  } catch (error) {
    console.error("openwork_cache_set_failed", { key, error })
  }
  return loaded
}

async function loadOrgMembers(organizationId: OrgId): Promise<CachedOrgMember[]> {
  const members = await cachedLoaderDb()
    .select({
      id: MemberTable.id,
      userId: MemberTable.userId,
      inviteId: MemberTable.inviteId,
      role: MemberTable.role,
      createdAt: MemberTable.createdAt,
      joinedAt: MemberTable.joinedAt,
      openworkWeb: MemberTable.openworkWeb,
      user: {
        id: AuthUserTable.id,
        email: AuthUserTable.email,
        name: AuthUserTable.name,
        image: AuthUserTable.image,
      },
      invitation: {
        email: InvitationTable.email,
      },
    })
    .from(MemberTable)
    .leftJoin(AuthUserTable, eq(MemberTable.userId, AuthUserTable.id))
    .leftJoin(InvitationTable, eq(MemberTable.inviteId, InvitationTable.id))
    .where(and(eq(MemberTable.organizationId, organizationId), peopleMemberCondition()))
    .orderBy(asc(MemberTable.createdAt))

  return members.map((member) => {
    const email = member.user?.email ?? member.invitation?.email ?? "invited@example.com"
    const name = member.user?.name ?? getInvitedMemberName(email)
    return {
      id: member.id,
      userId: member.userId,
      inviteId: member.inviteId,
      role: member.role,
      createdAt: member.createdAt,
      joinedAt: member.joinedAt,
      isOwner: roleIncludesOwner(member.role),
      openworkWeb: member.openworkWeb,
      user: {
        id: member.user?.id ?? member.id,
        email,
        name,
        image: member.user?.image ?? null,
      },
    }
  })
}

async function hashLegacySessionToken(sessionId: DenTypeId<"session">, token: string) {
  try {
    await db
      .update(AuthSessionTable)
      .set({ token: sessionTokenDigest(token) })
      .where(and(eq(AuthSessionTable.id, sessionId), eq(AuthSessionTable.token, token)))
  } catch (error) {
    console.error("openwork_session_token_hash_failed", { error })
  }
}

async function loadAuthSession(token: string, now: Date): Promise<CachedAuthSession | null> {
  const rows = await cachedLoaderDb()
    .select({
      session: {
        id: AuthSessionTable.id,
        token: AuthSessionTable.token,
        userId: AuthSessionTable.userId,
        activeOrganizationId: AuthSessionTable.activeOrganizationId,
        activeTeamId: AuthSessionTable.activeTeamId,
        expiresAt: AuthSessionTable.expiresAt,
        createdAt: AuthSessionTable.createdAt,
        updatedAt: AuthSessionTable.updatedAt,
        ipAddress: AuthSessionTable.ipAddress,
        userAgent: AuthSessionTable.userAgent,
      },
      user: {
        id: AuthUserTable.id,
        name: AuthUserTable.name,
        email: AuthUserTable.email,
        emailVerified: AuthUserTable.emailVerified,
        image: AuthUserTable.image,
        createdAt: AuthUserTable.createdAt,
        updatedAt: AuthUserTable.updatedAt,
      },
    })
    .from(AuthSessionTable)
    .innerJoin(AuthUserTable, eq(AuthSessionTable.userId, AuthUserTable.id))
    .where(and(sessionTokenMatches(token), gt(AuthSessionTable.expiresAt, now)))
    .limit(1)

  const row = rows[0]
  if (!row) {
    return null
  }
  if (!isSessionTokenDigest(row.session.token)) {
    await hashLegacySessionToken(row.session.id, row.session.token)
  }
  return {
    session: {
      ...row.session,
      token,
      id: normalizeDenTypeId("session", row.session.id),
      userId: normalizeDenTypeId("user", row.session.userId),
      activeOrganizationId: row.session.activeOrganizationId
        ? normalizeDenTypeId("organization", row.session.activeOrganizationId)
        : null,
      activeTeamId: row.session.activeTeamId ? normalizeDenTypeId("team", row.session.activeTeamId) : null,
    },
    user: {
      ...row.user,
      id: normalizeDenTypeId("user", row.user.id),
    },
  }
}

async function loadActiveSessionId(sessionId: DenTypeId<"session">, now: Date) {
  const rows = await cachedLoaderDb()
    .select({
      id: AuthSessionTable.id,
      userId: AuthSessionTable.userId,
      expiresAt: AuthSessionTable.expiresAt,
      createdAt: AuthSessionTable.createdAt,
      updatedAt: AuthSessionTable.updatedAt,
    })
    .from(AuthSessionTable)
    .where(and(eq(AuthSessionTable.id, sessionId), gt(AuthSessionTable.expiresAt, now)))
    .limit(1)

  const row = rows[0]
  if (!row) {
    return null
  }
  if (!sessionRefreshDue(row, now)) {
    return { id: normalizeDenTypeId("session", row.id), expiresAt: row.expiresAt }
  }

  let nextExpiresAt: Date
  try {
    const { userSessionExpiresAt } = await import("./session-security-lifetime.js")
    nextExpiresAt = await userSessionExpiresAt(row.userId, now, row.createdAt)
  } catch (error) {
    console.error("openwork_session_length_read_failed", { error })
    return { id: normalizeDenTypeId("session", row.id), expiresAt: row.expiresAt }
  }
  await db
    .update(AuthSessionTable)
    .set({
      expiresAt: nextExpiresAt,
      updatedAt: now,
    })
    .where(and(
      eq(AuthSessionTable.id, sessionId),
      gt(AuthSessionTable.expiresAt, now),
      eq(AuthSessionTable.updatedAt, row.updatedAt),
    ))
  return nextExpiresAt > now
    ? { id: normalizeDenTypeId("session", row.id), expiresAt: nextExpiresAt }
    : null
}

async function loadActiveGrant(grantId: OAuthConsentId) {
  const rows = await cachedLoaderDb()
    .select({ id: OAuthConsentTable.id })
    .from(OAuthConsentTable)
    .where(eq(OAuthConsentTable.id, grantId))
    .limit(1)

  const row = rows[0]
  return row ? { id: normalizeDenTypeId("oauthConsent", row.id) } : null
}

async function loadOrgMembership(input: { organizationId: OrgId; userId: UserId }): Promise<CachedOrgMembership | null> {
  const rows = await cachedLoaderDb()
    .select({
      id: MemberTable.id,
      role: MemberTable.role,
      createdAt: MemberTable.createdAt,
      joinedAt: MemberTable.joinedAt,
      openworkWeb: MemberTable.openworkWeb,
    })
    .from(MemberTable)
    .where(and(
      eq(MemberTable.userId, input.userId),
      eq(MemberTable.organizationId, input.organizationId),
      isNull(MemberTable.removedAt),
    ))
    .limit(1)
  const member = rows[0]
  return member
    ? {
      id: member.id,
      role: member.role,
      isOwner: roleIncludesOwner(member.role),
      createdAt: member.createdAt,
      joinedAt: member.joinedAt,
      openworkWeb: member.openworkWeb,
    }
    : null
}

const FEATURES_GENERATION_KEY = cacheKey({ parent: "features", child: "generation", id: "deployment" })

const localFeatureRolloutsCache = createBoundedTtlCache<string, FeatureRollouts>({
  maxEntries: 1,
  ttlMs: LOCAL_FEATURE_CACHE_TTL_MS,
  now: () => activeCacheNow(),
})

const localFeatureOverridesCache = createBoundedTtlCache<OrgId, FeatureOverrides>({
  maxEntries: LOCAL_FEATURE_CACHE_MAX_ENTRIES,
  ttlMs: LOCAL_FEATURE_CACHE_TTL_MS,
  now: () => activeCacheNow(),
})

const localMembersWithFeatureOverridesCache = createBoundedTtlCache<string, string[]>({
  maxEntries: 1,
  ttlMs: LOCAL_FEATURE_CACHE_TTL_MS,
  now: () => activeCacheNow(),
})

const localMemberFeatureOverridesCache = createBoundedTtlCache<string, FeatureOverrides>({
  maxEntries: LOCAL_FEATURE_CACHE_MAX_ENTRIES,
  ttlMs: LOCAL_FEATURE_CACHE_TTL_MS,
  now: () => activeCacheNow(),
})

function invalidateLocalFeatureCaches() {
  localFeatureRolloutsCache.invalidate()
  localFeatureOverridesCache.invalidate()
  localMembersWithFeatureOverridesCache.invalidate()
  localMemberFeatureOverridesCache.invalidate()
}

function logFeatureCacheError(stage: "get" | "set", child: CacheChild, id: string, error: unknown) {
  console.error(`openwork_cache_${stage}_failed`, { cacheParent: "features", cacheChild: child, id, error })
}

const featureRolloutsEntry: GenerationCacheEntry<FeatureRollouts> = {
  entryKey: (generation) => cacheKey({ parent: "features", child: "rollouts", id: generation }),
  parse: parseCachedFeatureRollouts,
  load: () => activeFeatureRolloutsLoader(),
}

function featureOverridesEntry(organizationId: OrgId): GenerationCacheEntry<FeatureOverrides> {
  return {
    entryKey: (generation) => cacheKey({ parent: "features", child: "overrides", id: `${generation}:${organizationId}` }),
    parse: parseCachedFeatureOverrides,
    load: () => activeOrganizationFeatureOverridesLoader(organizationId),
  }
}

const membersWithFeatureOverridesEntry: GenerationCacheEntry<string[]> = {
  entryKey: (generation) => cacheKey({ parent: "features", child: "member-overrides", id: generation }),
  parse: parseCachedStringList,
  load: () => activeMembersWithFeatureOverridesLoader(),
}

function getFeatureRollouts(): Promise<FeatureRollouts> {
  if (!activeRedisClient) {
    return localFeatureRolloutsCache.getOrLoad("deployment", () => activeFeatureRolloutsLoader())
  }
  return readThroughGeneration({
    redis: readyRedisForRead(),
    generationKey: FEATURES_GENERATION_KEY,
    ttlSeconds: DEFAULT_CACHE_TTL_SECONDS,
    ...featureRolloutsEntry,
    onError: (stage, error) => logFeatureCacheError(stage, "rollouts", "deployment", error),
  })
}

function getOrganizationFeatureOverrides(organizationId: OrgId): Promise<FeatureOverrides> {
  if (!activeRedisClient) {
    return localFeatureOverridesCache.getOrLoad(organizationId, () => activeOrganizationFeatureOverridesLoader(organizationId))
  }
  return readThroughGeneration({
    redis: readyRedisForRead(),
    generationKey: FEATURES_GENERATION_KEY,
    ttlSeconds: DEFAULT_CACHE_TTL_SECONDS,
    ...featureOverridesEntry(organizationId),
    onError: (stage, error) => logFeatureCacheError(stage, "overrides", organizationId, error),
  })
}

async function getOrganizationFeatureState(organizationId: OrgId, userId?: UserId): Promise<{ rollouts: FeatureRollouts; overrides: FeatureOverrides; memberOverrides: FeatureOverrides }> {
  if (!activeRedisClient) {
    if (!userId) {
      const [rollouts, overrides] = await Promise.all([
        getFeatureRollouts(),
        getOrganizationFeatureOverrides(organizationId),
      ])
      return { rollouts, overrides, memberOverrides: {} }
    }
    const [rollouts, overrides, membersWithOverrides] = await Promise.all([
      getFeatureRollouts(),
      getOrganizationFeatureOverrides(organizationId),
      localMembersWithFeatureOverridesCache.getOrLoad("deployment", () => activeMembersWithFeatureOverridesLoader()),
    ])
    const memberKey = `${organizationId}:${userId}`
    const memberOverrides = membersWithOverrides.includes(memberKey)
      ? await localMemberFeatureOverridesCache.getOrLoad(memberKey, () => activeMemberFeatureOverridesLoader(organizationId, userId))
      : {}
    return { rollouts, overrides, memberOverrides }
  }
  const redis = readyRedisForRead()
  const read = <T extends unknown[]>(entries: { [K in keyof T]: GenerationCacheEntry<T[K]> }) => readManyThroughGeneration<T>({
    redis,
    generationKey: FEATURES_GENERATION_KEY,
    entries,
    ttlSeconds: DEFAULT_CACHE_TTL_SECONDS,
    onError: (stage, error) => logFeatureCacheError(stage, "generation", organizationId, error),
  })
  if (!userId) {
    const [rollouts, overrides] = await read<[FeatureRollouts, FeatureOverrides]>([featureRolloutsEntry, featureOverridesEntry(organizationId)])
    return { rollouts, overrides, memberOverrides: {} }
  }
  const [rollouts, overrides, membersWithOverrides] = await read<[FeatureRollouts, FeatureOverrides, string[]]>([
    featureRolloutsEntry, featureOverridesEntry(organizationId), membersWithFeatureOverridesEntry,
  ])
  const memberOverrides = membersWithOverrides.includes(`${organizationId}:${userId}`)
    ? await activeMemberFeatureOverridesLoader(organizationId, userId)
    : {}
  return { rollouts, overrides, memberOverrides }
}

async function invalidateFeatures() {
  invalidateLocalFeatureCaches()
  const redis = activeRedisClient
  if (!redis) {
    return
  }
  try {
    await bumpGeneration(redis, FEATURES_GENERATION_KEY)
  } catch (error) {
    console.error("openwork_cache_delete_failed", { cacheParent: "features", cacheChild: "generation", error })
  }
}

async function getAuthSessionResult(token: string): Promise<CacheResult<CachedAuthSession | null>> {
  const now = new Date()
  const digest = sessionTokenDigest(token)
  const keyInput = { parent: "auth", child: "session", id: digest } as const
  const revokedKeyInput = { parent: "auth", child: "session-revoked", id: digest } as const
  const key = cacheKey(keyInput)
  const revokedKey = cacheKey(revokedKeyInput)
  const redis = readyRedisForRead()
  if (redis) {
    try {
      if (await redis.get(revokedKey)) {
        return { value: null, source: "cache" }
      }
      const cached = parseCachedAuthSession(await redis.get(key), now, token)
      if (cached) {
        return { value: cached, source: "cache" }
      }
    } catch (error) {
      console.error("openwork_cache_get_failed", { ...cacheLogDetails(keyInput), error })
    }
  }

  const loaded = await activeAuthSessionLoader(token, now)
  if (!loaded || !redis) {
    return { value: loaded, source: "loader" }
  }

  const ttl = Math.min(AUTH_SESSION_MAX_TTL_SECONDS, Math.ceil((loaded.session.expiresAt.getTime() - now.getTime()) / 1000))
  if (ttl > 0) {
    try {
      const { token: _token, ...session } = loaded.session
      await setUnlessRevoked({ redis, key, revokedKey, value: JSON.stringify({ ...loaded, session }), ttlSeconds: ttl })
    } catch (error) {
      console.error("openwork_cache_set_failed", { ...cacheLogDetails(keyInput), error })
    }
  }
  return { value: loaded, source: "loader" }
}

async function getAuthSession(token: string) {
  return (await getAuthSessionResult(token)).value
}

async function getActiveSessionId(sessionId: DenTypeId<"session">) {
  const now = new Date()
  const keyInput = { parent: "auth", child: "session-id", id: sessionId } as const
  const revokedKeyInput = { parent: "auth", child: "session-id-revoked", id: sessionId } as const
  const key = cacheKey(keyInput)
  const revokedKey = cacheKey(revokedKeyInput)
  const redis = readyRedisForRead()
  if (redis) {
    try {
      if (await redis.get(revokedKey)) {
        return null
      }
      const cached = parseCachedActiveSessionId(await redis.get(key))
      if (cached) {
        return cached
      }
    } catch (error) {
      console.error("openwork_cache_get_failed", { ...cacheLogDetails(keyInput), error })
    }
  }

  const loaded = await activeAuthSessionIdLoader(sessionId, now)
  if (!loaded || !redis) {
    return loaded
  }

  const ttl = Math.min(DEFAULT_CACHE_TTL_SECONDS, Math.ceil((loaded.expiresAt.getTime() - now.getTime()) / 1000))
  if (ttl > 0) {
    try {
      await setUnlessRevoked({ redis, key, revokedKey, value: JSON.stringify(loaded), ttlSeconds: ttl })
    } catch (error) {
      console.error("openwork_cache_set_failed", { ...cacheLogDetails(keyInput), error })
    }
  }
  return loaded
}

async function getActiveGrant(grantId: OAuthConsentId) {
  const keyInput: CacheKeyInput = { parent: "auth", child: "grant", id: grantId }
  const revokedKeyInput: CacheKeyInput = { parent: "auth", child: "grant-revoked", id: grantId }
  const key = cacheKey(keyInput)
  const revokedKey = cacheKey(revokedKeyInput)
  const redis = readyRedisForRead()
  if (redis) {
    try {
      if (await redis.get(revokedKey)) {
        return null
      }
      const cached = parseCachedActiveGrant(await redis.get(key))
      if (cached) {
        return cached
      }
    } catch (error) {
      console.error("openwork_cache_get_failed", { ...cacheLogDetails(keyInput), error })
    }
  }

  const loaded = await activeAuthGrantLoader(grantId)
  if (!loaded || !redis) {
    return loaded
  }

  try {
    await setUnlessRevoked({ redis, key, revokedKey, value: JSON.stringify(loaded), ttlSeconds: DEFAULT_CACHE_TTL_SECONDS })
  } catch (error) {
    console.error("openwork_cache_set_failed", { ...cacheLogDetails(keyInput), error })
  }
  return loaded
}

function authSessionCacheIds(token: string): string[] {
  const digest = storedSessionTokenDigest(token)
  return digest === sessionTokenDigest(token) ? [digest, token] : [digest]
}

async function deleteAuthSession(token: string) {
  for (const id of authSessionCacheIds(token)) {
    const keyInput = { parent: "auth", child: "session", id } as const
    const key = cacheKey(keyInput)
    try {
      const cached = parseCachedAuthSession(await activeRedisClient?.get(key) ?? null, new Date(), token)
      await activeRedisClient?.del(key)
      if (cached) {
        await deleteAuthSessionId(cached.session.id)
      }
    } catch (error) {
      console.error("openwork_cache_delete_failed", { ...cacheLogDetails(keyInput), error })
    }
  }
}

async function revokeAuthSession(token: string) {
  for (const id of authSessionCacheIds(token)) {
    const revokedKeyInput = { parent: "auth", child: "session-revoked", id } as const
    try {
      await activeRedisClient?.set(cacheKey(revokedKeyInput), "1", "EX", AUTH_SESSION_MAX_TTL_SECONDS)
    } catch (error) {
      console.error("openwork_cache_delete_failed", { ...cacheLogDetails(revokedKeyInput), error })
    }
  }
  await deleteAuthSession(token)
}

async function deleteAuthSessionId(sessionId: DenTypeId<"session">) {
  const keyInput = { parent: "auth", child: "session-id", id: sessionId } as const
  try {
    await activeRedisClient?.del(cacheKey(keyInput))
  } catch (error) {
    console.error("openwork_cache_delete_failed", { ...cacheLogDetails(keyInput), error })
  }
}

async function revokeAuthSessionId(sessionId: DenTypeId<"session">) {
  const revokedKeyInput = { parent: "auth", child: "session-id-revoked", id: sessionId } as const
  try {
    await activeRedisClient?.set(cacheKey(revokedKeyInput), "1", "EX", AUTH_SESSION_MAX_TTL_SECONDS)
  } catch (error) {
    console.error("openwork_cache_delete_failed", { ...cacheLogDetails(revokedKeyInput), error })
  }
  await deleteAuthSessionId(sessionId)
}

async function getActiveSignIn(identity: { id: string; clientId: string; userId: string }, load: (primaryOnly: boolean) => Promise<boolean>) {
  const key = cacheKey({ parent: "auth", child: "sign-in", id: identity.id })
  const revokedKey = cacheKey({ parent: "auth", child: "sign-in-revoked", id: identity.id })
  const value = JSON.stringify([identity.clientId, identity.userId])
  const redis = readyRedisForRead()
  if (!redis) return load(true)
  try {
    const [revoked, cached] = redis.mget ? await redis.mget(revokedKey, key) : [await redis.get(revokedKey), await redis.get(key)]
    if (revoked) return false
    if (cached === value) return true
  } catch {
    return load(true)
  }
  if (!await load(false)) return false
  try {
    return await setUnlessRevoked({ redis, key, revokedKey, value, ttlSeconds: DEFAULT_CACHE_TTL_SECONDS })
  } catch {
    return load(true)
  }
}

async function revokeAuthSignIn(id: string) {
  await activeRedisClient?.set(cacheKey({ parent: "auth", child: "sign-in-revoked", id }), "1", "EX", AUTH_SESSION_MAX_TTL_SECONDS)
}

async function revokeAuthGrant(grantId: OAuthConsentId) {
  const keyInput: CacheKeyInput = { parent: "auth", child: "grant", id: grantId }
  const revokedKeyInput: CacheKeyInput = { parent: "auth", child: "grant-revoked", id: grantId }
  try {
    await activeRedisClient?.set(cacheKey(revokedKeyInput), "1", "EX", AUTH_SESSION_MAX_TTL_SECONDS)
  } catch (error) {
    console.error("openwork_cache_delete_failed", { ...cacheLogDetails(revokedKeyInput), error })
  }
  try {
    await activeRedisClient?.del(cacheKey(keyInput))
  } catch (error) {
    console.error("openwork_cache_delete_failed", { ...cacheLogDetails(keyInput), error })
  }
}

async function deleteByPrefix(prefix: string) {
  const redis = activeRedisClient
  if (!redis?.scan) {
    return
  }

  let cursor = "0"
  do {
    const [nextCursor, keys] = await redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 500)
    cursor = nextCursor
    if (keys.length > 0) {
      await redis.del(...keys)
    }
  } while (cursor !== "0")
}

async function deleteOrgMemberList(organizationId: OrgId) {
  const key = cacheKey({ parent: "org", child: "members", id: organizationId })
  try {
    await activeRedisClient?.del(key)
  } catch (error) {
    console.error("openwork_cache_delete_failed", { key, error })
  }
}

async function deleteOrgMembers(organizationId: OrgId) {
  const key = cacheKey({ parent: "org", child: "members", id: organizationId })
  try {
    await activeRedisClient?.del(key)
    await deleteByPrefix(cacheKey({ parent: "org", child: "member", id: `${organizationId}:` }))
    await invalidateOrgRunnerStandings(organizationId)
  } catch (error) {
    console.error("openwork_cache_delete_failed", { key, error })
  }
}

async function deleteOrgMembership(input: { organizationId: OrgId; userId: UserId }) {
  const keyInput = { parent: "org", child: "member", id: `${input.organizationId}:${input.userId}` } as const
  try {
    await activeRedisClient?.del(cacheKey(keyInput))
    await invalidateOrgRunnerStandings(input.organizationId)
  } catch (error) {
    console.error("openwork_cache_delete_failed", { ...cacheLogDetails(keyInput), error })
  }
}

async function revokeOrgMembership(input: { organizationId: OrgId; userId: UserId }) {
  const id = `${input.organizationId}:${input.userId}`
  const keyInput = { parent: "org", child: "member", id } as const
  const revokedKeyInput = { parent: "org", child: "member-revoked", id } as const
  try {
    await activeRedisClient?.set(cacheKey(revokedKeyInput), "1", "EX", ORG_CACHE_TTL_SECONDS)
  } catch (error) {
    console.error("openwork_cache_delete_failed", { ...cacheLogDetails(revokedKeyInput), error })
  }
  await deleteOrgMembership(input)
}

async function getOrgMembership(input: { organizationId: OrgId; userId: UserId }) {
  const id = `${input.organizationId}:${input.userId}`
  const keyInput = { parent: "org", child: "member", id } as const
  const key = cacheKey(keyInput)
  const redis = readyRedisForRead()
  if (redis) {
    try {
      const cached = parseCachedOrgMembership(await redis.get(key))
      if (cached) {
        return cached
      }
    } catch (error) {
      console.error("openwork_cache_get_failed", { ...cacheLogDetails(keyInput), error })
    }
  }

  const loaded = await activeOrgMembershipLoader(input)
  if (!loaded || !redis) {
    return loaded
  }

  try {
    await setUnlessRevoked({
      redis,
      key,
      revokedKey: cacheKey({ parent: "org", child: "member-revoked", id }),
      value: JSON.stringify(loaded),
      ttlSeconds: ORG_CACHE_TTL_SECONDS,
    })
  } catch (error) {
    console.error("openwork_cache_set_failed", { ...cacheLogDetails(keyInput), error })
  }
  return loaded
}

async function deleteAuthSessionsForUser(userId: UserId) {
  const sessions = await db.$primary
    .select({ id: AuthSessionTable.id, token: AuthSessionTable.token })
    .from(AuthSessionTable)
    .where(eq(AuthSessionTable.userId, userId))
  await Promise.all(sessions.flatMap((session) => [deleteAuthSession(session.token), deleteAuthSessionId(normalizeDenTypeId("session", session.id))]))
}

function inventoryGenerationKey(organizationId: string) {
  return cacheKey({ parent: "org", child: "inventory-generation", id: organizationId })
}

async function getInventoryGeneration(organizationId: OrgId): Promise<string | null> {
  const redis = readyRedisForRead()
  if (!redis) return null
  try {
    return (await redis.get(inventoryGenerationKey(organizationId))) ?? "0"
  } catch (error) {
    console.error("openwork_cache_get_failed", { cacheParent: "org", cacheChild: "inventory-generation", id: organizationId, error })
    return null
  }
}

async function getInventoryRevision(organizationId: OrgId): Promise<string | null> {
  const redis = readyRedisForRead()
  if (!redis) return null
  try {
    const keys = [inventoryGenerationKey(organizationId), FEATURES_GENERATION_KEY]
    const [inventory, features] = redis.mget ? await redis.mget(...keys) : await Promise.all(keys.map((key) => redis.get(key)))
    return createHash("sha256").update(JSON.stringify([inventory ?? "0", features ?? "0", env.serviceVersion])).digest("hex").slice(0, 32)
  } catch (error) {
    console.error("openwork_cache_get_failed", { cacheParent: "org", cacheChild: "inventory-generation", id: organizationId, error })
    return null
  }
}

function providerInventoryGenerationKey(organizationId: string) {
  return cacheKey({ parent: "org", child: "provider-inventory-generation", id: organizationId })
}

const providerInventoryListeners = new Map<string, Set<() => void>>()

function subscribeProviderInventory(organizationId: string, listener: () => void): () => void {
  let listeners = providerInventoryListeners.get(organizationId)
  if (!listeners) {
    listeners = new Set()
    providerInventoryListeners.set(organizationId, listeners)
  }
  listeners.add(listener)
  return () => {
    const current = providerInventoryListeners.get(organizationId)
    if (!current) return
    current.delete(listener)
    if (current.size === 0) providerInventoryListeners.delete(organizationId)
  }
}

function notifyProviderInventoryListeners(organizationIds: readonly string[]) {
  for (const organizationId of organizationIds) {
    const listeners = providerInventoryListeners.get(organizationId)
    if (!listeners) continue
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        console.error("openwork_provider_inventory_listener_failed", { organizationId, error })
      }
    }
  }
}

async function getProviderInventoryState(input: { organizationId: OrgId; sessionId: DenTypeId<"session">; sessionToken: string }) {
  const redis = readyRedisForRead()
  if (!redis) return null
  try {
    const keys = [
      providerInventoryGenerationKey(input.organizationId),
      cacheKey({ parent: "auth", child: "session-revoked", id: storedSessionTokenDigest(input.sessionToken) }),
      cacheKey({ parent: "auth", child: "session-id-revoked", id: input.sessionId }),
    ]
    const [generation, ...tombstones] = redis.mget ? await redis.mget(...keys) : await Promise.all(keys.map((key) => redis.get(key)))
    return { generation: generation ?? "0", revoked: tombstones.some(Boolean) }
  } catch (error) {
    console.error("openwork_cache_get_failed", { cacheParent: "org", cacheChild: "provider-inventory-generation", id: input.organizationId, error })
    return null
  }
}

async function bumpInventoryRevisions(organizationIds: string[], options: { providerInventory?: boolean } = {}) {
  if (organizationIds.length === 0) return
  if (options.providerInventory) {
    notifyProviderInventoryListeners(organizationIds)
  }
  const redis = activeRedisClient
  if (!redis) return
  const bump = async (key: string, cacheChild: CacheChild, organizationId: string) => {
    try {
      await bumpGeneration(redis, key)
    } catch (error) {
      console.error("openwork_cache_delete_failed", { cacheParent: "org", cacheChild, id: organizationId, error })
    }
  }
  await Promise.all(organizationIds.flatMap((organizationId) => [
    bump(inventoryGenerationKey(organizationId), "inventory-generation", organizationId),
    ...(options.providerInventory ? [bump(providerInventoryGenerationKey(organizationId), "provider-inventory-generation", organizationId)] : []),
  ]))
}

const MCP_APP_LAUNCH_DATA_TTL_SECONDS = 5 * 60
const MAX_MCP_APP_LAUNCH_DATA_BYTES = 256 * 1024
const AGENT_CONNECTION_TOOLS_TTL_SECONDS = 24 * 60 * 60
const MAX_AGENT_CONNECTION_TOOLS_BYTES = 512 * 1024
const agentConnectionToolsSchema = z.object({
  savedAt: z.number().int().nonnegative(),
  tools: z.array(z.object({ name: z.string().max(256), title: z.string().max(256), write: z.boolean() }).strict()).max(2_000),
}).strict()
export type AgentConnectionToolsSnapshot = z.infer<typeof agentConnectionToolsSchema>

const localModuleReads = new Map<string, { sealed: string; timer: NodeJS.Timeout }>()

export const cache = {
  moduleReads: {
    async take(key: string) {
      if (activeRedisClient) {
        const value = await activeRedisClient.eval?.(
          "local v = redis.call('get', KEYS[1]); redis.call('del', KEYS[1]); return v", 1, `module-reads:v1:${key}`,
        )
        return typeof value === "string" ? value : null
      }
      const entry = localModuleReads.get(key)
      if (!entry) return null
      clearTimeout(entry.timer)
      localModuleReads.delete(key)
      return entry.sealed
    },
    async save(key: string, sealed: string, ttl: number) {
      if (activeRedisClient) {
        await activeRedisClient.set(`module-reads:v1:${key}`, sealed, "EX", ttl)
        return
      }
      const existing = localModuleReads.get(key)
      if (existing) clearTimeout(existing.timer)
      if (!existing && localModuleReads.size >= 32) throw new Error("Too many paused module runs")
      const timer = setTimeout(() => localModuleReads.delete(key), ttl * 1000).unref()
      localModuleReads.set(key, { sealed, timer })
    },
  },
  agentConnectionTools: {
    async load(key: string): Promise<AgentConnectionToolsSnapshot | null> {
      const redis = readyRedisForRead()
      if (!redis || !/^[a-f0-9]{64}$/.test(key)) return null
      try {
        const raw = await redis.get(`cache:agent-connection-tools:v1:${key}`)
        if (!raw || raw.length > MAX_AGENT_CONNECTION_TOOLS_BYTES) return null
        const parsed = agentConnectionToolsSchema.safeParse(JSON.parse(raw))
        return parsed.success ? parsed.data : null
      } catch { return null }
    },
    async save(key: string, snapshot: AgentConnectionToolsSnapshot): Promise<void> {
      if (!activeRedisClient || !/^[a-f0-9]{64}$/.test(key)) return
      try {
        const raw = JSON.stringify(snapshot)
        if (raw.length <= MAX_AGENT_CONNECTION_TOOLS_BYTES) await activeRedisClient.set(`cache:agent-connection-tools:v1:${key}`, raw, "EX", AGENT_CONNECTION_TOOLS_TTL_SECONDS)
      } catch {}
    },
  },
  mcpAppLaunchData: {
    async load(key: string): Promise<unknown> {
      const redis = readyRedisForRead()
      if (!redis || !/^[a-f0-9]{64}$/.test(key)) return null
      try {
        const raw = await redis.get(`cache:mcp-app-launch-data:v1:${key}`)
        return raw && raw.length <= MAX_MCP_APP_LAUNCH_DATA_BYTES ? JSON.parse(raw) : null
      } catch { return null }
    },
    async save(key: string, value: unknown[]): Promise<void> {
      if (!activeRedisClient || !/^[a-f0-9]{64}$/.test(key)) return
      const redisKey = `cache:mcp-app-launch-data:v1:${key}`
      try {
        const raw = JSON.stringify(value)
        if (value.length === 0 || raw.length > MAX_MCP_APP_LAUNCH_DATA_BYTES) await activeRedisClient.del(redisKey)
        else await activeRedisClient.set(redisKey, raw, "EX", MCP_APP_LAUNCH_DATA_TTL_SECONDS)
      } catch {}
    },
  },
  billingAlerts: {
    async claim(key: string) {
      if (!activeRedisClient?.eval) throw new Error("billing_alert_cache_unavailable")
      return await activeRedisClient.eval(
        "if redis.call('set', KEYS[1], '1', 'EX', ARGV[1], 'NX') then return 1 else return 0 end",
        1, `billing:failed-invoice:${key}`, 7 * 86400,
      ) === 1
    },
    async release(key: string) {
      await activeRedisClient?.del(`billing:failed-invoice:${key}`)
    },
  },
  skillZipTickets: {
    async claim(nonce: string, ttlSeconds: number): Promise<boolean> {
      if (!activeRedisClient?.eval || !/^[A-Za-z0-9_-]{24}$/.test(nonce)) return true
      try {
        const claimed = await activeRedisClient.eval(
          "if redis.call('set', KEYS[1], '1', 'EX', ARGV[1], 'NX') then return 1 else return 0 end",
          1,
          `cache:skill-zip-ticket:v1:${nonce}`,
          ttlSeconds,
        )
        return claimed === 1
      } catch (error) {
        console.error("openwork_cache_set_failed", { parent: "skill-zip-ticket", error })
        return true
      }
    },
  },
  serviceReadiness: {
    async load(configurationFingerprint: string): Promise<DeploymentServiceReadiness | null> {
      const redis = readyRedisForRead()
      if (!redis || !/^[a-f0-9]{64}$/.test(configurationFingerprint)) return null
      try {
        const raw = await redis.get(`cache:service-readiness:v2:${configurationFingerprint}`)
        if (!raw || raw.length > 32_768) return null
        const parsed = deploymentServiceReadinessSchema.safeParse(JSON.parse(raw))
        return parsed.success ? { ...parsed.data, server: null } : null
      } catch { return null }
    },
    async save(configurationFingerprint: string, snapshot: DeploymentServiceReadiness): Promise<void> {
      if (!activeRedisClient || !/^[a-f0-9]{64}$/.test(configurationFingerprint)) return
      try { await activeRedisClient.set(`cache:service-readiness:v2:${configurationFingerprint}`, JSON.stringify({ ...snapshot, server: null }), "EX", 86_400) } catch {}
    },
  },
  auth: {
    session: getAuthSession,
    sessionResult: getAuthSessionResult,
    activeSessionId: getActiveSessionId,
    grant: getActiveGrant,
    signIn: getActiveSignIn,
    revokeSignIn: revokeAuthSignIn,
    deleteSession: deleteAuthSession,
    revokeSession: revokeAuthSession,
    deleteSessionId: deleteAuthSessionId,
    revokeSessionId: revokeAuthSessionId,
    revokeGrant: revokeAuthGrant,
    deleteSessionsForUser: deleteAuthSessionsForUser,
  },
  org: {
    record: getOrganizationRecord,
    membership: getOrgMembership,
    members(organizationId: OrgId) {
      return getOrSet({
        parent: "org",
        child: "members",
        id: organizationId,
        ttlSeconds: ORG_CACHE_TTL_SECONDS,
        parse: parseCachedOrgMembers,
        load: () => activeOrgMembersLoader(organizationId),
      })
    },
    deleteMemberList: deleteOrgMemberList,
    deleteMembers: deleteOrgMembers,
    deleteMembership: deleteOrgMembership,
    revokeMembership: revokeOrgMembership,
    memberTeams: getMemberTeams,
    memberAdminTeams: getMemberAdminTeams,
    ssoRequired: getOrgSsoRequired,
    runnerStanding: getRunnerStanding,
    invalidateRunnerStanding,
    invalidateOrgRunnerStandings,
  },
  features: {
    rollouts: getFeatureRollouts,
    overrides: getOrganizationFeatureOverrides,
    state: getOrganizationFeatureState,
    invalidate: invalidateFeatures,
  },
  inventory: {
    generation: getInventoryGeneration,
    revision: getInventoryRevision,
    bump: bumpInventoryRevisions,
    providerState: getProviderInventoryState,
    subscribeProvider: subscribeProviderInventory,
  },
}

export function setCacheDependenciesForTest(input: {
  redis?: CacheRedisClient | null
  now?: () => number
  authSessionLoader?: (token: string, now: Date) => Promise<CachedAuthSession | null>
  orgMembershipLoader?: (input: { organizationId: OrgId; userId: UserId }) => Promise<CachedOrgMembership | null>
  featureRolloutsLoader?: () => Promise<FeatureRollouts>
  organizationFeatureOverridesLoader?: (organizationId: OrgId) => Promise<FeatureOverrides>
  membersWithFeatureOverridesLoader?: () => Promise<string[]>
  memberFeatureOverridesLoader?: (organizationId: OrgId, userId: UserId) => Promise<FeatureOverrides>
}) {
  const previousRedis = activeRedisClient
  const previousCacheNow = activeCacheNow
  const previousAuthSessionLoader = activeAuthSessionLoader
  const previousOrgMembershipLoader = activeOrgMembershipLoader
  const previousFeatureRolloutsLoader = activeFeatureRolloutsLoader
  const previousOrganizationFeatureOverridesLoader = activeOrganizationFeatureOverridesLoader
  const previousMembersWithFeatureOverridesLoader = activeMembersWithFeatureOverridesLoader
  const previousMemberFeatureOverridesLoader = activeMemberFeatureOverridesLoader
  invalidateLocalFeatureCaches()
  if ("redis" in input) {
    activeRedisClient = input.redis ?? null
  }
  if (input.now) {
    activeCacheNow = input.now
  }
  if (input.authSessionLoader) {
    activeAuthSessionLoader = input.authSessionLoader
  }
  if (input.orgMembershipLoader) {
    activeOrgMembershipLoader = input.orgMembershipLoader
  }
  if (input.featureRolloutsLoader) {
    activeFeatureRolloutsLoader = input.featureRolloutsLoader
  }
  if (input.organizationFeatureOverridesLoader) {
    activeOrganizationFeatureOverridesLoader = input.organizationFeatureOverridesLoader
  }
  if (input.membersWithFeatureOverridesLoader) {
    activeMembersWithFeatureOverridesLoader = input.membersWithFeatureOverridesLoader
  }
  if (input.memberFeatureOverridesLoader) {
    activeMemberFeatureOverridesLoader = input.memberFeatureOverridesLoader
  }
  return () => {
    invalidateLocalFeatureCaches()
    activeRedisClient = previousRedis
    activeCacheNow = previousCacheNow
    activeAuthSessionLoader = previousAuthSessionLoader
    activeOrgMembershipLoader = previousOrgMembershipLoader
    activeFeatureRolloutsLoader = previousFeatureRolloutsLoader
    activeOrganizationFeatureOverridesLoader = previousOrganizationFeatureOverridesLoader
    activeMembersWithFeatureOverridesLoader = previousMembersWithFeatureOverridesLoader
    activeMemberFeatureOverridesLoader = previousMemberFeatureOverridesLoader
  }
}

