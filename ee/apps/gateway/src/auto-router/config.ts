import { and, asc, eq, inArray, or } from "@openwork-ee/den-db/drizzle"
import {
  AutoRouterAccessTable,
  AutoRouterModelTable,
  AutoRouterModelTaskTable,
  AutoRouterTable,
  AutoRouterTaskTable,
  TeamMemberTable,
  TeamTable,
} from "@openwork-ee/den-db"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { autoRouterAssignmentIncludes, type AutoRouterAssignment } from "@openwork/types/den/auto-router"

export type AutoRouterConfigModel = {
  id: string
  providerId: string
  modelId: string
  tasks: string[]
}

export type AutoRouterConfig = { id: string; name: string; models: AutoRouterConfigModel[] }

type StoredRouter = AutoRouterConfig & { assignment: AutoRouterAssignment }

export type LoadAutoRouterConfig = (input: { organizationId: string; routerId: string; memberId: string; consistency?: "primary" }) => Promise<AutoRouterConfig | null>

export type LoadMemberAutoRouters = (input: { organizationId: string; memberId: string }) => Promise<AutoRouterConfig[]>

const CACHE_MS = 15_000
const routerCache = new Map<string, { expires: number; value: StoredRouter[] }>()
const teamCache = new Map<string, { expires: number; value: string[] }>()

function prune<T>(cache: Map<string, { expires: number; value: T }>, now: number) {
  if (cache.size > 5000) for (const [key, entry] of cache) if (entry.expires <= now) cache.delete(key)
}

async function readRouters(organizationId: string): Promise<StoredRouter[]> {
  if (!isDenTypeId("organization", organizationId)) return []
  const { db } = await import("../db.js")
  const routers = await db.select().from(AutoRouterTable).where(eq(AutoRouterTable.organizationId, organizationId))
  if (routers.length === 0) return []
  const [access, models, links] = await Promise.all([
    db.select().from(AutoRouterAccessTable).where(eq(AutoRouterAccessTable.organizationId, organizationId)),
    db.select().from(AutoRouterModelTable).where(eq(AutoRouterModelTable.organizationId, organizationId)).orderBy(asc(AutoRouterModelTable.position)),
    db.select({ modelId: AutoRouterModelTaskTable.autoRouterModelId, name: AutoRouterTaskTable.name })
      .from(AutoRouterModelTaskTable)
      .innerJoin(AutoRouterTaskTable, eq(AutoRouterTaskTable.id, AutoRouterModelTaskTable.taskId))
      .where(eq(AutoRouterModelTaskTable.organizationId, organizationId))
      .orderBy(asc(AutoRouterModelTaskTable.position)),
  ])
  return routers.map((router) => {
    const grants = access.filter((grant) => grant.autoRouterId === router.id)
    return {
      id: router.id,
      name: router.name,
      assignment: {
        everyone: grants.some((grant) => grant.orgWide),
        teamIds: grants.flatMap((grant) => grant.teamId ? [grant.teamId] : []),
        memberIds: grants.flatMap((grant) => grant.orgMembershipId ? [grant.orgMembershipId] : []),
      },
      models: models.filter((model) => model.autoRouterId === router.id).map((model) => ({
        id: model.id,
        providerId: model.gatewayProviderId,
        modelId: model.modelId,
        tasks: links.filter((link) => link.modelId === model.id).map((link) => link.name),
      })),
    }
  })
}

async function readMemberTeams(organizationId: string, memberId: string): Promise<string[]> {
  if (!isDenTypeId("organization", organizationId) || !isDenTypeId("member", memberId)) return []
  const { db } = await import("../db.js")
  const rows = await db.select({ id: TeamMemberTable.teamId }).from(TeamMemberTable)
    .innerJoin(TeamTable, eq(TeamTable.id, TeamMemberTable.teamId))
    .where(and(eq(TeamMemberTable.orgMembershipId, memberId), eq(TeamTable.organizationId, organizationId)))
  return rows.map((row) => row.id)
}

async function cached<T>(cache: Map<string, { expires: number; value: T }>, key: string, read: () => Promise<T>): Promise<T> {
  const now = Date.now()
  const hit = cache.get(key)
  if (hit && hit.expires > now) return hit.value
  const value = await read()
  cache.set(key, { expires: now + CACHE_MS, value })
  prune(cache, now)
  return value
}

async function currentRoutes(organizationId: string, routerId: string, memberId: string): Promise<AutoRouterConfig | null> {
  if (!isDenTypeId("organization", organizationId) || !isDenTypeId("autoRouter", routerId) || !isDenTypeId("member", memberId)) return null
  const db = (await import("../db.js")).db.$primary
  const teams = db.select({ id: TeamMemberTable.teamId }).from(TeamMemberTable)
    .innerJoin(TeamTable, eq(TeamTable.id, TeamMemberTable.teamId))
    .where(and(eq(TeamMemberTable.orgMembershipId, memberId), eq(TeamTable.organizationId, organizationId)))
  const access = AutoRouterAccessTable
  const assigned = db.select({ id: access.autoRouterId }).from(access)
    .where(and(eq(access.organizationId, organizationId), eq(access.autoRouterId, routerId),
      or(eq(access.orgWide, true), eq(access.orgMembershipId, memberId), inArray(access.teamId, teams))))
  const model = AutoRouterModelTable
  const rows = await db.select({ name: AutoRouterTable.name, id: model.id, providerId: model.gatewayProviderId, modelId: model.modelId })
    .from(AutoRouterTable).innerJoin(model, eq(model.autoRouterId, AutoRouterTable.id))
    .where(and(eq(AutoRouterTable.organizationId, organizationId), eq(model.organizationId, organizationId),
      eq(AutoRouterTable.id, routerId), inArray(AutoRouterTable.id, assigned)))
    .orderBy(asc(model.position), asc(model.id))
  if (!rows[0]) return null
  return { id: routerId, name: rows[0].name, models: rows.map(({ id, providerId, modelId }) => ({ id, providerId, modelId, tasks: [] })) }
}

export const loadAutoRouterConfigFromDb: LoadAutoRouterConfig = async ({ organizationId, routerId, memberId, consistency }) => {
  if (consistency === "primary") return currentRoutes(organizationId, routerId, memberId)
  const routers = await cached(routerCache, organizationId, () => readRouters(organizationId))
  const router = routers.find((entry) => entry.id === routerId)
  if (!router || router.models.length === 0) return null
  const teamIds = await cached(teamCache, `${organizationId}:${memberId}`, () => readMemberTeams(organizationId, memberId))
  if (!autoRouterAssignmentIncludes(router.assignment, memberId, teamIds)) return null
  return { id: router.id, name: router.name, models: router.models }
}

export const loadMemberAutoRoutersFromDb: LoadMemberAutoRouters = async ({ organizationId, memberId }) => {
  const routers = (await cached(routerCache, organizationId, () => readRouters(organizationId))).filter((router) => router.models.length > 0)
  if (routers.length === 0) return []
  const teamIds = await cached(teamCache, `${organizationId}:${memberId}`, () => readMemberTeams(organizationId, memberId))
  return routers
    .filter((router) => autoRouterAssignmentIncludes(router.assignment, memberId, teamIds))
    .map((router) => ({ id: router.id, name: router.name, models: router.models }))
}
