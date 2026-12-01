import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { MemberTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { HTTPException } from "hono/http-exception"
import { automationService } from "../automations/service.js"
import { db } from "../db.js"
import { organizationFeatureEnabled } from "../features.js"
import { appLogger } from "../observability/logger.js"
import {
  automationHasActiveRun,
  claimDelivery,
  deferDelivery,
  findListener,
  finishDelivery,
  pruneDeliveries,
  retryDelivery,
  runForKey,
} from "./repository.js"

export async function dispatchListenerDelivery() {
  const delivery = await claimDelivery()
  if (!delivery) return false
  try {
    const listener = await findListener(delivery.listener_id)
    if (!listener || !delivery.payload) {
      await finishDelivery(delivery.id, "skipped", { error: "listener_removed" })
      return true
    }
    if (!await organizationFeatureEnabled(listener.organization_id, "eventListeners")) {
      await finishDelivery(delivery.id, "skipped", { error: "feature_off" })
      return true
    }
    const [owner] = await db.$primary.select({ userId: MemberTable.userId }).from(MemberTable).where(and(
      eq(MemberTable.id, listener.owner_member_id), eq(MemberTable.organizationId, listener.organization_id), isNull(MemberTable.removedAt),
    )).limit(1)
    if (!owner?.userId) {
      await finishDelivery(delivery.id, "failed", { error: "owner_inactive" })
      return true
    }
    const started = await runForKey(delivery.run_key)
    if (started) {
      await finishDelivery(delivery.id, started.status === "skipped" ? "skipped" : "delivered", { runId: started.id })
      return true
    }
    const scope = { organizationId: listener.organization_id, ownerMemberId: listener.owner_member_id, userId: owner.userId }
    const current = await automationService.get(scope, listener.automation_id)
    if (!current || current.automation.state === "archived") {
      await finishDelivery(delivery.id, "failed", { error: "target_missing" })
      return true
    }
    if ((current.revision.executionTarget ?? "desktop") !== "cloud" || current.revision.action?.kind !== "agent") {
      await finishDelivery(delivery.id, "failed", { error: "target_unsupported" })
      return true
    }
    if (!current.automation.agentId && await automationHasActiveRun(listener.automation_id)) {
      await deferDelivery(delivery)
      return true
    }
    const run = await automationService.runNow(scope, listener.automation_id, { nonce: delivery.id })
    if (!run) await finishDelivery(delivery.id, "failed", { error: "target_missing" })
    else if (run.status === "skipped") await finishDelivery(delivery.id, "skipped", { runId: normalizeDenTypeId("automationRun", run.id), error: run.error?.code ?? "run_skipped" })
    else await finishDelivery(delivery.id, "delivered", { runId: normalizeDenTypeId("automationRun", run.id) })
  } catch (error) {
    if (error instanceof HTTPException && error.status === 409) await deferDelivery(delivery)
    else await retryDelivery(delivery.id, delivery.attempts, error instanceof Error && /^[a-z_]{1,64}$/.test(error.message) ? error.message : "run_not_started")
  }
  return true
}

export function startListenerWorker() {
  let running: Promise<void> | null = null
  let stopped = false
  let lastPrune = 0
  const tick = () => {
    if (running || stopped) return
    running = (async () => {
      if (Date.now() - lastPrune > 600_000) { await pruneDeliveries(); lastPrune = Date.now() }
      for (let i = 0; i < 20 && !stopped && await dispatchListenerDelivery(); i++) {}
    })().catch(() => { appLogger.warn("Listener queue unavailable", { component: "listeners" }) }).finally(() => { running = null })
  }
  const timer = setInterval(tick, 1000)
  timer.unref()
  return async () => { stopped = true; clearInterval(timer); await running }
}
