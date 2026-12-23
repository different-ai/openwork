import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { HTTPException } from "hono/http-exception"
import { automationService } from "../automations/service.js"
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
import { findWatch } from "./watch-repository.js"
import { checkDueWatch, sourceUsable } from "./watches.js"

const WATCH_LANES = 4
const WATCHES_PER_LANE = 5
const WATCH_IDLE_MS = 10_000

export async function dispatchListenerDelivery() {
  const delivery = await claimDelivery()
  if (!delivery) return false
  try {
    const listener = await findListener(delivery.listener_id)
    if (!listener || !delivery.payload) {
      await finishDelivery(delivery.id, "skipped", { error: "listener_removed" })
      return true
    }
    if (!listener.userId || !await organizationFeatureEnabled(listener.organization_id, "eventListeners", { userId: listener.userId })) {
      await finishDelivery(delivery.id, "skipped", { error: "feature_off" })
      return true
    }
    if (listener.provider === "mcp") {
      const watch = await findWatch(listener.id)
      if (!watch || !await sourceUsable(listener, watch)) {
        await finishDelivery(delivery.id, "skipped", { error: "connection_unavailable" })
        return true
      }
    }
    const started = await runForKey(delivery.run_key)
    if (started) {
      await finishDelivery(delivery.id, started.status === "skipped" ? "skipped" : "delivered", { runId: started.id })
      return true
    }
    const scope = { organizationId: listener.organization_id, ownerMemberId: listener.owner_member_id, userId: listener.userId }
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
    if (current.revision.schedule.kind === "event") {
      if (!await organizationFeatureEnabled(scope.organizationId, "personalAgents", { userId: scope.userId })) {
        await finishDelivery(delivery.id, "skipped", { error: "feature_off" })
        return true
      }
      if (current.automation.state !== "active") {
        await finishDelivery(delivery.id, "skipped", { error: "target_inactive" })
        return true
      }
    }
    const run = await automationService.runNow(scope, listener.automation_id, { nonce: delivery.id, listenerDelivery: true })
    if (!run) await finishDelivery(delivery.id, "failed", { error: "target_missing" })
    else if (run.status === "skipped") await finishDelivery(delivery.id, "skipped", { runId: normalizeDenTypeId("automationRun", run.id), error: run.error?.code ?? "run_skipped" })
    else await finishDelivery(delivery.id, "delivered", { runId: normalizeDenTypeId("automationRun", run.id) })
  } catch (error) {
    if (error instanceof Error && ["automation_not_active", "automation_owner_inactive"].includes(error.message)) {
      await finishDelivery(delivery.id, "skipped", { error: "target_inactive" })
    } else if (error instanceof HTTPException && error.status === 409) await deferDelivery(delivery)
    else await retryDelivery(delivery.id, delivery.attempts, error instanceof Error && /^[a-z_]{1,64}$/.test(error.message) ? error.message : "run_not_started")
  }
  return true
}

export function startListenerWorker() {
  let running: Promise<void> | null = null
  let stopped = false
  let lastPrune = 0
  let watching: Promise<void> | null = null
  let watchAfter = 0
  const watchLane = async () => {
    let checked = 0
    while (checked < WATCHES_PER_LANE && !stopped && await checkDueWatch()) checked++
    return checked
  }
  const tick = () => {
    if (!stopped && !watching && Date.now() >= watchAfter) watching = (async () => {
      const checked = await Promise.all(Array.from({ length: WATCH_LANES }, watchLane))
      if (checked.every((count) => count === 0)) watchAfter = Date.now() + WATCH_IDLE_MS
    })().catch(() => { appLogger.warn("Listener watches unavailable", { component: "listeners" }) }).finally(() => { watching = null })
    if (running || stopped) return
    running = (async () => {
      if (Date.now() - lastPrune > 600_000) { await pruneDeliveries(); lastPrune = Date.now() }
      for (let i = 0; i < 20 && !stopped && await dispatchListenerDelivery(); i++) {}
    })().catch(() => { appLogger.warn("Listener queue unavailable", { component: "listeners" }) }).finally(() => { running = null })
  }
  const timer = setInterval(tick, 1000)
  timer.unref()
  return async () => { stopped = true; clearInterval(timer); await Promise.all([running, watching]) }
}
