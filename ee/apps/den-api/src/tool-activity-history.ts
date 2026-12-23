import type { createDenDb } from "@openwork-ee/den-db"
import { and, desc, eq, gte, or, sql } from "@openwork-ee/den-db/drizzle"
import { WorkflowRunTable as runs } from "@openwork-ee/den-db/schema"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import { keysetAfter, keysetPage, type KeysetCursor } from "./list-pagination.js"

const HISTORY_MS = 30 * 24 * 60 * 60 * 1000
const toolNames = sql<unknown>`json_extract(${runs.tool_calls}, '$[*].name')`

function readToolNames(value: unknown): string[] {
  const names: unknown = typeof value === "string" ? JSON.parse(value) : value
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : []
}

export async function listMemberToolActivity(database: ReturnType<typeof createDenDb>["db"], input: {
  organizationId: DenTypeId<"organization">
  orgMembershipId: DenTypeId<"member">
  limit: number
  cursor?: KeysetCursor
  search?: string
}) {
  const search = input.search?.toLowerCase().split(/\s+/).filter(Boolean) ?? []
  const conditions = search.map((word) => {
    const pattern = `%${word.replace(/[!%_]/g, "!$&")}%`
    const status = word === "completed" || word === "succeeded" ? "succeeded" : word === "failed" ? "failed" : undefined
    return or(
      status ? eq(runs.status, status) : undefined,
      sql`lower(${runs.id}) like ${pattern} escape '!'`,
      sql`json_search(lower(${toolNames}), 'one', ${pattern}, '!', '$[*]') is not null`,
    )
  })
  const rows = await database.select({
    id: runs.id,
    status: runs.status,
    durationMs: runs.duration_ms,
    finishedAt: runs.finished_at,
    toolNames,
    createdAt: runs.created_at,
  }).from(runs).where(and(
    eq(runs.organization_id, input.organizationId),
    eq(runs.org_membership_id, input.orgMembershipId),
    gte(runs.created_at, new Date(Date.now() - HISTORY_MS)),
    input.cursor ? keysetAfter({ at: runs.created_at, id: runs.id }, input.cursor) : undefined,
    ...conditions,
  )).orderBy(desc(runs.created_at), desc(runs.id)).limit(input.limit + 1)

  const page = keysetPage(rows, input.limit, (row) => ({ at: row.createdAt, id: row.id }))
  return {
    runs: page.items.map((row) => ({
      id: row.id,
      status: row.status,
      durationMs: row.durationMs,
      finishedAt: row.finishedAt.toISOString(),
      toolNames: readToolNames(row.toolNames),
    })),
    nextCursor: page.nextCursor,
  }
}
