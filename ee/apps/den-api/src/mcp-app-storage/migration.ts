import { automationAffectedRows } from "../automations/update-result.js"
import { and, asc, eq, inArray, isNull, lte, or, sql } from "@openwork-ee/den-db/drizzle"
import { McpAppStorageTable as storage, OrganizationFeatureTable as flags, OrganizationTable } from "@openwork-ee/den-db/schema"
import { db } from "../db.js"
import { env } from "../env.js"
import { organizationFeatureEnabled } from "../features.js"
import { migrationHosts, MigrationFailure, type ArtifactMove } from "./migration-hosts.js"

const feature = "workerdCellHost"
const active = ["copying", "releasing", "activating"] as const
type Phase = typeof active[number]
type Claim = ArtifactMove & { phase: Phase }
type Store = typeof storage.$inferSelect
const due = () => or(isNull(storage.migrationNextAt), lte(storage.migrationNextAt, sql`CURRENT_TIMESTAMP(3)`))
const lease = sql`DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 5 MINUTE)`
const retry = sql`DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 5 MINUTE)`

// Use the committed organization override as the durable request. No process-local
// event is needed, and an artifact bound by a racing first write is found on a later pass.
async function claim(): Promise<Claim | null> {
  const running = inArray(storage.migrationState, [...active])
  const [recovery] = await db.$primary.select().from(storage).where(and(running, due())).orderBy(storage.migrationNextAt).limit(1)
  let row: Store | undefined = recovery
  if (!row) {
    const [candidate] = await db.$primary.select({ row: storage }).from(storage)
      .innerJoin(flags, and(eq(flags.organization_id, storage.organizationId), eq(flags.feature_key, feature), eq(flags.enabled, true)))
      .where(and(eq(storage.backend, "celld"), isNull(storage.deletedAt), inArray(storage.migrationState, ["pending", "failed"]), due(),
        sql`NOT EXISTS (SELECT 1 FROM mcp_app_storage busy WHERE busy.organization_id = ${storage.organizationId} AND busy.migration_state IN ('copying','activating','releasing'))`))
      .orderBy(asc(storage.migrationAttempts), asc(storage.createdAt), asc(storage.configObjectId)).limit(1)
    row = candidate?.row
  }
  if (!row) return null
  const { organizationId, configObjectId: appId } = row
  return db.transaction(async tx => {
    // Every claimant takes the same org lock before choosing the active item.
    await tx.select({ id: OrganizationTable.id }).from(OrganizationTable).where(eq(OrganizationTable.id, organizationId)).for("update")
    const [current] = await tx.select().from(storage).where(and(eq(storage.configObjectId, appId), due())).for("update")
    if (!current) return null
    let phase: Phase
    let attempt = current.migrationAttempts
    if (current.migrationState === "copying" || current.migrationState === "activating" || current.migrationState === "releasing") {
      phase = current.migrationState
    } else {
      if (current.backend !== "celld" || current.deletedAt || !["failed", "pending"].includes(current.migrationState)) return null
      const [busy] = await tx.select({ id: storage.configObjectId }).from(storage).where(and(eq(storage.organizationId, organizationId), running)).limit(1)
      if (busy || !await organizationFeatureEnabled(organizationId, feature, { database: tx, lock: "share" })) return null
      attempt++
      phase = "copying"
    }
    await tx.update(storage).set({ migrationState: phase, migrationAttempts: attempt, migrationNextAt: lease })
      .where(eq(storage.configObjectId, appId))
    return { organizationId, appId, attempt, phase }
  })
}

type Hosts = ReturnType<typeof migrationHosts>
async function processMove(move: Claim, hosts: Hosts) {
  const guard = and(eq(storage.configObjectId, move.appId as Store["configObjectId"]),
    eq(storage.migrationState, move.phase), eq(storage.migrationAttempts, move.attempt))
  if (move.phase === "copying") {
    try {
      const digest = await hosts.copy(move)
      // A delete requested during the copy wins. The caller records the verified binding
      // and the digest together, or releases the source if the delete came first.
      const updated = await db.update(storage).set({ backend: "workerd", migrationState: "activating", migrationNextAt: null,
        migrationDigest: digest, migratedAt: new Date(), migrationError: null }).where(and(guard, isNull(storage.deletedAt)))
      if (automationAffectedRows(updated)) return
      throw new MigrationFailure("cutover_cancelled")
    } catch (error) {
      await db.update(storage).set({ migrationState: "releasing", migrationNextAt: null,
        migrationError: error instanceof MigrationFailure ? error.category : "transfer_unavailable" }).where(guard)
    }
  } else if (move.phase === "activating") {
    await hosts.activate(move)
    await db.update(storage).set({ migrationState: "migrated", migrationNextAt: null }).where(guard)
  } else {
    await hosts.release(move)
    await db.update(storage).set({ migrationState: "failed", migrationNextAt: retry }).where(guard)
  }
}

export async function advanceArtifactMigration(hosts: Hosts) {
  const move = await claim()
  if (!move) return false
  await processMove(move, hosts)
  return true
}

export function startArtifactMigration() {
  const primary = env.artifactStorage.backend, secondary = env.artifactStorage.workerd
  const from = process.env.DEN_ARTIFACT_STORAGE_CELLD_TRANSFER_TOKEN
  const to = process.env.DEN_ARTIFACT_STORAGE_WORKERD_TRANSFER_TOKEN
  if (primary?.kind !== "celld" || !secondary) return () => {}
  if (!from || !to || from.length < 32 || to.length < 32) {
    console.error("mcp_app_storage_migration_unavailable", { reason: "Both Den artifact transfer tokens must be configured (32+ characters each)." })
    return () => {}
  }
  const hosts = migrationHosts({ url: primary.url, token: from }, { url: secondary.url, token: to })
  let stopped = false
  let timer: NodeJS.Timeout
  async function tick() {
    let work = false
    try {
      work = await advanceArtifactMigration(hosts)
    } catch {
      console.error("mcp_app_storage_migration_retry", {})
    } finally {
      if (!stopped) timer = setTimeout(tick, work ? 100 : 10_000).unref()
    }
  }
  timer = setTimeout(tick, 1000).unref()
  return () => { stopped = true; clearTimeout(timer) }
}
