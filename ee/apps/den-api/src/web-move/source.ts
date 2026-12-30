import { and, eq, isNotNull, isNull, sql } from "@openwork-ee/den-db/drizzle"
import { MemberTable as member, WorkerTable as worker } from "@openwork-ee/den-db/schema"
import { withBlocks } from "@openwork/sandbox"
import { automationUpdateChangedRows } from "../automations/update-result.js"
import { db } from "../db.js"
import { getOpenWorkWebRuntimeAccess } from "../openwork-web-runtime-access.js"
import { withPrimaryReads } from "../read-routing.js"
import { hasActiveCloudAutomationRun } from "../workers/cloud-activity.js"
import { cloudRuntimeOrchestratorConfig, cloudRuntimeStore, cloudToolProvider } from "../workers/cloud-runtime.js"
import { withStoppedComputer } from "./computer.js"
import { withMoveLease, type Transition } from "./lease.js"
import { MoveFailure, ownerFingerprint, type MoveDependencies } from "./move.js"
import { withCapturedSource } from "./snapshot.js"

// An operator selects one previously reviewed owner. Recency is an additional
// bound on that selection. Never discover or process a whole organization.
export async function selectedComputer(owner: string) {
  const rows = await db.$primary.select({
    id: worker.id, organizationId: worker.org_id, userId: worker.created_by_user_id, memberId: member.id,
    updated: worker.updated_at, status: worker.status,
  }).from(worker).innerJoin(member, and(
    eq(member.organizationId, worker.org_id), eq(member.userId, worker.created_by_user_id),
  )).where(and(
    eq(worker.destination, "cloud"), eq(worker.sandbox_backend, "cloud-instance"),
    isNull(member.removedAt), isNotNull(member.joinedAt), eq(member.isSetupAgent, false), eq(member.openworkWeb, true),
    sql`SHA2(CONCAT(${worker.org_id}, ':', ${worker.created_by_user_id}), 256) = ${owner}`,
  )).limit(2)
  const [row] = rows
  if (rows.length !== 1 || !row?.userId || ownerFingerprint({ organizationId: row.organizationId, userId: row.userId }) !== owner) {
    throw new MoveFailure("ineligible_owner")
  }
  if (row.updated.getTime() < Date.now() - 30 * 86_400_000) throw new MoveFailure("inactive_computer")
  if (row.status !== "stopped") throw new MoveFailure("computer_not_stopped")
  return { ...row, userId: row.userId }
}

export function computerTransition(row: Awaited<ReturnType<typeof selectedComputer>>): Transition {
  return async (from, to) => automationUpdateChangedRows(await db.update(worker)
    .set({ status: to.status, updated_at: to.stamp }).where(and(
      eq(worker.id, row.id), eq(worker.org_id, row.organizationId), eq(worker.created_by_user_id, row.userId),
      eq(worker.destination, "cloud"), eq(worker.sandbox_backend, "cloud-instance"),
      eq(worker.status, from.status), eq(worker.updated_at, from.stamp),
    )))
}

export const withWebComputer: MoveDependencies["withSource"] = (owner, visit) => withPrimaryReads(async () => {
  const row = await selectedComputer(owner)
  const { id, organizationId, userId } = row
  const store = cloudRuntimeStore()
  const record = await store.get(id)
  if (!record || record.workerId !== id) throw new MoveFailure("missing_computer")
  const { sandbox, storage } = record
  const provider = cloudToolProvider(sandbox.providerId)
  if (!provider) throw new MoveFailure("provider_unavailable")
  const { run, files } = withBlocks(provider, ["run", "files"], "Web history source")
  const config = cloudRuntimeOrchestratorConfig()

  async function eligible() {
    const [current] = await db.$primary.select({ id: member.id }).from(member).where(and(
      eq(member.id, row.memberId), eq(member.organizationId, organizationId), eq(member.userId, userId),
      isNull(member.removedAt), isNotNull(member.joinedAt), eq(member.isSetupAgent, false), eq(member.openworkWeb, true),
    )).limit(1)
    if (!current) throw new MoveFailure("ineligible_owner")
    const access = await getOpenWorkWebRuntimeAccess(organizationId, { userId })
    if (!access.hasAccess) throw new MoveFailure("ineligible_owner")
    if (await hasActiveCloudAutomationRun(id)) throw new MoveFailure("computer_busy")
  }

  await eligible()
  return withMoveLease(computerTransition(row), row.updated, async renew => {
    async function check() {
      await renew()
      const latest = await store.get(id)
      if (!latest || latest.sandbox.providerId !== sandbox.providerId || latest.sandbox.ref.sandboxId !== sandbox.ref.sandboxId
        || latest.storage.workspaceVolumeId !== storage.workspaceVolumeId || latest.storage.dataVolumeId !== storage.dataVolumeId) {
        throw new MoveFailure("computer_changed")
      }
    }
    await eligible()
    return withStoppedComputer(provider, sandbox, check, (handle, stoppedAtMs) =>
      withCapturedSource({
        runtime: config.runtimeDataPath, volume: config.dataMountPath,
        async run(command) {
          const result = await run(handle, { command, activity: "maintenance", timeoutMs: 90_000 })
          if (result.exitCode !== 0) throw new MoveFailure("source_scan_failed")
          return result.stdout
        },
        read: path => files.read(handle, path, { timeoutMs: 120_000 }),
      }, copy => visit({
        organizationId, userId, stoppedAtMs, databases: copy.databases, backup: copy.backup,
        async check() {
          await check()
          await eligible()
          await copy.check()
        },
      }))
    )
  })
})
