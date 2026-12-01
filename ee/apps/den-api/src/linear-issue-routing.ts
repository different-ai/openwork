import { eq } from "@openwork-ee/den-db/drizzle"
import { LinearIssueRoutingTable as Routing } from "@openwork-ee/den-db/schema"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "./db.js"
import { env } from "./env.js"
import { createLinearRoutingClient } from "./linear-client.js"

export type LinearIssuePipeline = typeof Routing.$inferSelect.id

export function linearRoutingConfigured() {
  return Boolean(env.linear.apiKey?.trim())
}

export async function readLinearRoutingTeamId(pipeline: LinearIssuePipeline) {
  const [row] = await db.$primary.select({ teamId: Routing.teamId }).from(Routing).where(eq(Routing.id, pipeline)).limit(1)
  return row?.teamId ?? null
}

export async function setLinearRoutingTeam(pipeline: LinearIssuePipeline, teamId: string | null, updatedBy: DenTypeId<"user">) {
  if (teamId === null) {
    await db.delete(Routing).where(eq(Routing.id, pipeline))
    return
  }
  const update = { teamId, updatedBy, updatedAt: new Date() }
  await db.insert(Routing).values({ id: pipeline, ...update }).onDuplicateKeyUpdate({ set: update })
}

export async function publicLinearRoutingSettings(pipeline: LinearIssuePipeline, linearFetch?: typeof fetch) {
  const linearConfigured = linearRoutingConfigured()
  const teamId = linearConfigured ? await readLinearRoutingTeamId(pipeline) : null
  const teams = teamId ? await createLinearRoutingClient(env.linear, linearFetch).listTeams().catch(() => []) : []
  return { linearConfigured, linearTeam: teams.find(({ id }) => id === teamId) ?? null }
}
