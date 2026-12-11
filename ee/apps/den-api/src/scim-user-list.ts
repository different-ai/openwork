import { and, eq, inArray, sql } from "@openwork-ee/den-db/drizzle"
import { AuthAccountTable, AuthUserTable, MemberTable, ScimGroupMemberTable, ScimGroupTable, type ScimProviderTable } from "@openwork-ee/den-db/schema"
import { db } from "./db.js"
import { SCIM_LIST_RESPONSE_SCHEMA } from "./scim-groups.js"

const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User"
const PAGE_SIZE = 100

type UserFilter = { field: "username" | "externalid"; value: string }

export function parseScimUserFilter(filter: string | undefined): UserFilter | null | false {
  if (!filter?.trim()) return null
  const match = /^(username|externalid)\s+eq\s+("(?:[^"\\]|\\.)*"|[^"\s]+)$/i.exec(filter.trim())
  if (!match?.[1] || !match[2]) return false
  const field = match[1].toLowerCase() === "username" ? "username" : "externalid"
  if (!match[2].startsWith('"')) return { field, value: match[2] }
  try {
    const value: unknown = JSON.parse(match[2])
    return typeof value === "string" ? { field, value } : false
  } catch {
    return false
  }
}

function pageInteger(value: string | undefined, fallback: number) {
  if (!value || !/^-?\d+$/.test(value)) return fallback
  return Math.min(Number.MAX_SAFE_INTEGER, Number(value))
}

export async function listOrganizationScimUsers(input: {
  provider: typeof ScimProviderTable.$inferSelect
  baseUrl: string
  filter: UserFilter | null
  startIndex?: string
  count?: string
}) {
  const { provider, baseUrl, filter } = input
  const startIndex = Math.max(1, pageInteger(input.startIndex, 1))
  const count = Math.max(0, Math.min(PAGE_SIZE, pageInteger(input.count, PAGE_SIZE)))
  const scopedRows = await db.$primary.select({
    id: AuthUserTable.id,
    email: AuthUserTable.email,
    name: AuthUserTable.name,
    createdAt: AuthUserTable.createdAt,
    updatedAt: AuthUserTable.updatedAt,
    externalId: AuthAccountTable.accountId,
  })
    .from(AuthAccountTable)
    .innerJoin(AuthUserTable, eq(AuthUserTable.id, AuthAccountTable.userId))
    .innerJoin(MemberTable, and(
      eq(MemberTable.userId, AuthUserTable.id),
      eq(MemberTable.organizationId, provider.organizationId),
    ))
    .where(and(
      eq(AuthAccountTable.providerId, provider.providerId),
      filter?.field === "username" ? eq(AuthUserTable.email, filter.value.toLowerCase()) : undefined,
      filter?.field === "externalid" ? and(
        eq(AuthAccountTable.accountId, filter.value),
        sql`cast(${AuthAccountTable.accountId} as binary) = cast(${filter.value} as binary)`,
      ) : undefined,
    ))
    .orderBy(AuthAccountTable.id, AuthUserTable.id)
  const seenUserIds = new Set<string>()
  const matched = scopedRows.filter(({ id }) => {
    if (seenUserIds.has(id)) return false
    seenUserIds.add(id)
    return true
  })
  const page = matched.slice(startIndex - 1, startIndex - 1 + count)
  const groups = new Map<string, Array<{ value: string; $ref: string; display: string }>>()
  if (page.length) {
    const refs = await db.$primary.select({
      userId: ScimGroupMemberTable.userId,
      value: ScimGroupTable.scimGroupId,
      display: ScimGroupTable.displayName,
    }).from(ScimGroupMemberTable)
      .innerJoin(ScimGroupTable, and(
        eq(ScimGroupTable.id, ScimGroupMemberTable.groupId),
        eq(ScimGroupTable.organizationId, provider.organizationId),
        eq(ScimGroupTable.providerId, provider.providerId),
      ))
      .where(and(
        eq(ScimGroupMemberTable.organizationId, provider.organizationId),
        eq(ScimGroupMemberTable.providerId, provider.providerId),
        inArray(ScimGroupMemberTable.userId, page.map((user) => user.id)),
      ))
      .orderBy(ScimGroupTable.id)
    for (const { userId, value, display } of refs) {
      if (!userId) continue
      const entries = groups.get(userId) ?? []
      entries.push({ value, display, $ref: `${baseUrl}/Groups/${encodeURIComponent(value)}` })
      groups.set(userId, entries)
    }
  }
  return {
    schemas: [SCIM_LIST_RESPONSE_SCHEMA],
    startIndex,
    totalResults: matched.length,
    itemsPerPage: page.length,
    Resources: page.map((user) => ({
      schemas: [USER_SCHEMA],
      id: user.id,
      externalId: user.externalId,
      userName: user.email,
      name: { formatted: user.name },
      displayName: user.name,
      active: true,
      emails: [{ primary: true, value: user.email }],
      meta: {
        resourceType: "User",
        created: user.createdAt,
        lastModified: user.updatedAt,
        location: `${baseUrl}/Users/${user.id}`,
      },
      ...(groups.has(user.id) ? { groups: groups.get(user.id) } : {}),
    })),
  }
}
