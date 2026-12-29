import { randomBytes } from "node:crypto"
import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { requestExternalMcpEvents } from "../capability-sources/enterprise-mcp-client-adapter.js"
import { createExternalMcpLifecycleDeadline } from "../capability-sources/external-mcp-lifecycle.js"
import type { ExternalMcpConnectionRow } from "../capability-sources/external-mcp-connections.js"
import { organizationFeatureEnabled } from "../features.js"
import { memberEventConnections } from "../mcp-events/connections.js"
import {
  canonicalArguments,
  eventListSchema,
  eventSchema,
  MAX_SUBSCRIPTION_TTL_MS,
  nextPollDelay,
  POLL_TIMEOUT_MS,
  polledSchema,
  subscribedSchema,
  type McpEvent,
  type McpEventControl,
} from "../mcp-events/protocol.js"
import type { WebhookSubscription } from "../mcp-events/receiver.js"
import { publicOrigin } from "../mcp-events/subscriptions.js"
import { validateExternalMcpToolArguments } from "../mcp/external-mcp-tool-arguments.js"
import { listenerEventNameLimit, listenerFilterMatches, LISTENER_MAX_EVENT_CHARS } from "./protocol.js"
import { acceptDelivery, findListener } from "./repository.js"
import {
  changeWatch,
  claimDueWatch,
  endRemoteWatch,
  findWatchByReceiver,
  type ListenerWatch,
  type ListenerWatchAttention,
} from "./watch-repository.js"

const CATALOG_PAGES = 10
const MAX_ARGUMENT_BYTES = 16_384
const RENEW_BEFORE_MS = 120_000
const OPEN_ENDED_CHECK_MS = 6 * 60 * 60_000
const FEATURE_OFF_CHECK_MS = 10 * 60_000
const FULL_QUEUE_RETRY_MS = 60_000
const ENDED_RETRY_MS = 5 * 60_000
const ACCESS_LOST_CHECK_MS = 5 * 60_000
const MORE_EVENTS_MS = 1000
const MAX_RETRY_MS = 60 * 60_000
const FAILURES_BEFORE_ATTENTION = 3

type Owner = { organizationId: string; memberId: string; userId: string }
type WatchedListener = NonNullable<Awaited<ReturnType<typeof findListener>>>
type EventMethod = "events/list" | "events/subscribe" | "events/unsubscribe" | "events/poll"
type EventDescriptor = ReturnType<typeof eventListSchema.parse>["events"][number]

export class ListenerSourceError extends Error {
  constructor(readonly attention: ListenerWatchAttention, message: string) { super(message) }
}
class QueueFullError extends Error {}

const unavailable = () => new ListenerSourceError("connection_unavailable", "This connected app is not available to you. Connect it, or ask an admin for access, then try again.")
const receiverUrl = (receiverId: string) => `${publicOrigin()}/v1/listeners/mcp/${receiverId}`
const later = (delayMs: number) => new Date(Date.now() + delayMs)

async function sourceConnections(owner: Owner): Promise<ExternalMcpConnectionRow[]> {
  const access = await memberEventConnections(owner, [])
  if (!access || access.memberId !== normalizeDenTypeId("member", owner.memberId)) throw unavailable()
  return access.connections
}

async function sourceConnection(owner: Owner, connectionId: string) {
  const connection = (await sourceConnections(owner)).find((entry) => entry.id === connectionId)
  if (!connection) throw unavailable()
  return connection
}

function send(connection: ExternalMcpConnectionRow, owner: Owner, method: EventMethod, params: Record<string, unknown>) {
  return requestExternalMcpEvents({
    connection, member: { orgMembershipId: normalizeDenTypeId("member", owner.memberId) }, method, params,
    redirectUri: `${publicOrigin()}/v1/mcp-connections/${connection.id}/connect/callback`,
    lifecycleDeadline: createExternalMcpLifecycleDeadline(POLL_TIMEOUT_MS),
  })
}

async function catalog(connection: ExternalMcpConnectionRow, owner: Owner): Promise<EventDescriptor[]> {
  const events: EventDescriptor[] = []
  let cursor: string | undefined
  for (let page = 0; page < CATALOG_PAGES; page++) {
    const result = eventListSchema.parse(await send(connection, owner, "events/list", cursor ? { cursor } : {}))
    events.push(...result.events)
    if (!result.nextCursor || result.nextCursor === cursor) break
    cursor = result.nextCursor
  }
  return events.filter((event) => event.name.length <= listenerEventNameLimit && (event.delivery.includes("webhook") || event.delivery.includes("poll")))
}

export async function listSourceConnections(owner: Owner) {
  return (await sourceConnections(owner)).map(({ id, name }) => ({ id, name }))
}

export async function listSourceEvents(owner: Owner, connectionId: string) {
  const connection = await sourceConnection(owner, connectionId)
  try {
    return (await catalog(connection, owner)).map(({ name, description, inputSchema }) => ({ name, description: description ?? null, inputSchema }))
  } catch {
    throw new ListenerSourceError("source_failed", `${connection.name} did not list any events. It may not offer events yet.`)
  }
}

export type ListenerSourceInput = { connectionId: string; event: string; arguments: Record<string, unknown> }
export type NewListenerWatch = { connectionId: DenTypeId<"externalMcpConnection">; connectionName: string; arguments: string; deliveries: ("webhook" | "poll")[]; receiverId: string; secret: string }

export async function prepareWatch(owner: Owner, input: ListenerSourceInput): Promise<{ ok: true; watch: NewListenerWatch } | { ok: false; error: string; message: string }> {
  const connection = await sourceConnection(owner, input.connectionId)
  const args = canonicalArguments(input.arguments)
  if (Buffer.byteLength(args) > MAX_ARGUMENT_BYTES) return { ok: false, error: "invalid_event_arguments", message: "The event arguments must fit within 16 KiB." }
  let events: EventDescriptor[]
  try { events = await catalog(connection, owner) } catch {
    throw new ListenerSourceError("source_failed", `${connection.name} did not list any events. It may not offer events yet.`)
  }
  const descriptor = events.find((event) => event.name === input.event)
  if (!descriptor) return { ok: false, error: "event_not_offered", message: `${connection.name} does not offer the event ${input.event}.` }
  if (!validateExternalMcpToolArguments(descriptor.inputSchema, input.arguments).ok) {
    return { ok: false, error: "invalid_event_arguments", message: `The arguments do not match what ${connection.name} asks for with ${input.event}.` }
  }
  return {
    ok: true,
    watch: {
      connectionId: connection.id, connectionName: connection.name.slice(0, 255), arguments: args,
      deliveries: (["webhook", "poll"] as const).filter((delivery) => descriptor.delivery.includes(delivery)),
      receiverId: randomBytes(24).toString("hex"), secret: `whsec_${randomBytes(32).toString("base64")}`,
    },
  }
}

function ownerOf(listener: WatchedListener): Owner {
  if (!listener.userId) throw unavailable()
  return { organizationId: listener.organization_id, memberId: listener.owner_member_id, userId: listener.userId }
}

async function subscribeRemote(listener: WatchedListener, watch: ListenerWatch, connection: ExternalMcpConnectionRow) {
  const held = watch.attention !== "connection_unavailable" && watch.remote_id !== null && (watch.remote_expires_at === null || watch.remote_expires_at.getTime() > Date.now())
  const first = watch.interval_ms === null
  const result = subscribedSchema.parse(await send(connection, ownerOf(listener), "events/subscribe", {
    name: listener.event_name, arguments: JSON.parse(watch.arguments), delivery: { mode: "webhook", url: receiverUrl(watch.receiver_id), secret: watch.secret },
    ...(held ? {} : { cursor: first ? null : watch.cursor }), ttlMs: MAX_SUBSCRIPTION_TTL_MS,
  }))
  const expiresAt = result.refreshBefore ? new Date(Date.parse(result.refreshBefore)) : null
  if (expiresAt && expiresAt.getTime() <= Date.now()) throw new Error("Subscription already expired")
  const delayMs = expiresAt ? Math.max(5000, expiresAt.getTime() - Date.now() - RENEW_BEFORE_MS) : OPEN_ENDED_CHECK_MS
  const resumed = !held && !first
  await changeWatch(watch.listener_id, {
    remote_id: result.id, remote_expires_at: expiresAt, interval_ms: delayMs, next_check_at: later(delayMs), failures: 0, attention: null,
    ...(held ? {} : { cursor: result.cursor }),
    ...(result.truncated || (resumed && watch.cursor === null) ? { missed_events: true } : {}),
  })
}

async function unsubscribeRemote(listener: WatchedListener, watch: ListenerWatch, connection: ExternalMcpConnectionRow) {
  await send(connection, ownerOf(listener), "events/unsubscribe", {
    name: listener.event_name, arguments: JSON.parse(watch.arguments), delivery: { mode: "webhook", url: receiverUrl(watch.receiver_id) },
  })
}

async function acceptEvent(listener: WatchedListener, event: McpEvent): Promise<"kept" | "too_large"> {
  if (event.name !== listener.event_name || !listenerFilterMatches(listener.filter, event.data)) return "kept"
  const payload = JSON.stringify(event.data)
  if (payload.length > LISTENER_MAX_EVENT_CHARS) return "too_large"
  const accepted = await acceptDelivery(listener, { id: event.eventId, name: event.name, data: event.data }, payload)
  if (accepted === "busy") throw new QueueFullError()
  return "kept"
}

async function pollSource(listener: WatchedListener, watch: ListenerWatch, connection: ExternalMcpConnectionRow) {
  const first = watch.interval_ms === null
  const raw = await send(connection, ownerOf(listener), "events/poll", {
    name: listener.event_name, arguments: JSON.parse(watch.arguments), cursor: first ? null : watch.cursor,
  })
  const result = polledSchema.parse(raw)
  const more = typeof raw === "object" && raw !== null && "hasMore" in raw && raw.hasMore === true && typeof result.cursor === "string" && result.cursor !== watch.cursor
  let missed = !first && result.truncated === true
  if (!first) {
    for (const entry of result.events) {
      const event = eventSchema.safeParse(entry)
      if (!event.success || await acceptEvent(listener, event.data) === "too_large") missed = true
    }
  }
  const delayMs = nextPollDelay(result.nextPollMs, first ? null : watch.interval_ms, result.events.length === 0)
  await changeWatch(watch.listener_id, {
    cursor: result.cursor === undefined ? watch.cursor : result.cursor, interval_ms: delayMs,
    next_check_at: later(more && !first ? MORE_EVENTS_MS : delayMs), failures: 0, attention: null, ...(missed ? { missed_events: true } : {}),
  })
}

const refresh = (listener: WatchedListener, watch: ListenerWatch, connection: ExternalMcpConnectionRow) =>
  watch.delivery === "webhook" ? subscribeRemote(listener, watch, connection) : pollSource(listener, watch, connection)

export async function startWatch(listener: WatchedListener, watch: ListenerWatch, deliveries: readonly ("webhook" | "poll")[]) {
  const connection = await sourceConnection(ownerOf(listener), watch.connection_id)
  for (const delivery of deliveries) {
    try {
      if (watch.delivery !== delivery) await changeWatch(watch.listener_id, { delivery })
      await refresh(listener, { ...watch, delivery }, connection)
      return
    } catch {
      if (delivery === "webhook") await unsubscribeRemote(listener, watch, connection).catch(() => undefined)
    }
  }
  throw new ListenerSourceError("source_failed", `${connection.name} did not accept this listener. Check the connection and the event arguments, then try again.`)
}

export async function stopWatch(listener: WatchedListener, watch: ListenerWatch) {
  if (watch.delivery !== "webhook") return
  try {
    await unsubscribeRemote(listener, watch, await sourceConnection(ownerOf(listener), watch.connection_id))
  } catch {}
}

const listenersOn = async (listener: WatchedListener) =>
  Boolean(listener.userId) && await organizationFeatureEnabled(listener.organization_id, "eventListeners", { userId: listener.userId ?? undefined })

export async function checkDueWatch(): Promise<boolean> {
  const watch = await claimDueWatch()
  if (!watch) return false
  const listener = await findListener(watch.listener_id)
  if (!listener) {
    await changeWatch(watch.listener_id, { next_check_at: null })
    return true
  }
  try {
    if (!await listenersOn(listener)) {
      await changeWatch(watch.listener_id, { interval_ms: null, cursor: null, remote_id: null, remote_expires_at: null, next_check_at: later(FEATURE_OFF_CHECK_MS) })
      if (watch.remote_id) await stopWatch(listener, watch)
      return true
    }
    await refresh(listener, watch, await sourceConnection(ownerOf(listener), watch.connection_id))
  } catch (error) {
    if (error instanceof QueueFullError) {
      await changeWatch(watch.listener_id, { next_check_at: later(FULL_QUEUE_RETRY_MS) })
      return true
    }
    const failures = watch.failures + 1
    const known = error instanceof ListenerSourceError ? error.attention : null
    const attention = known ?? (failures >= FAILURES_BEFORE_ATTENTION ? "source_failed" : watch.attention)
    await changeWatch(watch.listener_id, { failures, attention, next_check_at: later(Math.min(MAX_RETRY_MS, 30_000 * 2 ** Math.min(failures, 8))) })
  }
  return true
}

export type ListenerReceiver = WebhookSubscription & { listener: WatchedListener; watch: ListenerWatch }

export async function findReceiver(receiverId: string): Promise<ListenerReceiver | null> {
  if (!/^[a-f0-9]{48}$/.test(receiverId)) return null
  const watch = await findWatchByReceiver(receiverId)
  if (watch?.delivery !== "webhook") return null
  const listener = await findListener(watch.listener_id)
  if (!listener) return null
  return {
    id: listener.id, name: listener.event_name, connectionId: watch.connection_id, instruction: "", remoteId: watch.remote_id, secret: watch.secret,
    status: watch.remote_id ? "active" : "pending", expiresAt: later(MAX_SUBSCRIPTION_TTL_MS), listener, watch,
  }
}

export async function receiverOpen({ listener, watch }: ListenerReceiver): Promise<boolean> {
  return await listenersOn(listener) && await sourceUsable(listener, watch)
}

export async function sourceUsable(listener: WatchedListener, watch: ListenerWatch): Promise<boolean> {
  try {
    await sourceConnection(ownerOf(listener), watch.connection_id)
    return true
  } catch (error) {
    if (!(error instanceof ListenerSourceError)) throw error
    if (watch.attention !== error.attention) await changeWatch(watch.listener_id, { attention: error.attention, next_check_at: later(ACCESS_LOST_CHECK_MS) })
    return false
  }
}

export async function receiveEvent({ listener, watch }: ListenerReceiver, event: McpEvent) {
  const outcome = await acceptEvent(listener, event)
  const cursor = watch.attention === "connection_unavailable" ? undefined : event.cursor
  if (cursor !== undefined || outcome === "too_large") {
    await changeWatch(watch.listener_id, { ...(cursor === undefined ? {} : { cursor }), ...(outcome === "too_large" ? { missed_events: true } : {}) })
  }
}

export async function receiveControl({ watch }: ListenerReceiver, control: McpEventControl) {
  if (control.type === "gap") await changeWatch(watch.listener_id, { cursor: control.cursor, missed_events: true })
  else await endRemoteWatch(watch.listener_id, watch.remote_id, later(ENDED_RETRY_MS))
}
