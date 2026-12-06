import { NativeEventError } from "../native-mcp-events/protocol.js"
import { appLogger } from "../observability/logger.js"
import { eventAccess, EventAccessError, requireEventThread } from "./context.js"
import { eventPrompt, deliverySchema, POLL_IDLE_CHECK_MS } from "./protocol.js"
import { pollMcpEvent } from "./poller.js"
import { claimEvent, findSubscription, finishEvent, handOffEvent, pruneEvents, retryEvent, stopSubscription } from "./repository.js"

export async function dispatchMcpEvent() {
  const receipt = await claimEvent()
  if (!receipt) return false
  try {
    const subscription = await findSubscription(receipt.subscriptionId)
    if (!subscription || !["active", "terminated"].includes(subscription.status) || subscription.expiresAt.getTime() <= Date.now() || !receipt.payload) {
      await finishEvent(receipt.id, "skipped")
      return true
    }
    const { connections, scopes } = await eventAccess(subscription, subscription.scopes)
    const event = deliverySchema.parse(JSON.parse(receipt.payload))
    if (subscription.source === "openwork") {
      const native = await import("../native-mcp-events/sources.js")
      if ("type" in event) await native.nativeAccess(subscription)
      else await native.readNativeSource(subscription, subscription.name, JSON.parse(subscription.arguments), subscription.sessionId)
    } else if (!connections.some((connection) => connection.id === subscription.connectionId)) throw new EventAccessError("Connection no longer available")
    const { runner } = await requireEventThread(subscription, scopes)
    await handOffEvent(receipt.id, subscription, async () => {
      const sent = await runner.sendTurn({ organizationId: subscription.organizationId, userId: subscription.userId }, {
        sessionId: subscription.sessionId, messageId: receipt.id,
        prompt: eventPrompt(subscription.instruction, subscription, event), model: subscription.model, execution: "steps",
      })
      if (!sent.ok) throw new Error("Runner did not accept event")
    }, "type" in event && event.type === "terminated")
  } catch (error) {
    if (error instanceof EventAccessError) {
      await stopSubscription(receipt.subscriptionId)
      await finishEvent(receipt.id, "skipped")
    } else if (error instanceof NativeEventError) {
      await finishEvent(receipt.id, "skipped")
    } else {
      await retryEvent(receipt.id, receipt.attempts)
    }
  }
  return true
}

export function startMcpEventWorker() {
  let running: Promise<void> | null = null
  let polling: Promise<void> | null = null
  let pollAfter = 0
  let stopped = false
  let lastPrune = 0
  const unavailable = () => { appLogger.warn("MCP event queue unavailable", { component: "mcp_events" }) }
  const tick = () => {
    if (stopped) return
    if (!running) running = (async () => {
      if (Date.now() - lastPrune > 60_000) { await pruneEvents(); lastPrune = Date.now() }
      for (let i = 0; i < 20 && !stopped && await dispatchMcpEvent(); i++) {}
    })().catch(unavailable).finally(() => { running = null })
    if (!polling && Date.now() >= pollAfter) polling = (async () => {
      let polled = 0
      while (polled < 10 && !stopped && await pollMcpEvent()) polled++
      if (polled === 0) pollAfter = Date.now() + POLL_IDLE_CHECK_MS
    })().catch(unavailable).finally(() => { polling = null })
  }
  const timer = setInterval(tick, 1000)
  timer.unref()
  return async () => { stopped = true; clearInterval(timer); await Promise.all([running, polling]) }
}
