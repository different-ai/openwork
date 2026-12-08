import { and, eq, sql } from "@openwork-ee/den-db/drizzle"
import { ConfigObjectTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "../db.js"
import { env } from "../env.js"
import { organizationFeatureEnabled } from "../features.js"
import type { StorageDatabaseRef } from "./backend.js"

export async function eligibleForWorkerdPlacement(ref: StorageDatabaseRef): Promise<boolean> {
  const host = env.artifactStorage.workerd
  if (!host || !await organizationFeatureEnabled(ref.organizationId, "workerdCellHost", { database: db.$primary })) return false
  const firstEligibleSecond = Math.floor(host.since.getTime() / 1000) + 1
  const [artifact] = await db.$primary.select({ id: ConfigObjectTable.id }).from(ConfigObjectTable).where(and(
    eq(ConfigObjectTable.id, normalizeDenTypeId("configObject", ref.appId)),
    eq(ConfigObjectTable.organizationId, normalizeDenTypeId("organization", ref.organizationId)),
    sql`UNIX_TIMESTAMP(${ConfigObjectTable.createdAt}) >= ${firstEligibleSecond}`,
  )).limit(1)
  return Boolean(artifact)
}
